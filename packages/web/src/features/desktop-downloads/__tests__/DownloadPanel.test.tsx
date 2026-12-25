// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The desktop client's Downloads panel (inner#2041, design §7.3.1): it shows the
 * list the client keeps, read again after every notice, newest row only until
 * the user expands it; finished rows name the folder and reveal the file. It
 * sits at the bottom left of the page's layout until the user drags it by its
 * title bar; the dragged place is kept per account and held inside the window.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DesktopBridge, DesktopDownloadList } from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { DownloadPanel } from '@web/features/desktop-downloads/DownloadPanel';
import { DownloadPanelAnchor } from '@web/features/desktop-downloads/DownloadPanelAnchor';
import { changeLocale } from '@web/i18n/locale-bootstrap';
import * as preferences from '@web/lib/user-preferences-storage';
import { useCurrentUserStore, type CurrentUser } from '@web/stores/current-user';
import { expectOnlyValueCut } from '@web/test-utils/__tests__/one-piece';
import { ownDirection } from '@web/test-utils/own-direction';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

const MiB = 1024 * 1024;

/**
 * Put a client bridge on the page that serves a list.
 * @param first - The list the client holds at mount.
 * @param platform - The client's platform.
 * @returns The bridge doubles and a way to change the list and notify.
 */
function inClient(first: DesktopDownloadList, platform = 'darwin') {
  let list = first;
  const listeners = new Set<() => void>();
  const order: string[] = [];
  const bridge = {
    platform,
    listDownloads: vi.fn(async () => {
      order.push('list');
      return list;
    }),
    onDownloadsChanged: vi.fn((listener: () => void) => {
      order.push('subscribe');
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    dismissDownloads: vi.fn(async () => undefined),
    revealDownload: vi.fn(async () => undefined),
  };
  (window as { breaticDesktop?: unknown }).breaticDesktop = bridge as unknown as DesktopBridge;
  return {
    bridge,
    order,
    /**
     * Change the client's list and send the notice.
     * @param next - The new list.
     */
    change: async (next: DesktopDownloadList) => {
      list = next;
      await act(async () => {
        for (const listener of listeners) listener();
      });
    },
  };
}

const running = { id: '3', name: 'clip.mp4', state: 'progressing', received: 10 * MiB, total: 86 * MiB } as const;
const done = { id: '2', name: 'still.png', state: 'completed', folder: 'Downloads' } as const;
const failed = { id: '1', name: 'voice.mp3', state: 'failed' } as const;

/**
 * The part of a row that is cut short when it does not fit and ends in some words.
 * @param words - The words.
 * @returns The element.
 */
const cutPart = (words: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('li .truncate')].find((one) => one.textContent?.endsWith(words))!;

afterEach(() => {
  delete (window as { breaticDesktop?: unknown }).breaticDesktop;
});

describe('DownloadPanel', () => {
  it.each([
    ['of a known total', running, '\u206810 MiB\u2069 / \u206886 MiB\u2069'],
    ['with no known total', { ...running, total: 0 }, '\u206810 MiB\u2069'],
  ])('keeps each size %s together on an Arabic line (inner#2466)', async (_, item, sizes) => {
    await changeLocale('ar');
    inClient({ open: true, items: [item] });
    renderWithTooltips(<DownloadPanel />);
    expect((await screen.findByText('clip.mp4')).closest('li')).toHaveTextContent(sizes);
  });

  it('renders nothing in a browser', () => {
    const { container } = renderWithTooltips(<DownloadPanel />);
    expect(container).toBeEmptyDOMElement();
  });

  it('subscribes before reading the list, and shows only the newest row', async () => {
    const { order } = inClient({ open: true, items: [running, done, failed] });
    renderWithTooltips(<DownloadPanel />);
    expect(await screen.findByText('clip.mp4')).toBeInTheDocument();
    expect(order.slice(0, 2)).toEqual(['subscribe', 'list']);
    expect(screen.getByText('10 MiB / 86 MiB')).toBeInTheDocument();
    expect(screen.queryByText('still.png')).not.toBeInTheDocument();
  });

  it('expands to every row and collapses back to the newest', async () => {
    inClient({ open: true, items: [running, done, failed] });
    renderWithTooltips(<DownloadPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'All 3' }));
    expect(screen.getByText('still.png')).toBeInTheDocument();
    expect(screen.getByText('voice.mp3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Latest only' }));
    expect(screen.queryByText('still.png')).not.toBeInTheDocument();
  });

  it('offers no expand button for a single download', async () => {
    inClient({ open: true, items: [running] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('clip.mp4');
    expect(screen.queryByRole('button', { name: /^All / })).not.toBeInTheDocument();
  });

  it('sums up running, then failed, then done in the title bar', async () => {
    const { change } = inClient({ open: true, items: [running, done] });
    renderWithTooltips(<DownloadPanel />);
    expect(await screen.findByText('1 downloading')).toBeInTheDocument();
    await change({ open: true, items: [done, failed] });
    expect(await screen.findByText('1 failed')).toBeInTheDocument();
    await change({ open: true, items: [done] });
    expect(await screen.findByText('Complete')).toBeInTheDocument();
  });

  it('reads the list again on each notice and replaces what it shows', async () => {
    const { change, bridge } = inClient({ open: true, items: [running] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('clip.mp4');
    await change({ open: true, items: [{ ...running, received: 43 * MiB }] });
    expect(await screen.findByText('43 MiB / 86 MiB')).toBeInTheDocument();
    expect(bridge.listDownloads).toHaveBeenCalledTimes(2);
  });

  it('shows the amount alone when the size is unknown', async () => {
    inClient({ open: true, items: [{ ...running, total: 0 }] });
    renderWithTooltips(<DownloadPanel />);
    expect(await screen.findByText('10 MiB downloaded')).toBeInTheDocument();
  });

  it('names the folder of a finished download and reveals it in Finder on macOS', async () => {
    const { bridge } = inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    expect((await screen.findByText('still.png')).closest('li')).toHaveTextContent(/Saved in\s*Downloads/);
    fireEvent.click(screen.getByRole('button', { name: 'Show in Finder' }));
    expect(bridge.revealDownload).toHaveBeenCalledWith('2');
  });

  it('reveals in the folder on Windows and Linux', async () => {
    inClient({ open: true, items: [done] }, 'win32');
    renderWithTooltips(<DownloadPanel />);
    expect(await screen.findByRole('button', { name: 'Show in folder' })).toBeInTheDocument();
  });

  it('says a failed download failed', async () => {
    inClient({ open: true, items: [failed] });
    renderWithTooltips(<DownloadPanel />);
    expect(await screen.findByText('Download failed. Please download it again.')).toBeInTheDocument();
  });

  it('says a finished file was moved or deleted, with no button to show it', async () => {
    inClient({ open: true, items: [{ id: '4', name: 'gone.png', state: 'missing' }] });
    renderWithTooltips(<DownloadPanel />);
    expect(await screen.findByText('File moved or deleted')).toBeInTheDocument();
    expect(screen.getByText('Complete')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show in Finder' })).toBeNull();
  });

  it('shows the expand toggle with a border and the way the panel will go', async () => {
    inClient({ open: true, items: [running, done] });
    renderWithTooltips(<DownloadPanel />);
    const all = await screen.findByRole('button', { name: 'All 2' });
    expect(all.className).toContain('border');
    expect(all.querySelector('.lucide-chevron-up')).not.toBeNull();
    fireEvent.click(all);
    const latest = screen.getByRole('button', { name: 'Latest only' });
    expect(latest.className).toContain('border');
    expect(latest.querySelector('.lucide-chevron-down')).not.toBeNull();
  });

  it('names running and failed downloads together on a line of their own under the title', async () => {
    inClient({ open: true, items: [failed, running] });
    renderWithTooltips(<DownloadPanel />);
    const status = await screen.findByText('1 downloading · 1 failed');
    const titleRow = screen.getByRole('heading', { name: 'Downloads' }).parentElement!;
    expect(titleRow.contains(status)).toBe(false);
    expect(titleRow.contains(screen.getByRole('button', { name: 'All 2' }))).toBe(true);
  });

  it('shows a cut-off folder name in full on hover, and nothing for one that fits', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent?.includes('a-very-long-project-folder') ? 300 : 100;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(150);
    inClient({ open: true, items: [{ ...done, folder: 'a-very-long-project-folder' }, { ...done, id: '5', name: 'b.png' }] });
    renderWithTooltips(<DownloadPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'All 2' }));
    const user = userEvent.setup();
    await user.hover(cutPart('Downloads'));
    // Past the provider's 700ms open delay.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.hover(cutPart('a-very-long-project-folder'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('a-very-long-project-folder');
    vi.restoreAllMocks();
  });

  it('shows a cut-off file name in full on hover', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(150);
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await userEvent.setup().hover(await screen.findByText('still.png'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('still.png');
    vi.restoreAllMocks();
  });

  it.each([['still.png', 'auto'], ['/Users/anna/Downloads', 'ltr']])('reads a cut-off %s in full with dir=%s on a right-to-left page (inner#2466)', async (words, dir) => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(150);
    inClient({ open: true, items: [{ ...done, folder: '/Users/anna/Downloads' }] });
    renderWithTooltips(<DirectionRegion dir='rtl'><DownloadPanel /></DirectionRegion>);
    await screen.findByText('still.png');
    await userEvent.setup().hover(cutPart(words));
    expect(ownDirection(await screen.findByRole('tooltip'), words).dir).toBe(dir);
    vi.restoreAllMocks();
  });

  it.each(['en', 'ar'])('cuts a finished download\'s name in its own direction, and of the line under it only the folder (%s, inner#2466)', async (locale) => {
    await changeLocale(locale);
    inClient({ open: true, items: [{ ...done, folder: '/Users/anna/Downloads' }] });
    renderWithTooltips(<DownloadPanel />);
    const name = await screen.findByText('still.png');
    expect.soft(name).toHaveAttribute('dir', 'auto');
    expect.soft(name).toHaveClass('truncate');
    expectOnlyValueCut(name.closest('li')!.lastElementChild!, '/Users/anna/Downloads', 'ltr');
  });

  it('stops a list of five or more halfway through its fourth row', async () => {
    const observed: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(): void {
        observed.push(this.callback);
      }
      unobserve(): void {}
      disconnect(): void {}
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'LI' ? 60 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'LI' ? [...this.parentElement!.children].indexOf(this) * 60 : 0;
    });
    const rows = [1, 2, 3, 4, 5].map((n) => ({ ...done, id: String(n), name: `f${n}.png` }));
    inClient({ open: true, items: rows });
    renderWithTooltips(<DownloadPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'All 5' }));
    act(() => observed.forEach((callback) => callback()));
    const capped = screen.getByTestId('desktop-download-panel').querySelector<HTMLElement>('[style*="--download-list-cap"]');
    expect(capped?.style.getPropertyValue('--download-list-cap')).toBe(`${3 * 60 + 30}px`);
    vi.restoreAllMocks();
  });

  it('closes through the client', async () => {
    const { bridge } = inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(bridge.dismissDownloads).toHaveBeenCalled();
  });

  it('stays hidden while the client holds it closed, and appears when it opens', async () => {
    const { change, bridge } = inClient({ open: false, items: [running] });
    renderWithTooltips(<DownloadPanel />);
    await waitFor(() => expect(bridge.listDownloads).toHaveBeenCalled());
    expect(screen.queryByText('clip.mp4')).not.toBeInTheDocument();
    await change({ open: true, items: [running] });
    expect(await screen.findByText('clip.mp4')).toBeInTheDocument();
  });
});

describe('DownloadPanel position', () => {
  /** The panel element. */
  const panel = (): HTMLElement => screen.getByTestId('desktop-download-panel');
  /** Its title bar, which drags it. */
  const titleBar = (): HTMLElement => screen.getByRole('heading', { name: 'Downloads' }).closest('header')!;

  beforeEach(() => {
    useCurrentUserStore.setState({ user: { id: 'u1' } as CurrentUser });
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
  });

  afterEach(async () => {
    useCurrentUserStore.setState({ user: null });
    vi.restoreAllMocks();
    await changeLocale('en');
  });

  it('sits 12px from the bottom-left corner of the window on a page without an anchor', async () => {
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    expect(panel().style.left).toBe('12px');
    expect(panel().style.bottom).toBe('12px');
  });

  it('takes its left edge from the page anchor, again when the anchor area resizes, and back to 12px once it goes', async () => {
    let left = 300;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { left: this.hasAttribute('data-download-panel-anchor') ? left : 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    const observed: Array<[Element, () => void]> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element): void {
        observed.push([target, this.callback]);
      }
      unobserve(): void {}
      disconnect(): void {}
    });
    inClient({ open: true, items: [done] });
    const view = renderWithTooltips(<div><DownloadPanelAnchor /><DownloadPanel /></div>);
    await screen.findByText('still.png');
    expect(panel().style.left).toBe('300px');
    left = 420;
    // Only the anchor's area resizes; the anchor itself has no size.
    const area = document.querySelector('[data-download-panel-anchor]')!.parentElement;
    act(() => observed.filter(([target]) => target === area).forEach(([, callback]) => callback()));
    expect(panel().style.left).toBe('420px');
    view.rerender(<div>{null}<DownloadPanel /></div>);
    expect(panel().style.left).toBe('12px');
  });

  describe('in Arabic, where the rail and the menu stand at the right (inner#2466)', () => {
    /**
     * Shows the panel in Arabic, beside an anchor or on a page without one.
     * @param anchorAt - Where the anchor is, from the window's left.
     */
    const showInArabic = async (anchorAt?: number): Promise<void> => {
      await changeLocale('ar');
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return { left: this.hasAttribute('data-download-panel-anchor') ? anchorAt : 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      });
      inClient({ open: true, items: [done] });
      renderWithTooltips(<DirectionRegion dir='interface'>{anchorAt === undefined ? null : <DownloadPanelAnchor />}<DownloadPanel /></DirectionRegion>);
      await screen.findByText('still.png');
    };

    it('puts its right edge at the page anchor, clear of the rail', async () => {
      await showInArabic(948);
      expect(panel().style.left).toBe(`${948 - 320}px`);
      expect(panel().style.bottom).toBe('12px');
    });

    it('sits 12px from the bottom-right corner on a page without an anchor', async () => {
      await showInArabic();
      expect(panel().style.left).toBe(`${1200 - 12 - 320}px`);
    });

    it('is held inside the window when the anchor leaves no room for it', async () => {
      await showInArabic(200);
      expect(panel().style.left).toBe('0px');
    });

    it('opens where the user left it, the place not mirrored', async () => {
      vi.spyOn(preferences, 'readUserPreferences').mockReturnValue({ ...preferences.DEFAULT_USER_PREFERENCES, downloadPanelPosition: { left: 500, bottom: 40 } });
      await showInArabic(948);
      expect(panel().style.left).toBe('500px');
    });
  });

  it('moves to the right of the canvas menu when the anchor offset changes', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.className.includes('left-[80px]') ? 80 : 12;
      return { left, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    inClient({ open: true, items: [done] });
    const view = renderWithTooltips(<div><DownloadPanelAnchor /><DownloadPanel /></div>);
    await screen.findByText('still.png');
    expect(panel().style.left).toBe('12px');
    view.rerender(<div><DownloadPanelAnchor className='left-[80px]' /><DownloadPanel /></div>);
    expect(panel().style.left).toBe('80px');
  });

  /** Give the panel the height a browser would: a 36px title bar and 60px per row, 76px when its words wrap. */
  const rowHeights = (): void => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid !== 'desktop-download-panel') return 0;
      return 36 + [...this.querySelectorAll('li')].reduce((sum, row) => sum + (/[\u3040-\u30ff]/.test(row.textContent ?? '') ? 76 : 60), 0);
    });
  };

  /**
   * Watch sizes the way a browser does, and report a change of the panel's size.
   * @returns Report every observed element's size change now.
   */
  const sizeObserver = (): (() => void) => {
    const observed: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(): void {
        observed.push(this.callback);
      }
      unobserve(): void {}
      disconnect(): void {}
    });
    return () => act(() => observed.forEach((callback) => callback()));
  };

  it('keeps its title bar inside the window when it expands near the top', async () => {
    rowHeights();
    const resized = sizeObserver();
    inClient({ open: true, items: [done, failed, { ...done, id: '9', name: 'more.png' }] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: 100, clientY: -5000, buttons: 1 });
    fireEvent.pointerUp(titleBar(), { clientX: 100, clientY: -5000 });
    expect(panel().style.bottom).toBe(`${800 - 96}px`);
    fireEvent.click(screen.getByRole('button', { name: 'All 3' }));
    resized();
    expect(panel().style.bottom).toBe(`${800 - 216}px`);
  });

  it('holds its title bar inside the window when a language switch wraps a row', async () => {
    rowHeights();
    const resized = sizeObserver();
    inClient({ open: true, items: [failed] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('voice.mp3');
    fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: 100, clientY: -5000, buttons: 1 });
    fireEvent.pointerUp(titleBar(), { clientX: 100, clientY: -5000 });
    expect(panel().style.bottom).toBe(`${800 - 96}px`);
    await act(async () => {
      await changeLocale('ja');
    });
    resized();
    expect(panel().style.bottom).toBe(`${800 - 112}px`);
  });

  it('holds a kept place inside the window by the height it shows with', async () => {
    rowHeights();
    vi.spyOn(preferences, 'readUserPreferences').mockReturnValue({ ...preferences.DEFAULT_USER_PREFERENCES, downloadPanelPosition: { left: 40, bottom: 790 } });
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    expect(panel().style.bottom).toBe(`${800 - 96}px`);
  });

  for (const ending of ['lostPointerCapture', 'pointerCancel'] as const) {
    it(`ends the drag where it was when the pointer is taken away (${ending})`, async () => {
      const write = vi.spyOn(preferences, 'writeUserPreference');
      inClient({ open: true, items: [done] });
      renderWithTooltips(<DownloadPanel />);
      await screen.findByText('still.png');
      fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 700, button: 0 });
      fireEvent.pointerMove(titleBar(), { clientX: 400, clientY: 500, buttons: 1 });
      fireEvent[ending](titleBar());
      fireEvent.pointerMove(titleBar(), { clientX: 600, clientY: 300, buttons: 1 });
      expect(panel().style.left).toBe('312px');
      expect(write).toHaveBeenCalledWith('u1', { downloadPanelPosition: { left: 312, bottom: 212 } });
    });
  }

  it('ends the drag on a move with no button held', async () => {
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: 400, clientY: 500, buttons: 1 });
    fireEvent.pointerMove(titleBar(), { clientX: 600, clientY: 300, buttons: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: 700, clientY: 200, buttons: 1 });
    expect(panel().style.left).toBe('312px');
  });

  it('follows a drag by its title bar, which holds the pointer, and keeps the place for the account', async () => {
    const write = vi.spyOn(preferences, 'writeUserPreference');
    const capture = vi.spyOn(HTMLElement.prototype, 'setPointerCapture');
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 700, button: 0, pointerId: 7 });
    expect(capture).toHaveBeenCalledWith(7);
    expect(capture.mock.contexts[0]).toBe(titleBar());
    fireEvent.pointerMove(titleBar(), { clientX: 400, clientY: 500, buttons: 1 });
    fireEvent.pointerUp(titleBar(), { clientX: 400, clientY: 500 });
    expect(panel().style.left).toBe('312px');
    expect(panel().style.bottom).toBe('212px');
    expect(write).toHaveBeenCalledWith('u1', { downloadPanelPosition: { left: 312, bottom: 212 } });
  });

  it('does not move when a title bar button is pressed', async () => {
    inClient({ open: true, items: [done, failed] });
    renderWithTooltips(<DownloadPanel />);
    const button = await screen.findByRole('button', { name: 'All 2' });
    fireEvent.pointerDown(button, { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: 400, clientY: 500, buttons: 1 });
    fireEvent.pointerUp(titleBar(), { clientX: 400, clientY: 500 });
    expect(panel().style.left).toBe('12px');
  });

  it('opens where the account left it', async () => {
    vi.spyOn(preferences, 'readUserPreferences').mockReturnValue({ ...preferences.DEFAULT_USER_PREFERENCES, downloadPanelPosition: { left: 500, bottom: 40 } });
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    expect(panel().style.left).toBe('500px');
    expect(panel().style.bottom).toBe('40px');
  });

  it('stays inside the window when dragged past its edge, and is pulled back in when the window shrinks', async () => {
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 700, button: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: 5000, clientY: -5000, buttons: 1 });
    fireEvent.pointerUp(titleBar(), { clientX: 5000, clientY: -5000 });
    expect(panel().style.left).toBe(`${1200 - 320}px`);
    fireEvent.pointerDown(titleBar(), { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerMove(titleBar(), { clientX: -5000, clientY: 5000, buttons: 1 });
    fireEvent.pointerUp(titleBar(), { clientX: -5000, clientY: 5000 });
    expect(panel().style.left).toBe('0px');
    expect(panel().style.bottom).toBe('0px');
  });

  it('pulls a kept place back inside a window that has since shrunk', async () => {
    vi.spyOn(preferences, 'readUserPreferences').mockReturnValue({ ...preferences.DEFAULT_USER_PREFERENCES, downloadPanelPosition: { left: 1100, bottom: 40 } });
    inClient({ open: true, items: [done] });
    renderWithTooltips(<DownloadPanel />);
    await screen.findByText('still.png');
    expect(panel().style.left).toBe(`${1200 - 320}px`);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(900);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(panel().style.left).toBe(`${900 - 320}px`);
  });
});
