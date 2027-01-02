// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The thumbnail strip under a node that holds several results (inner#2037,
 * design 2.3 and 4.2, approved demo).
 *
 * One square per cell of the last run, drawn as the node history row's
 * thumbnail is (46px, `rounded-content-sm`, a 1px border) with the whole
 * picture in it, the selected one framed with the neutral active border and a done one
 * opening the history row's hover preview; a failed cell shows the history
 * row's failure icon, tells its reason in a tooltip and cannot be picked; a split button follows when two or more cells are done, and stays
 * pressable after a split, each press splitting again. A run of one result has no strip, and the
 * strip gives way to any panel open on its node.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeResultCell, NodeTaskResult } from '@breatic/shared';

vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string, params?: Record<string, unknown>) =>
    params === undefined ? key : `${key} ${JSON.stringify(params)}`,
}));

// The words a key failure is said with on this page, as the Project page's provider hands them out.
const { KEY_WORDS, failureSentence } = vi.hoisted(() => ({
  KEY_WORDS: { payer: 'account', payerUserId: 'u1', viewerUserId: 'u1', upstreamNames: {} },
  failureSentence: vi.fn(),
}));
vi.mock('@web/features/byok/key-failure-words', () => ({ useKeyFailureWords: () => KEY_WORDS }));
vi.mock('@web/spaces/canvas/failure-sentence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/spaces/canvas/failure-sentence')>();
  failureSentence.mockImplementation(actual.failureSentence);
  return { ...actual, failureSentence };
});

// Stands in for the hover preview the history row opens, with what it was handed.
vi.mock('@web/spaces/canvas/nodes/_shared/HoverPreview', () => ({
  HoverPreview: ({ kind, src, poster, followCanvas, above, children }: { kind: string; src?: string; poster?: string; followCanvas?: boolean; above?: React.RefObject<HTMLElement | null>; children: React.ReactNode }) => {
    const [over, setOver] = React.useState<string | null>(null);
    React.useEffect(() => setOver(above?.current?.getAttribute('data-testid') ?? null), [above]);
    return <span data-testid='hover-preview' data-kind={kind} data-src={src} data-poster={poster} data-follow-canvas={String(followCanvas === true)} data-above={over}>{children}</span>;
  },
}));

// Marks every picture drawn through the preview image, with the address it was handed.
vi.mock('@web/components/PreviewImg', () => ({
  PreviewImg: ({ src, className, style }: { src: string; className?: string; style?: React.CSSProperties }) => <img data-testid='preview-img' data-src={src} className={className} style={style} alt='' />,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { NodeScaleContext } from '@web/spaces/canvas/nodes/_shared/node-scale';
import { NodeResultStrip } from '@web/spaces/canvas/nodes/_shared/NodeResultStrip';
import { RESULT_CELL_GAP, RESULT_CELL_SIZE, RESULT_ROWS_MAX, RESULT_STRIP_GAP, RESULTS_PER_ROW, resultStripFlowDepth } from '@web/spaces/canvas/overlay-scale';
import { captureClipboard, cloneForPaste } from '@web/spaces/canvas/node-clipboard';
import { canvasSessions } from '@web/stores/canvas-session';

const REASON = 'The model refused the prompt.';

/**
 * A done cell.
 * @param content - Its address.
 * @returns The cell.
 */
function done(content: string): NodeResultCell {
  return { status: 'done', result: { content, coverUrl: null, width: 512, height: 512, duration: null, mimeType: 'image/png', size: 10 } };
}

const FOUR: NodeResultCell[] = [
  done('https://assets.example.test/a.png'),
  { status: 'failed', reason: REASON },
  done('https://assets.example.test/c.png'),
  done('https://assets.example.test/d.png'),
];

/**
 * Render the strip for node `n1` outside a canvas (the session store of Space `''`).
 * @param props - What differs from a four-cell run with the first selected.
 * @returns The pick and split spies.
 */
function mount(
  props: Partial<React.ComponentProps<typeof NodeResultStrip>> = {},
): { onPick: ReturnType<typeof vi.fn>; onSplit: ReturnType<typeof vi.fn> } {
  const onPick = vi.fn();
  const onSplit = vi.fn();
  render(
    <TooltipProvider>
      <NodeResultStrip nodeId='n1' medium='video' results={FOUR} selectedResult={0} onPick={onPick} onSplit={onSplit} {...props} />
    </TooltipProvider>,
  );
  return { onPick, onSplit };
}

beforeEach(() => {
  canvasSessions.of('').getState().closeActivePanel();
});

afterEach(() => {
  canvasSessions.of('').getState().closeActivePanel();
});

describe('NodeResultStrip — whether it is drawn', () => {
  it('draws one cell per result of the run', () => {
    mount();
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
    for (const index of [0, 1, 2, 3]) expect(screen.getByTestId(`node-result-${String(index)}`)).toBeInTheDocument();
    expect(screen.queryByTestId('node-result-4')).toBeNull();
  });

  it('draws nothing for a run of one result, or with no results', () => {
    mount({ results: [done('https://assets.example.test/a.png')] });
    expect(screen.queryByTestId('node-result-strip')).toBeNull();
    mount({ results: undefined });
    expect(screen.queryByTestId('node-result-strip')).toBeNull();
    // The case would pass on a component that never renders; the four-cell
    // strip proves this one does.
    mount();
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });

  it('draws nothing on a copy left with one done cell', () => {
    const captured = captureClipboard(
      ['n1'],
      [{ id: 'n1', type: 'image', position: { x: 0, y: 0 } }],
      () => ({ name: 'IMG', locked: false, content: 'https://assets.example.test/c.png', results: [FOUR[1], FOUR[2]], selectedResult: 1 }),
      [],
      { projectId: 'p', spaceId: 's' },
    );
    const clone = cloneForPaste(captured, 'u2', { dx: 0, dy: 0 }).nodes[0].data;

    mount({ results: clone.results as NodeResultCell[], selectedResult: clone.selectedResult as number });

    expect(screen.queryByTestId('node-result-strip')).toBeNull();
    expect(clone.results).toEqual([FOUR[2]]);
  });

  it('gives way to any panel open on its node, and comes back when the panel closes', () => {
    mount();
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();

    act(() => canvasSessions.of('').getState().openGeneratePanel('n1', 'image'));
    expect(screen.queryByTestId('node-result-strip')).toBeNull();

    act(() => canvasSessions.of('').getState().openHistoryPanel('n1'));
    expect(screen.queryByTestId('node-result-strip')).toBeNull();

    act(() => canvasSessions.of('').getState().closeActivePanel());
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });

  it('stays while a panel is open on another node', () => {
    mount();
    act(() => canvasSessions.of('').getState().openGeneratePanel('other', 'image'));
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });
});

describe('NodeResultStrip — the cells', () => {
  it('frames the selected cell only', () => {
    mount({ selectedResult: 2 });
    expect(screen.getByTestId('node-result-2')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('node-result-0')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('node-result-3')).toHaveAttribute('aria-pressed', 'false');
  });

  it('picks a done cell when it is clicked', () => {
    const { onPick } = mount();
    fireEvent.click(screen.getByTestId('node-result-3'));
    expect(onPick).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('marks a failed cell, ignores a click on it and tells its reason on hover', async () => {
    const { onPick } = mount();
    const failed = screen.getByTestId('node-result-1');
    expect(failed).toHaveAttribute('data-failed', 'true');

    fireEvent.click(failed);
    expect(onPick).not.toHaveBeenCalled();

    await userEvent.hover(failed);
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent(REASON);
    // Said the way the task list says it: with the node's medium and the page's key words.
    expect(failureSentence).toHaveBeenCalledWith(REASON, expect.any(Function), 'video', KEY_WORDS);
  });

  // The model's own words are kept as it said them, English on an Arabic page.
  it('tells a reason in the direction of its own words, as it was stored (inner#2466)', async () => {
    mount();
    await userEvent.hover(screen.getByTestId('node-result-1'));
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toBe(REASON);
    expect(tip.closest('[dir]')).toHaveAttribute('dir', 'auto');
  });

  it('draws its tips through the body, so the next node does not cover them', async () => {
    mount();
    await userEvent.hover(screen.getByTestId('node-result-1'));
    const failedTip = await screen.findByRole('tooltip');
    expect(screen.getByTestId('node-result-strip').contains(failedTip)).toBe(false);
    await userEvent.unhover(screen.getByTestId('node-result-1'));

    await userEvent.hover(screen.getByTestId('node-result-split'));
    const splitTip = await screen.findByRole('tooltip');
    expect(screen.getByTestId('node-result-strip').contains(splitTip)).toBe(false);
  });
});

describe('NodeResultStrip — drawn as the history row thumbnail', () => {
  it('draws every cell and the split square as a 46px square with rounded-content-sm corners and a 1px border', () => {
    mount();
    for (const id of ['node-result-0', 'node-result-1', 'node-result-2', 'node-result-3', 'node-result-split']) {
      const cell = screen.getByTestId(id);
      for (const name of ['h-[46px]', 'w-[46px]', 'rounded-content-sm', 'border']) expect(cell).toHaveClass(name);
    }
    expect(screen.getByTestId('node-result-2')).toHaveClass('border-border');
  });

  it('shows the whole picture in its square, uncropped, on the transparency checkerboard', () => {
    mount({ medium: 'image' });
    for (const picture of screen.getAllByTestId('preview-img')) {
      expect(picture).toHaveClass('max-h-full', 'max-w-full');
      expect(picture).not.toHaveClass('object-cover');
      expect(picture.style.backgroundImage).toContain('repeating-conic-gradient');
    }
  });

  it('darkens the border of a cell under the pointer as a canvas node does, and never the selected one', () => {
    mount({ selectedResult: 0 });
    expect(screen.getByTestId('node-result-2')).toHaveClass('hover-enabled:border-foreground-disabled');
    expect(screen.getByTestId('node-result-0')).not.toHaveClass('hover-enabled:border-foreground-disabled');
  });

  it('frames the cell the node shows with the neutral active border', () => {
    mount({ selectedResult: 2 });
    expect(screen.getByTestId('node-result-2')).toHaveClass('border-active-border');
    expect(screen.getByTestId('node-result-2')).not.toHaveClass('border-status-selected');
    expect(screen.getByTestId('node-result-0')).not.toHaveClass('border-active-border');
  });

  it('marks a failed cell with the history row failure icon in the error colour', () => {
    mount();
    const failed = screen.getByTestId('node-result-1');
    expect(failed.querySelector('.lucide-circle-alert')).not.toBeNull();
    expect(failed).toHaveClass('text-status-error');
  });

  it('shows a film icon for a video with no cover', () => {
    const coverless: NodeResultCell = {
      status: 'done',
      result: { content: 'https://assets.example.test/clip.mp4', coverUrl: null, width: 512, height: 512, duration: 4, mimeType: 'video/mp4', size: 10 },
    };
    mount({ medium: 'video', results: [coverless, coverless] });
    expect(screen.getByTestId('node-result-0').querySelector('.lucide-film')).not.toBeNull();
  });

  it('spaces the squares as the task-count column does', () => {
    mount();
    expect(screen.getByTestId('node-result-strip')).toHaveClass('gap-1');
  });

  it('opens the history row hover preview on a done picture cell, following the canvas', () => {
    mount({ medium: 'image' });
    const preview = screen.getByTestId('node-result-0').closest('[data-testid="hover-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'image');
    expect(preview).toHaveAttribute('data-src', 'https://assets.example.test/a.png');
    expect(preview).toHaveAttribute('data-follow-canvas', 'true');
    // A failed cell has nothing to preview.
    expect(screen.getByTestId('node-result-1').closest('[data-testid="hover-preview"]')).toBeNull();
  });

  it('opens a playable preview on a done video cell, its cover as the poster', () => {
    const covered: NodeResultCell = {
      status: 'done',
      result: { content: 'https://assets.example.test/clip.mp4', coverUrl: 'https://assets.example.test/cover.jpg', width: 512, height: 512, duration: 4, mimeType: 'video/mp4', size: 10 },
    };
    mount({ medium: 'video', results: [covered, covered] });
    const preview = screen.getByTestId('node-result-0').closest('[data-testid="hover-preview"]');
    expect(preview).toHaveAttribute('data-kind', 'video');
    expect(preview).toHaveAttribute('data-src', 'https://assets.example.test/clip.mp4');
    expect(preview).toHaveAttribute('data-poster', 'https://assets.example.test/cover.jpg');
  });

  it('draws nothing when the canvas zoom makes its squares too small to hit', () => {
    mount({ shown: false });
    expect(screen.queryByTestId('node-result-strip')).toBeNull();
  });
});

describe('NodeResultStrip — on a sound node (music and sound effects)', () => {
  /**
   * A done sound cell.
   * @param content - Its address.
   * @returns The cell.
   */
  function track(content: string): NodeResultCell {
    return { status: 'done', result: { content, coverUrl: null, width: null, height: null, duration: 30, mimeType: 'audio/mpeg', size: 10 } };
  }

  it('draws each done cell as the history row draws a sound: a music icon and no picture', () => {
    mount({ medium: 'audio', results: [track('https://assets.example.test/a.mp3'), track('https://assets.example.test/b.mp3')] });
    for (const id of ['node-result-0', 'node-result-1']) {
      expect(screen.getByTestId(id).querySelector('.lucide-music')).not.toBeNull();
    }
    expect(screen.queryByTestId('preview-img')).toBeNull();
  });

  it('opens a playable preview of the track on hover', () => {
    mount({ medium: 'audio', results: [track('https://assets.example.test/a.mp3'), track('https://assets.example.test/b.mp3')] });
    const preview = screen.getByTestId('node-result-1').closest('[data-testid="hover-preview"]');
    expect(preview).toHaveAttribute('data-kind', 'audio');
    expect(preview).toHaveAttribute('data-src', 'https://assets.example.test/b.mp3');
    expect(preview).toHaveAttribute('data-follow-canvas', 'true');
  });
});

describe('NodeResultStrip — the split button', () => {
  it('follows the cells when two or more are done, and splits on click', () => {
    const { onSplit } = mount();
    const button = screen.getByTestId('node-result-split');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onSplit).toHaveBeenCalledOnce();
  });

  it('says how many nodes it makes', async () => {
    mount();
    await userEvent.hover(screen.getByTestId('node-result-split'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/canvas\.resultStrip\.split.*"count":3/);
  });

  it('is not there when fewer than two cells are done', () => {
    mount({
      results: [done('https://assets.example.test/a.png'), { status: 'failed', reason: REASON }],
    });
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
    expect(screen.queryByTestId('node-result-split')).toBeNull();
  });

  it('stays pressable after a split, each press splitting again under the same tip', async () => {
    const { onSplit } = mount();
    const button = screen.getByTestId('node-result-split');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onSplit).toHaveBeenCalledTimes(2);
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('data-split');
    await userEvent.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/canvas\.resultStrip\.split.*"count":3/);
  });
});

describe('NodeResultStrip — while a run is in flight', () => {
  it('draws nothing while the node has a run in flight, and the row once it has none', () => {
    mount({ running: true });
    expect(screen.queryByTestId('node-result-strip')).toBeNull();
    mount({ running: false });
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });
});

describe('NodeResultStrip — at canvas zoom', () => {
  it('counter-scales from its top-left corner by the node scale, as the task-count column does', () => {
    render(
      <TooltipProvider>
        <NodeScaleContext.Provider value={2}>
          <NodeResultStrip nodeId='n1' medium='image' results={FOUR} selectedResult={0} onPick={vi.fn()} onSplit={vi.fn()} />
        </NodeScaleContext.Provider>
      </TooltipProvider>,
    );
    let scaled: HTMLElement | null = screen.getByTestId('node-result-strip');
    while (scaled !== null && scaled.style.transform === '') scaled = scaled.parentElement;
    expect(scaled).not.toBeNull();
    expect(scaled!.style.transform).toBe('scale(2)');
    // The origin comes from the Tailwind class, as every other ZoomCounterScaled caller sets it.
    expect(scaled!.classList.contains('origin-top-left')).toBe(true);
  });
});

describe('NodeResultStrip — the thumbnails', () => {
  it('draws each thumbnail through the preview image: a video from its cover, a picture from its content', () => {
    const covered: NodeResultCell = {
      status: 'done',
      result: { content: 'https://assets.example.test/clip.mp4', coverUrl: 'https://assets.example.test/clip-cover.jpg', width: 512, height: 512, duration: 4, mimeType: 'video/mp4', size: 10 },
    };
    mount({ medium: 'video', results: [covered, covered] });
    expect(screen.getAllByTestId('preview-img').map((img) => img.getAttribute('data-src'))).toEqual([
      'https://assets.example.test/clip-cover.jpg',
      'https://assets.example.test/clip-cover.jpg',
    ]);
    cleanup();

    mount({ medium: 'image', results: [done('https://assets.example.test/a.png'), done('https://assets.example.test/b.png')] });
    expect(screen.getAllByTestId('preview-img').map((img) => img.getAttribute('data-src'))).toEqual([
      'https://assets.example.test/a.png',
      'https://assets.example.test/b.png',
    ]);
  });

});

describe('NodeResultStrip — draft results (inner#2410, design 5.4)', () => {
  /**
   * A done video cell, a Seedance 2.5 draft when `draft` is set.
   * @param content - Its address.
   * @param draft - Whether the result is a draft.
   * @returns The cell.
   */
  function clip(content: string, draft: boolean): NodeResultCell {
    const result = { content, coverUrl: null, width: 854, height: 480, duration: 8, mimeType: 'video/mp4', size: 10 };
    const info = { taskId: 'task-draft', resultIndex: 0, createdAt: 1_765_000_000_000, duration: 8, aspectRatio: '16:9', videoSeconds: 0 };
    return { status: 'done', result: (draft ? { ...result, draft: info } : result) as NodeTaskResult };
  }

  it('marks every draft cell inside the cell, and no other cell', () => {
    mount({
      medium: 'video',
      results: [
        clip('https://assets.example.test/a.mp4', true),
        clip('https://assets.example.test/b.mp4', false),
        clip('https://assets.example.test/c.mp4', true),
        { status: 'failed', reason: REASON },
      ],
    });

    const marks = screen.getAllByTestId('result-cell-draft');
    expect(marks).toHaveLength(2);
    expect(screen.getByTestId('node-result-0')).toContainElement(marks[0]);
    expect(screen.getByTestId('node-result-2')).toContainElement(marks[1]);
    expect(screen.getByTestId('node-result-1').querySelector('[data-testid="result-cell-draft"]')).toBeNull();
    expect(screen.getByTestId('node-result-3').querySelector('[data-testid="result-cell-draft"]')).toBeNull();
  });

  it('marks no cell when no result is a draft', () => {
    mount({ medium: 'video', results: [clip('https://assets.example.test/a.mp4', false), clip('https://assets.example.test/b.mp4', false)] });
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
    expect(screen.queryByTestId('result-cell-draft')).toBeNull();
  });
});

// inner#2467: a run may answer up to a hundred pictures.
describe('NodeResultStrip — many results', () => {
  const many = (count: number): NodeResultCell[] => Array.from({ length: count }, (_, index) => done(`https://assets.example.test/${String(index)}.png`));

  it('keeps up to eight in one row, with no scroller', () => {
    mount({ results: many(8) });
    expect(screen.queryByTestId('result-scroll')).toBeNull();
    expect(screen.getByTestId('result-rows')).toHaveClass('flex');
  });

  it('wraps nine into rows of eight, still with no scroller', () => {
    mount({ results: many(9) });
    expect(screen.getByTestId('result-rows')).toHaveClass('grid', 'grid-cols-8');
    expect(screen.queryByTestId('result-scroll')).toBeNull();
  });

  it('scrolls past three rows, the split square staying outside the scroller', () => {
    const { onPick, onSplit } = mount({ results: many(25) });
    const scroll = screen.getByTestId('result-scroll');
    expect(scroll).toContainElement(screen.getByTestId('node-result-24'));
    const split = screen.getByTestId('node-result-split');
    expect(scroll).not.toContainElement(split);

    fireEvent.click(screen.getByTestId('node-result-24'));
    fireEvent.click(split);

    expect(onPick).toHaveBeenCalledWith(24);
    expect(onSplit).toHaveBeenCalledTimes(1);
  });

  it('keeps the wheel over the scroller from moving the canvas', () => {
    mount({ results: many(25) });
    expect(screen.getByTestId('result-scroll').closest('.nowheel')).not.toBeNull();
  });

  it('draws twenty-four in three rows without a scroller', () => {
    mount({ results: many(24) });
    expect(screen.queryByTestId('result-scroll')).toBeNull();
  });

  it('opens every preview above the first row, whichever row is pointed at', () => {
    mount({ results: many(20) });
    expect(new Set(screen.getAllByTestId('hover-preview').map((each) => each.getAttribute('data-above')))).toEqual(new Set(['result-rows']));
    cleanup();
    mount({ results: many(35) });
    expect(new Set(screen.getAllByTestId('hover-preview').map((each) => each.getAttribute('data-above')))).toEqual(new Set(['result-scroll']));
  });

  describe('the selected cell in a scrolled strip', () => {
    /** Rows of 50px in a scroller 173px tall: the fifth row's cell lies below what shows. */
    const boxes = (element: Element): DOMRect =>
      element.getAttribute('aria-pressed') === 'true' ? new DOMRect(0, 200, 46, 46) : new DOMRect(0, 0, 396, 173);
    let scrolled: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return boxes(this);
      });
      scrolled = vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(() => undefined);
    });

    afterEach(() => vi.restoreAllMocks());

    it('is brought into view when the strip appears, and again when it comes back after a panel', () => {
      mount({ results: many(35), selectedResult: 32 });
      expect(scrolled).toHaveBeenCalledExactlyOnceWith({ top: 73, behavior: 'instant' });

      act(() => canvasSessions.of('').getState().openHistoryPanel('n1'));
      act(() => canvasSessions.of('').getState().closeActivePanel());
      expect(scrolled).toHaveBeenCalledTimes(2);
    });

    it('does not move the strip when the user picks another cell', () => {
      const strip = (selectedResult: number): React.JSX.Element => (
        <TooltipProvider>
          <NodeResultStrip nodeId='n1' medium='image' results={many(35)} selectedResult={selectedResult} onPick={vi.fn()} onSplit={vi.fn()} />
        </TooltipProvider>
      );
      const { rerender } = render(strip(32));
      scrolled.mockClear();
      rerender(strip(3));
      expect(screen.getByTestId('node-result-3')).toHaveAttribute('aria-pressed', 'true');
      expect(scrolled).not.toHaveBeenCalled();
    });
  });
});

describe('the room a layout leaves for the strip (inner#1858)', () => {
  it('is worked out from the sizes the strip is drawn with', () => {
    mount({ results: Array.from({ length: 25 }, (_, index) => done(`https://assets.example.test/${String(index)}.png`)) });

    expect(screen.getByTestId('node-result-0').className).toContain(`h-[${String(RESULT_CELL_SIZE)}px]`);
    expect(screen.getByTestId('result-rows').className).toContain(`gap-${String(RESULT_CELL_GAP / 4)} `);
    expect(screen.getByTestId('result-rows').className).toContain(`grid-cols-${String(RESULTS_PER_ROW)}`);
    expect(screen.getByTestId('node-result-strip').className).toContain(`pt-${String(RESULT_STRIP_GAP / 4)}`);
    expect(screen.getByTestId('result-scroll').innerHTML).toContain(`max-h-[${String(RESULT_ROWS_MAX)}px]`);
  });

  it('is none without a strip, one row up to eight results, and stops at the rows shown before scrolling', () => {
    expect([undefined, 1].map(resultStripFlowDepth)).toEqual([0, 0]);
    expect([2, 8].map(resultStripFlowDepth)).toEqual([108, 108]);
    expect(resultStripFlowDepth(9)).toBe(2 * (8 + 46 + 4 + 46));
    expect([25, 80].map(resultStripFlowDepth)).toEqual([2 * (8 + 173), 2 * (8 + 173)]);
  });
});
