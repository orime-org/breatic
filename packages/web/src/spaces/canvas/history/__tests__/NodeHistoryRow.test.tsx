// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { screen, act, cleanup, fireEvent, within } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

import type { NodeHistoryEntry } from '@web/data/api/canvas';
import { resetPreviewRecords } from '@web/lib/preview-src';
import {
  NodeHistoryRow,
  type HistoryModality,
} from '@web/spaces/canvas/history/NodeHistoryRow';
import { HOVER_OPEN_DELAY_MS } from '@web/spaces/canvas/nodes/_shared/hover-preview-timing';
import {
  expectChosenFill,
  expectHoverableSiblingFill,
} from '@web/test-utils/selection-fill';

import type * as RequestModule from '@web/data/api/request';
// A video row's preview reads its presentation (frames-split §7.8); the read stays pending, so it plays the original.
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof RequestModule>()),
  apiGet: vi.fn(() => new Promise<never>(() => undefined)),
}));

// t(key) → key, so assertions target the i18n key the chip renders.
vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

// The audio/video preview mounts a real <audio>/<video>; jsdom lacks play/pause.
// Same polyfill the HoverPreview / MediaPlayer suites use.
beforeAll(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/**
 * Opens a row's HoverPreview by hovering its 46px thumbnail trigger and
 * advancing past the open delay (fake timers cross Radix's grace
 * synchronously). The card content is portaled to `document.body`.
 * @param trigger - The thumbnail trigger element to hover.
 * @returns Nothing; the card content is mounted after it resolves.
 */
function openPreview(trigger: HTMLElement): void {
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
  act(() => {
    vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 10);
  });
}

/**
 * Builds a history-entry fixture. Defaults to a FAILED generation — failed rows
 * have no previewable media (`previewFor` returns null), so no HoverPreview
 * card is mounted and the row renders standalone.
 * @param over - Field overrides merged onto the failed-generation default.
 * @returns A {@link NodeHistoryEntry}.
 */
function entry(over: Partial<NodeHistoryEntry> = {}): NodeHistoryEntry {
  return {
    id: 'h1',
    operatorName: null,
    entryType: 'generation',
    status: 'failed',
    content: null,
    thumbnailUrl: null,
    errorMessage: 'boom',
    metadata: {},
    mediaWidth: null,
    mediaHeight: null,
    duration: null,
    mimeType: null,
    size: null,
    createdAt: '2026-07-21T00:00:00.000Z',
    ...over,
  };
}

/**
 * Renders a row with the given entry.
 * @param e - The history entry to render.
 * @param modality - The host node modality (defaults to image).
 * @returns Nothing.
 */
function renderRow(
  e: NodeHistoryEntry,
  modality: HistoryModality = 'image',
): void {
  renderWithTooltips(
    <NodeHistoryRow
      projectId='p'
      entry={e}
      modality={modality}
      isCurrent={false}
      isFocused={false}
      onRestore={() => {}}
    />,
  );
}

describe('NodeHistoryRow (#1619)', () => {
  it('shows what a generation cost to at most two decimals, rounded up (inner#1666)', () => {
    renderRow(entry({ status: 'success', errorMessage: null, metadata: { credits: 3.4512 } }));
    expect(screen.getByText('3.46')).toBeInTheDocument();
  });

  // The box that cuts a name takes the name's direction, so in Arabic a Latin one is cut at its end, not its beginning.
  it.each([
    ['the uploaded file', { entryType: 'upload' as const, metadata: { filename: 'holiday-in-lisbon.mp4' } }, 'holiday-in-lisbon.mp4'],
    ['the words of a snapshot', { entryType: 'snapshot' as const, content: 'Before the client call' }, 'Before the client call'],
  ])('cuts %s in its own direction (inner#2466)', (_, over, name) => {
    renderRow(entry({ status: 'success', errorMessage: null, ...over }));
    expect(screen.getByText(name).closest('.truncate')).toHaveAttribute('dir', 'auto');
  });

  // inner#1743: delivered before its upstream billed it, the run shows what is known so far.
  it('marks a generation still being billed, its known part as a lower bound', () => {
    renderRow(entry({ status: 'success', errorMessage: null, metadata: { credits: 12.5, billing: 'pending' } }));
    expect(screen.getByText('≥ 12.5')).toBeInTheDocument();
    expect(screen.getByText('credits.billingPending')).toBeInTheDocument();
  });

  it('shows a billed generation without the mark', () => {
    renderRow(entry({ status: 'success', errorMessage: null, metadata: { credits: 18 } }));
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(screen.queryByText('credits.billingPending')).toBeNull();
  });

  // #1 (user 2026-07-22): the type chip states ONLY the type (Generated /
  // Upload), never the outcome. Before the fix a FAILED row's chip rendered
  // `canvas.history.failed` ("Can't restore") and the type key was absent —
  // mislabelling the entry and duplicating the right-slot action.
  it('failed generation row: the type chip states the TYPE, not the failure', () => {
    renderRow(entry({ entryType: 'generation', status: 'failed' }));
    expect(screen.getByText('canvas.history.typeGeneration')).toBeTruthy();
  });

  // A20: a mini-tool result is named by its tool, as its task row is, whichever
  // way its bytes reached the node (a browser export lands as an upload).
  it('names the mini-tool that made the result instead of the way it landed', () => {
    renderRow(entry({ entryType: 'upload', status: 'success', metadata: { toolId: 'image.crop', filename: 'CROP.png' } }));
    expect(screen.getByText('canvas.miniTool.image.crop.label')).toBeTruthy();
    expect(screen.queryByText('canvas.history.typeUpload')).toBeNull();
  });

  it('upload row: the type chip states Upload', () => {
    renderRow(entry({ entryType: 'upload', status: 'failed' }));
    expect(screen.getByText('canvas.history.typeUpload')).toBeTruthy();
  });

  // A cause this product knows travels as a code and becomes a sentence
  // where the user's language is. The task list beside this panel has
  // always done that; a row here printing the identifier shows the user
  // `understand_over_cap` in every language.
  it('says a cause this product knows in the user language', () => {
    renderRow(entry({ status: 'failed', errorMessage: 'understand_over_cap' }));
    expect(
      screen.getByText('canvas.task.failure.understand_over_cap'),
    ).toBeTruthy();
  });

  // Anything else is what some provider said about its own failure, and it
  // travels as itself.
  it('passes a provider own words through', () => {
    renderRow(
      entry({ status: 'failed', errorMessage: 'the model is overloaded' }),
    );
    expect(screen.getByText('the model is overloaded')).toBeTruthy();
  });

  it('fills the row the node is on past the fill the others take under the pointer', () => {
    renderWithTooltips(
      <>
        <NodeHistoryRow
          projectId='p'
          entry={entry()}
          modality='image'
          isCurrent
          isFocused={false}
          onRestore={() => {}}
        />
        <NodeHistoryRow
          projectId='p'
          entry={entry({ id: 'h2' })}
          modality='image'
          isCurrent={false}
          isFocused={false}
          onRestore={() => {}}
        />
      </>,
    );
    const [current, idle] = screen.getAllByTestId('node-history-row');
    expectChosenFill(current);
    expectHoverableSiblingFill(idle);
  });

  // Who-operated (#1619): the operator's joined display name shows next to the
  // time when resolved, and the row falls back to time alone when it is null.
  it('shows the operator name AND its separator next to the time when resolved', () => {
    renderRow(entry({ operatorName: 'Justin' }));
    expect(screen.getByText('Justin')).toBeTruthy();
    // The "·" separator renders WITH the name — both gated on operatorName.
    expect(screen.queryByText('·')).not.toBeNull();
  });

  it('shows only the time — no name, no orphan separator — when unresolved (null)', () => {
    renderRow(entry({ operatorName: null }));
    expect(screen.queryByText('Justin')).toBeNull();
    // A null operator falls back to the time ALONE: the "·" separator must not
    // render on its own. Guards against an unconditional separator leaving a
    // dangling "·" on every unresolved row (Gate-2 caught the vacuous version).
    expect(screen.queryByText('·')).toBeNull();
  });
});

// #1814: the row's hover preview is the unified `HoverPreview` (HoverCard) — an
// image row pops a static big image, while audio / video rows now pop a
// PLAYABLE preview (MediaPlayer) sourced from the result asset (previously the
// image-only preview meant audio had none). The trigger is the 46px thumbnail
// (the row's first grid cell); a row with no previewable media (failed, or a
// success with no content URL) is not wrapped and pops no card.
describe('NodeHistoryRow — unified hover preview (#1814)', () => {
  /**
   * The row's 46px thumbnail trigger (its first grid cell). When the row has a
   * preview it is the HoverCard trigger (carries `data-state`); otherwise it is
   * the bare thumbnail.
   * @returns The trigger element.
   */
  function thumbTrigger(): HTMLElement {
    return screen.getByTestId('node-history-row')
      .firstElementChild as HTMLElement;
  }

  it('image row → static <img> preview, no MediaPlayer', () => {
    vi.useFakeTimers();
    renderRow(
      entry({
        status: 'success',
        content: '/pic.png',
        thumbnailUrl: '/thumb.png',
      }),
      'image',
    );
    openPreview(thumbTrigger());
    const card = screen.getByTestId('hover-preview-content');
    // The preview <img> has an empty alt (decorative), so it has the
    // `presentation` role, not `img` — query it structurally.
    const img = card.querySelector('img') as HTMLImageElement;
    // Preview src is thumbnailUrl ?? content (unchanged from the old thumbSrc).
    expect(img.getAttribute('src')).toBe('/thumb.png');
    expect(within(card).queryByTestId('media-element')).not.toBeInTheDocument();
  });

  // inner#1844: full screen shows the original, not the thumbnail.
  it('image row → full screen shows the original from content', () => {
    vi.useFakeTimers();
    renderRow(
      entry({
        status: 'success',
        content: '/pic.png',
        thumbnailUrl: '/thumb.png',
      }),
      'image',
    );
    openPreview(thumbTrigger());
    fireEvent.click(screen.getByTestId('media-fullscreen-button'));
    expect(screen.getByTestId('media-fullscreen-image').getAttribute('src')).toBe('/pic.png');
  });

  it('video row → PLAYABLE MediaPlayer <video> from content, poster = thumbnailUrl', () => {
    vi.useFakeTimers();
    renderRow(
      entry({
        status: 'success',
        content: '/clip.mp4',
        thumbnailUrl: '/cover.jpg',
      }),
      'video',
    );
    openPreview(thumbTrigger());
    const card = screen.getByTestId('hover-preview-content');
    const media = within(card).getByTestId('media-element');
    expect(media.tagName).toBe('VIDEO');
    // The video URL (not the cover) feeds the playable element; the cover is
    // its poster.
    expect(media.getAttribute('src')).toBe('/clip.mp4');
  });

  it('audio row → PLAYABLE MediaPlayer <audio> (previously had NO preview)', () => {
    vi.useFakeTimers();
    renderRow(
      entry({ status: 'success', content: '/song.mp3', thumbnailUrl: null }),
      'audio',
    );
    openPreview(thumbTrigger());
    const card = screen.getByTestId('hover-preview-content');
    const media = within(card).getByTestId('media-element');
    expect(media.tagName).toBe('AUDIO');
    expect(media.getAttribute('src')).toBe('/song.mp3');
  });

  it('failed row → no preview card (trigger passes through unwrapped)', () => {
    vi.useFakeTimers();
    renderRow(entry({ status: 'failed', content: null }), 'image');
    openPreview(thumbTrigger());
    expect(
      screen.queryByTestId('hover-preview-content'),
    ).not.toBeInTheDocument();
  });

  it('success row with no content URL → no preview card', () => {
    vi.useFakeTimers();
    renderRow(
      entry({ status: 'success', content: null, thumbnailUrl: null }),
      'audio',
    );
    openPreview(thumbTrigger());
    expect(
      screen.queryByTestId('hover-preview-content'),
    ).not.toBeInTheDocument();
  });
});

describe('a text node’s rows (#2175)', () => {
  // A read produces words, not a file. There is no image to show for them, so
  // the thumbnail slot says what the row is the way the canvas says it —
  // the same icon a text node carries.
  it('shows the text icon rather than reaching for an image', () => {
    renderRow(
      entry({ status: 'success', content: 'A red bicycle.' }),
      'text',
    );
    const row = screen.getByTestId('node-history-row');
    expect(row.querySelector('img')).toBeNull();
    expect(row.querySelector('svg.lucide-file-text')).not.toBeNull();
  });

  // The words themselves are the preview: an icon tells the user nothing
  // about which of several reads this row is.
  it('previews the words the row holds', () => {
    vi.useFakeTimers();
    renderRow(
      entry({ status: 'success', content: 'A red bicycle against a wall.' }),
      'text',
    );
    openPreview(
      screen.getByTestId('node-history-row').firstElementChild as HTMLElement,
    );
    const card = screen.getByTestId('hover-preview-content');
    expect(card.textContent).toContain('A red bicycle against a wall.');
  });

  // A row a user asked to keep is neither of the two the chip knew: nothing
  // generated it and nobody uploaded it — they typed it and said keep this.
  it('states Snapshot on a row the user asked to keep', () => {
    renderRow(
      entry({ entryType: 'snapshot', status: 'success', content: 'kept' }),
      'text',
    );
    expect(screen.getByText('canvas.history.typeSnapshot')).toBeTruthy();
  });
});

describe('reading a row against its fill (#2186)', () => {
  // muted-foreground measures under 4.5:1 on the chosen fill in both themes
  // and on the dark hover fill. The secondary text on a filled row takes
  // foreground-secondary instead.
  const SECONDARY = 'text-foreground-secondary';
  const MUTED = /(^|\s)text-muted-foreground(\s|$)/;

  it('sets the chip, time, operator and Current tag in foreground-secondary on the current row', () => {
    renderWithTooltips(
      <NodeHistoryRow
        projectId='p'
        entry={entry({ entryType: 'snapshot', status: 'success', content: 'kept', operatorName: 'Lin' })}
        modality='text'
        isCurrent
        isFocused={false}
        onRestore={() => {}}
      />,
    );
    const chip = screen.getByText('canvas.history.typeSnapshot');
    const meta = screen.getByText('Lin').parentElement as HTMLElement;
    const tag = screen.getByText('canvas.history.current');
    for (const el of [chip, meta, tag]) {
      expect(el.className).toContain(SECONDARY);
      expect(el.className).not.toMatch(MUTED);
    }
  });

  it('turns the same text foreground-secondary while the pointer is on another row', () => {
    renderWithTooltips(
      <NodeHistoryRow
        projectId='p'
        entry={entry({ entryType: 'snapshot', status: 'success', content: 'kept', operatorName: 'Lin' })}
        modality='text'
        isCurrent={false}
        isFocused={false}
        onRestore={() => {}}
      />,
    );
    expect(screen.getByTestId('node-history-row').className).toMatch(/(^|\s)group(\s|$)/);
    const chip = screen.getByText('canvas.history.typeSnapshot');
    const meta = screen.getByText('Lin').parentElement as HTMLElement;
    for (const el of [chip, meta]) {
      expect(el.className).toMatch(MUTED);
      expect(el.className).toContain(`group-hover:${SECONDARY}`);
    }
  });
});

describe('the Restore action (#2186)', () => {
  // One row carries the emphasis (the current one); Restore on every other
  // row takes the outline weight the design system already defines.
  it('renders Restore in the outline variant', () => {
    renderRow(entry({ status: 'success', content: 'https://cdn.example.com/a.png' }));
    const restore = screen.getByTestId('node-history-restore');
    expect(restore.className).toContain('border-border');
    expect(restore.className).toContain('bg-background');
    expect(restore.className).not.toContain('bg-primary');
  });
});

describe('a snapshot row names its words (#2186)', () => {
  // A node's history holds each text once, so two snapshot rows always hold
  // different words; the slot beside the chip shows them.
  it('shows the snapshot text beside the chip', () => {
    renderRow(
      entry({ entryType: 'snapshot', status: 'success', content: 'Dawn, two boats in the harbour.' }),
      'text',
    );
    const row = screen.getByTestId('node-history-row');
    expect(within(row).getByText('Dawn, two boats in the harbour.').className).toContain('truncate');
  });
});

describe('NodeHistoryRow — the thumbnail shows the stored preview (inner#1320)', () => {
  beforeEach(() => {
    resetPreviewRecords();
  });

  it('a stored image renders its preview address in the 46px thumbnail', () => {
    const stored =
      'https://resource-dev.breatic.cc/image/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679.png';
    renderRow(entry({ status: 'success', content: stored }));
    const thumb = screen.getByTestId('node-history-row').firstElementChild as HTMLElement;
    expect(thumb.querySelector('img')?.getAttribute('src')).toBe(`${stored}.preview.webp`);
  });
});
