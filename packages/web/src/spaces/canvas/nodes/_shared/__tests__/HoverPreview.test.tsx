// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { screen, act, cleanup, fireEvent } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

import { resetPreviewRecords } from '@web/lib/preview-src';
import { HoverPreview } from '@web/spaces/canvas/nodes/_shared/HoverPreview';
import {
  HOVER_OPEN_DELAY_MS,
} from '@web/spaces/canvas/nodes/_shared/hover-preview-timing';

// MediaPlayer renders a real <audio>/<video>; jsdom lacks play/pause. Same
// polyfill the MediaPlayer suite uses so the audio/video preview kinds mount.
beforeAll(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/**
 * Opens the HoverCard by entering its trigger and advancing past the open
 * delay. Radix HoverCard opens on a non-touch `pointerenter` after `openDelay`;
 * fake timers let us cross that grace synchronously. The content is portaled to
 * `document.body`, which `screen` queries by default.
 * @param trigger - The rendered trigger element to hover.
 * @returns Nothing; the card content is mounted after it resolves.
 */
function openCard(trigger: HTMLElement): void {
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
  act(() => {
    vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 10);
  });
}

describe('a press on an open preview\'s own trigger (inner#2037)', () => {
  /**
   * Render a picture preview over a pressable trigger and open it.
   * @returns The trigger.
   */
  function openOverButton(): HTMLElement {
    vi.useFakeTimers();
    renderWithTooltips(
      <div>
        <HoverPreview kind='image' src='/pic.png'>
          <button type='button' data-testid='trigger'>pick</button>
        </HoverPreview>
        <span data-testid='elsewhere'>elsewhere</span>
      </div>,
    );
    const trigger = screen.getByTestId('trigger');
    openCard(trigger);
    // The layer starts listening for outside presses a tick after it mounts.
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.getByTestId('hover-preview-content')).toHaveAttribute('data-state', 'open');
    return trigger;
  }

  it('keeps the card open when the press lands on its trigger, so picking under it does not close and reopen it', () => {
    const trigger = openOverButton();

    fireEvent.pointerDown(trigger, { pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(trigger, { pointerType: 'mouse', button: 0 });
    fireEvent.click(trigger);

    expect(screen.getByTestId('hover-preview-content')).toHaveAttribute('data-state', 'open');
  });

  it('still closes the card on a press anywhere else', () => {
    openOverButton();

    fireEvent.pointerDown(screen.getByTestId('elsewhere'), { pointerType: 'mouse', button: 0 });

    expect(screen.queryByTestId('hover-preview-content')).not.toBeInTheDocument();
  });
});

describe('a preview opened above something taller than its trigger (inner#2467)', () => {
  /**
   * Open a preview from a trigger 100px below the top of the block it sits in.
   * @param above - Whether the preview is told to open above that block.
   * @returns Where the card's bottom edge is drawn, from the top of the window.
   */
  async function bottomOf(above: boolean): Promise<number> {
    vi.useFakeTimers();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const id = this.getAttribute('data-testid');
      return id === 'trigger' ? new DOMRect(300, 500, 46, 46) : id === 'block' ? new DOMRect(300, 400, 396, 146) : new DOMRect(0, 0, 0, 0);
    });
    const block = React.createRef<HTMLDivElement>();
    renderWithTooltips(
      <div ref={block} data-testid='block'>
        <HoverPreview kind='image' src='/pic.png' followCanvas {...(above ? { above: block } : {})}>
          <button type='button' data-testid='trigger'>pick</button>
        </HoverPreview>
      </div>,
    );
    openCard(screen.getByTestId('trigger'));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const placed = screen.getByTestId('hover-preview-content').parentElement!.style.transform;
    return Number(/translate\([^,]+, (-?[\d.]+)px\)/.exec(placed)?.[1]);
  }

  afterEach(() => vi.restoreAllMocks());

  it('sits 4px above that block, where one from its first row would', async () => {
    expect(await bottomOf(true)).toBe(396);
  });

  it('sits 4px above its trigger when no block is named', async () => {
    expect(await bottomOf(false)).toBe(496);
  });
});

describe('HoverPreview', () => {
  it('lays a picture on the transparency checkerboard', () => {
    vi.useFakeTimers();
    renderWithTooltips(<HoverPreview kind='image' src='/pic.png' alt='a picture'><span data-testid='trigger'>chip</span></HoverPreview>);
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByAltText('a picture').style.backgroundImage).toContain('repeating-conic-gradient');
  });

  it('INV-4: HOVER_OPEN_DELAY_MS is 100 (same source as tooltip delayDuration)', () => {
    expect(HOVER_OPEN_DELAY_MS).toBe(100);
  });

  it('INV-2: no src / text / hint → renders the trigger only, never a card', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='image'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    const trigger = screen.getByTestId('trigger');
    openCard(trigger);
    // Empty source: no card ever opens. The trigger stays mounted inside the
    // HoverCard either way — its shape is pinned by its own test below.
    expect(screen.queryByTestId('hover-preview-content')).not.toBeInTheDocument();
    expect(trigger).toBeInTheDocument();
  });

  it('INV-2: kind=image with src → card shows an <img>, no MediaPlayer', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='image' src='/pic.png' alt='a picture'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    const img = screen.getByAltText('a picture') as HTMLImageElement;
    expect(img.tagName).toBe('IMG');
    expect(img.getAttribute('src')).toBe('/pic.png');
    expect(screen.queryByTestId('media-element')).not.toBeInTheDocument();
  });

  it('image is sharp (no rounding) and width-locked to 220 like video (#1622 visual)', () => {
    // User decision 2026-07-23: all-sharp corners (A) + width-lock 220 sizing
    // (B), so image renders on the SAME model as video — a 220px-wide wrapper
    // filled by the media (height follows aspect), never rounded.
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='image' src='/pic.png' alt='a picture'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    const img = screen.getByAltText('a picture') as HTMLImageElement;
    // A: no rounding on the image (matches video/audio, which are already sharp).
    expect(img.className).not.toContain('rounded');
    // B: width-lock model, not the old 220×220 object-contain bounding box.
    expect(img.className).not.toContain('object-contain');
    expect(img.className).toContain('w-full');
    expect(img.parentElement?.className).toContain('w-[220px]');
  });

  it('INV-2: kind=audio → card renders the MediaPlayer <audio>', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='audio' src='/a.mp3'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByTestId('media-element').tagName).toBe('AUDIO');
    expect(screen.getByTestId('waveform')).toBeInTheDocument();
  });

  it('INV-2: kind=video → card renders the MediaPlayer <video>', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='video' src='/v.mp4' poster='/p.jpg'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByTestId('media-element').tagName).toBe('VIDEO');
  });

  it('INV-7 via preview variant: audio/video card drops volume', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='video' src='/v.mp4' poster='/p.jpg'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByTestId('play-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('seek')).toBeInTheDocument();
    expect(screen.queryByTestId('volume-button')).not.toBeInTheDocument();
  });

  it('INV-12: opening an audio card does NOT autoplay (click-to-play)', () => {
    vi.useFakeTimers();
    const play = vi.fn().mockResolvedValue(undefined);
    HTMLMediaElement.prototype.play = play;
    renderWithTooltips(
      <HoverPreview kind='audio' src='/a.mp3'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByTestId('media-element')).toBeInTheDocument();
    expect(play).not.toHaveBeenCalled();
  });

  it('INV-11: HoverCardContent carries pointer-events:auto so it is clickable inside a modal Sheet', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='video' src='/v.mp4' poster='/p.jpg'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    const content = screen.getByTestId('hover-preview-content');
    expect(content.style.pointerEvents).toBe('auto');
  });

  it('kind=text → card shows the static text body (no media element)', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='text' text='hello reference'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByText('hello reference')).toBeInTheDocument();
    expect(screen.queryByTestId('media-element')).not.toBeInTheDocument();
  });

  it('empty source with emptyHint → card shows the hint (unavailable reference)', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='image' emptyHint='Not generated yet'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByText('Not generated yet')).toBeInTheDocument();
  });

  it('resolveOnOpen overrides static text and is read live at open (#1815 chip)', () => {
    vi.useFakeTimers();
    let live = 'first';
    renderWithTooltips(
      <HoverPreview kind='text' resolveOnOpen={() => ({ text: live })}>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    live = 'updated';
    openCard(screen.getByTestId('trigger'));
    // The body is resolved at hover-open, so it reflects the value at open time.
    expect(screen.getByText('updated')).toBeInTheDocument();
  });

  it('seeds the live resolver at MOUNT (invoked before any open, for a non-blank first paint)', () => {
    // The resolver is read in the useState initializer so the box is never
    // blank on the very first open / close fade. A regression that only reads
    // it in onOpenChange would leave the seed unset (this catches it).
    vi.useFakeTimers();
    const resolveOnOpen = vi.fn(() => ({ text: 'seeded' }));
    renderWithTooltips(
      <HoverPreview
        kind='image'
        src='/pic.png'
        alt='ref'
        resolveOnOpen={resolveOnOpen}
      >
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    // Fired at mount — before any hover.
    expect(resolveOnOpen).toHaveBeenCalled();
  });

});

describe('HoverPreview — its shape does not depend on having content', () => {
  it('keeps the SAME trigger element when content arrives, and its focus', () => {
    // The wrapper used to return a bare fragment while empty, so a caller whose
    // content comes and goes had its trigger unmounted and remounted — taking
    // keyboard focus with it (#1946: a generate slot being filled or cleared).
    // Reverting that is invisible to every other assertion here, which only
    // ever check that no CARD opens.
    const view = (src?: string): React.JSX.Element => (
      <HoverPreview kind='image' src={src}>
        <button type='button' data-testid='trigger'>
          x
        </button>
      </HoverPreview>
    );
    const { rerender } = renderWithTooltips(view());
    const before = screen.getByTestId('trigger');
    before.focus();
    expect(document.activeElement).toBe(before);

    rerender(view('https://cdn/pic.png'));
    expect(screen.getByTestId('trigger')).toBe(before);
    expect(document.activeElement).toBe(before);

    rerender(view());
    expect(screen.getByTestId('trigger')).toBe(before);
    expect(document.activeElement).toBe(before);
  });
});

describe('HoverPreview — a body of the caller\'s own', () => {
  it('opens on the body it is handed, whatever the kind says', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='image' body={<p data-testid='own-body'>rows</p>}>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    const content = screen.getByTestId('hover-preview-content');
    expect(content.querySelector('[data-testid="own-body"]')).not.toBeNull();
    expect(content.querySelector('img')).toBeNull();
  });
});

describe('HoverPreview — one width for every form', () => {
  const forms: Array<[string, React.JSX.Element]> = [
    ['image', <HoverPreview key='i' kind='image' src='https://cdn/p.png'><span data-testid='trigger'>x</span></HoverPreview>],
    ['video', <HoverPreview key='v' kind='video' src='https://cdn/v.mp4'><span data-testid='trigger'>x</span></HoverPreview>],
    ['audio', <HoverPreview key='a' kind='audio' src='https://cdn/a.mp3'><span data-testid='trigger'>x</span></HoverPreview>],
    ['short text', <HoverPreview key='t' kind='text' text='Hi.'><span data-testid='trigger'>x</span></HoverPreview>],
    ['empty hint', <HoverPreview key='e' kind='image' emptyHint='Nothing yet'><span data-testid='trigger'>x</span></HoverPreview>],
    ['own body', <HoverPreview key='b' kind='image' body={<p>rows</p>}><span data-testid='trigger'>x</span></HoverPreview>],
  ];

  it.each(forms)('%s opens at the same fixed width', (_name, view) => {
    vi.useFakeTimers();
    renderWithTooltips(view);
    openCard(screen.getByTestId('trigger'));
    const inner = screen.getByTestId('hover-preview-content').firstElementChild;
    expect(inner?.className.split(' ')).toContain('w-[220px]');
  });
});


describe('HoverPreview — a stored image shows its preview (inner#1320)', () => {
  beforeEach(() => {
    resetPreviewRecords();
  });

  it('kind=image with a stored address renders the preview address', () => {
    vi.useFakeTimers();
    const stored =
      'https://resource-dev.breatic.cc/image/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679.png';
    renderWithTooltips(
      <HoverPreview kind='image' src={stored} alt='a picture'>
        <span data-testid='trigger'>chip</span>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.getByAltText('a picture').getAttribute('src')).toBe(`${stored}.preview.webp`);
  });
});

describe('the note under a picture (inner#1827)', () => {
  it('names what the text is and reads it when the card opens', () => {
    vi.useFakeTimers();
    let words = 'one person standing';
    renderWithTooltips(
      <HoverPreview kind='image' src='/pose.png' note={() => words}>
        <button type='button' data-testid='trigger'>pose</button>
      </HoverPreview>,
    );
    words = 'one person sitting';
    openCard(screen.getByTestId('trigger'));
    const note = screen.getByTestId('hover-preview-note');
    expect(note).toHaveTextContent('Sent to the model with the picture');
    expect(note).toHaveTextContent('one person sitting');
  });

  it('is not there for a picture without one', () => {
    vi.useFakeTimers();
    renderWithTooltips(
      <HoverPreview kind='image' src='/pic.png' note={() => undefined}>
        <button type='button' data-testid='trigger'>pic</button>
      </HoverPreview>,
    );
    openCard(screen.getByTestId('trigger'));
    expect(screen.queryByTestId('hover-preview-note')).toBeNull();
  });
});
