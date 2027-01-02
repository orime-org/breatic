// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 transitions Dialog (execution design §13.5 in/out, type and length, preview rows; tools design §2 item 6; restore
 * DD transitions web rows "VideoTimelineDialog Dialog shell", "two tracks", "web unit tests"; demo v15 timeline-editor.tsx):
 * - the Dialog holds exactly the two clips, the node's current video first, each on its own track drawn by the Timeline
 *   Space's track area (`TimelineTrackArea`); clips cannot be moved, inserted or deleted, only trimmed at both ends;
 * - each clip's in and out are frames of that clip's own grid: trimming the second clip, whose rate differs from the output
 *   grid (the first clip's), moves its in or out by single frames of its own grid, at 24 fps against 30 fps and at
 *   30000/1001 fps against 30 fps alike (it never sticks or jumps by several frames, as `timelineTrimHead` would);
 * - one Swap order control reverses the clips, each keeping its in/out, and the transition stays between them with its
 *   length in seconds unchanged;
 * - there is one transition, whose type (Cut, Fade, Wipe left, Wipe right) and length in seconds are edited the same
 *   whichever clip is selected; Cut has no length.
 *
 * The Dialog's props are the restored ones (`open`, `onOpenChange`, `draft`, `onChange`, `inputNames`, `inputGrids`,
 * `disabled`, `onRun`); the in-memory timeline names its clips by the draft's clip ids. The GL preview is replaced: jsdom
 * cannot draw it and it is pinned in `VideoTimelinePreview.frame-sync.test.ts`.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t, type FrameRate } from '@breatic/shared';
import type { VideoPlanGrid, VideoToolDraftById } from '@breatic/shared/mini-tools';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/mini-tool/video/VideoTimelinePreview', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  VideoTimelinePreview: () => null,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { ApiException } from '@web/data/api/types';
import { toast } from '@web/lib/toast';
import { useCanvasStore } from '@web/stores/canvas';
import { directionAt, turnPageRightToLeft } from '@web/test-utils/right-to-left';
import { TIMELINE_TRACK_HEADER_PX } from '@web/spaces/timeline/timeline-zoom';
import { VideoTimelineDialog } from '../video/VideoTimelineDialog';

type Draft = VideoToolDraftById['video.transitions'];
type Clip = Draft['params']['clips'][number];

const HOST = '10000000-0000-4000-8000-000000000001';
const PICKED_NODE = '10000000-0000-4000-8000-000000000002';
const CURRENT_INPUT = '60000000-0000-4000-8000-000000000001';
const PICKED_INPUT = '60000000-0000-4000-8000-000000000002';
const HOST_CLIP = '50000000-0000-4000-8000-000000000001';
const PICKED_CLIP = '50000000-0000-4000-8000-000000000002';
const source = { nodeId: HOST, canonicalURL: 'https://media.example.test/a.mp4', mediaInfo: { width: 960, height: 540, duration: 6, mimeType: 'video/mp4' } };
const OUTPUT: VideoPlanGrid = { fps: { numerator: 30, denominator: 1 }, frameCount: 180 };
// The current clip: frames 30–150 of its 30 fps grid, then a 0.5 s fade.
const hostClip: Clip = { clipId: HOST_CLIP, inputId: CURRENT_INPUT, in: 30, out: 150, transition: { kind: 'fade', duration: 0.5 } };

/**
 * The picked clip's grid at a rate, five seconds long.
 * @param fps - Its rate.
 * @returns The grid.
 */
function pickedGrid(fps: FrameRate): VideoPlanGrid {
  return { fps, frameCount: Math.floor(5 * fps.numerator / fps.denominator) };
}

/**
 * The two-clip draft: the current video, then the picked input over its first four seconds.
 * @param fps - The picked input's grid rate.
 * @returns The draft and the picked clip.
 */
function twoClips(fps: FrameRate = { numerator: 30, denominator: 1 }): { draft: Draft; picked: Clip } {
  const picked: Clip = { clipId: PICKED_CLIP, inputId: PICKED_INPUT, in: 0, out: Math.floor(4 * fps.numerator / fps.denominator), transition: { kind: 'cut', duration: 0 } };
  const draft: Draft = {
    version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source,
    inputs: [
      { inputId: CURRENT_INPUT, url: source.canonicalURL, mediaInfo: source.mediaInfo, sourceNodeId: HOST },
      { inputId: PICKED_INPUT, url: 'https://media.example.test/b.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' }, sourceNodeId: PICKED_NODE },
    ],
    params: { clips: [hostClip, picked] },
  };
  return { draft, picked };
}

/**
 * Mounts the open Dialog on a two-clip draft.
 * @param draft - The draft.
 * @param pickedFps - The picked input's grid rate.
 * @param extra - Props over the defaults.
 * @returns The edit spy.
 */
function open(draft: Draft, pickedFps: FrameRate = { numerator: 30, denominator: 1 }, extra: object = {}): ReturnType<typeof vi.fn> {
  const onChange = vi.fn();
  const proposed: object = { ...extra, inputGrids: new Map([[CURRENT_INPUT, OUTPUT], [PICKED_INPUT, pickedGrid(pickedFps)]]) };
  render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><VideoTimelineDialog open onOpenChange={vi.fn()} draft={draft} onChange={onChange}
    inputNames={new Map([[CURRENT_INPUT, 'Current'], [PICKED_INPUT, 'Picked']])} disabled={false} onRun={vi.fn()} {...proposed} /></TooltipProvider></QueryClientProvider>);
  return onChange;
}

/**
 * The draft handed to the last `onChange` call.
 * @param onChange - The spy.
 * @returns That draft.
 */
function lastDraft(onChange: ReturnType<typeof vi.fn>): Draft {
  expect(onChange).toHaveBeenCalled();
  return onChange.mock.calls.at(-1)![0] as Draft;
}

/**
 * Send one primary-button pointer event at a horizontal position, as dnd-kit's pointer sensor reads it.
 * @param target - The element pressed, or the document the sensor listens on after the press.
 * @param type - The pointer event.
 * @param clientX - The horizontal viewport position.
 */
function pointer(target: Element | Document, type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientX: number): void {
  fireEvent[type](target, { clientX, clientY: 10, isPrimary: true, button: 0, buttons: type === 'pointerUp' ? 0 : 1, pointerId: 1 });
}

/**
 * One whole drag: press, pass the activation distance, land at `dx` and release.
 * @param target - What is pressed.
 * @param dx - The final horizontal displacement in pixels.
 * @returns Once the release has settled.
 */
async function drag(target: Element, dx: number): Promise<void> {
  pointer(target, 'pointerDown', 0);
  pointer(document, 'pointerMove', dx >= 0 ? 10 : -10);
  pointer(document, 'pointerMove', dx);
  pointer(document, 'pointerUp', dx);
  await act(async () => { await Promise.resolve(); });
}

/**
 * Whether the values, sorted and without repeats, run up one integer at a time.
 * @param values - The values.
 * @returns Whether they are consecutive integers.
 */
function consecutive(values: readonly number[]): boolean {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  return sorted.every((value, index) => Number.isInteger(value) && (index === 0 || value === sorted[index - 1]! + 1));
}

const ui = (key: string): string => t(`canvas.miniTool.videoUI.${key}`);

/**
 * Every transition type control: each combobox that is not the selected-clip control ("1 · <name>").
 * @returns The triggers.
 */
function transitionTypes(): HTMLElement[] {
  return screen.getAllByRole('combobox').filter((box) => !/^\d+ · /.test(box.textContent ?? ''));
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { pointer(document, 'pointerUp', 0); });

describe('two tracks, current video first (§13.5 preview row; tools design §2 item 6)', () => {
  it('puts each clip on its own track, the current clip on the first', () => {
    open(twoClips().draft);
    const tracks = screen.getAllByTestId(/^timeline-track-/);
    expect(tracks).toHaveLength(2);
    expect(within(tracks[0]!).getByTestId(`timeline-clip-${HOST_CLIP}`)).toBeInTheDocument();
    expect(within(tracks[1]!).getByTestId(`timeline-clip-${PICKED_CLIP}`)).toBeInTheDocument();
  });

  // A dialog runs with the interface wherever it is opened from, so the tracks say their own direction.
  it('runs the tracks from the left in a right-to-left dialog', () => {
    turnPageRightToLeft();
    open(twoClips().draft);
    expect({
      ruler: directionAt(screen.getByTestId('timeline-ruler')),
      clip: directionAt(screen.getByTestId(`timeline-clip-${HOST_CLIP}`)),
      lengths: directionAt(screen.getByTestId('video-clip-lengths')),
    }).toEqual({ ruler: 'ltr', clip: 'ltr', lengths: 'rtl' });
  });

  it('offers no new track, no track deletion and commits nothing when a clip body is dragged', async () => {
    const onChange = open(twoClips().draft);
    expect(screen.queryByTestId('timeline-new-track-zone')).toBeNull();
    expect(screen.queryAllByTestId(/^timeline-delete-track-/)).toHaveLength(0);
    const clip = screen.getByTestId(`timeline-clip-${PICKED_CLIP}`);
    fireEvent.click(clip);
    await drag(clip, 40);
    await drag(clip, -40);
    expect(onChange).not.toHaveBeenCalled();
  });
});

// §13.5 preview row: the pointer's displacement is converted to frames of that clip's own grid with the frames-split §7.16
// shared function, not with `timelineTrimHead` (which only takes displacements landing on whole source frames).
describe('trimming the second clip moves by single frames of its own grid (§13.5)', () => {
  it.each([
    ['24 fps against a 30 fps output', { numerator: 24, denominator: 1 }],
    ['29.97 fps against a 30 fps output', { numerator: 30000, denominator: 1001 }],
  ] as const)('moves the in-point frame by frame at %s', async (_case, fps) => {
    const { draft, picked } = twoClips(fps);
    const onChange = open(draft, fps);
    fireEvent.focus(screen.getByTestId(`timeline-clip-${PICKED_CLIP}`));
    const ins: number[] = [];
    for (let dx = 1; dx <= 160; dx += 1) {
      onChange.mockClear();
      await drag(screen.getByTestId(`timeline-trim-start-${PICKED_CLIP}`), dx);
      if (onChange.mock.calls.length === 0) continue;
      const [host, second] = lastDraft(onChange).params.clips;
      expect(host).toEqual(hostClip);
      expect(second!.out).toBe(picked.out);
      ins.push(second!.in);
    }
    expect(ins.every(Number.isInteger)).toBe(true);
    expect(Math.min(...ins)).toBeLessThanOrEqual(1);
    expect(Math.max(...ins)).toBeGreaterThanOrEqual(3);
    expect(consecutive(ins)).toBe(true);
  }, 60_000);

  it.each([
    ['24 fps against a 30 fps output', { numerator: 24, denominator: 1 }],
    ['29.97 fps against a 30 fps output', { numerator: 30000, denominator: 1001 }],
  ] as const)('moves the out-point frame by frame at %s', async (_case, fps) => {
    const { draft, picked } = twoClips(fps);
    const onChange = open(draft, fps);
    fireEvent.focus(screen.getByTestId(`timeline-clip-${PICKED_CLIP}`));
    const outs: number[] = [];
    for (let dx = 1; dx <= 160; dx += 1) {
      onChange.mockClear();
      await drag(screen.getByTestId(`timeline-trim-end-${PICKED_CLIP}`), -dx);
      if (onChange.mock.calls.length === 0) continue;
      const second = lastDraft(onChange).params.clips[1]!;
      expect(second.in).toBe(picked.in);
      outs.push(second.out);
    }
    expect(outs.every(Number.isInteger)).toBe(true);
    expect(Math.max(...outs)).toBeGreaterThanOrEqual(picked.out - 1);
    expect(Math.min(...outs)).toBeLessThanOrEqual(picked.out - 3);
    expect(consecutive(outs)).toBe(true);
  }, 60_000);
});

describe('one Swap order control reverses the two clips (§13.5 type and length row; demo swap())', () => {
  it('commits the picked clip first, each keeping its in/out, with the transition and its seconds still between them', async () => {
    const user = userEvent.setup();
    const { draft, picked } = twoClips({ numerator: 24, denominator: 1 });
    const onChange = open(draft, { numerator: 24, denominator: 1 });
    expect(screen.getAllByRole('button', { name: ui('swapClips') })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: ui('swapClips') }));
    expect(lastDraft(onChange).params.clips).toEqual([
      { ...picked, transition: hostClip.transition },
      { ...hostClip, transition: { kind: 'cut', duration: 0 } },
    ]);
  });
});

describe('there is exactly one transition between the two clips (§13.5 type and length row)', () => {
  it('stores a typed length in seconds on the first clip\'s transition', () => {
    const onChange = open(twoClips().draft);
    expect(screen.getAllByTestId('video-clip-overlap')).toHaveLength(1);
    fireEvent.change(screen.getByTestId('video-clip-overlap'), { target: { value: '0.8' } });
    const clips = lastDraft(onChange).params.clips;
    expect(clips.map((clip) => clip.clipId)).toEqual([HOST_CLIP, PICKED_CLIP]);
    expect(clips[0]!.transition).toEqual({ kind: 'fade', duration: 0.8 });
    expect(clips[1]!.transition).toEqual({ kind: 'cut', duration: 0 });
  });

  it.each([
    ['transitionWipeLeft', 'wipeLeft'],
    ['transitionWipeRight', 'wipeRight'],
  ] as const)('changes the type to %s and keeps the length', async (key, kind) => {
    const user = userEvent.setup();
    const onChange = open(twoClips().draft);
    const types = transitionTypes();
    expect(types).toHaveLength(1);
    expect(types[0]).toHaveTextContent(ui('transitionFade'));
    await user.click(types[0]!);
    await user.click(await screen.findByRole('option', { name: ui(key) }));
    expect(lastDraft(onChange).params.clips[0]!.transition).toEqual({ kind, duration: 0.5 });
  });

  it('gives Cut no length', async () => {
    const user = userEvent.setup();
    const onChange = open(twoClips().draft);
    await user.click(transitionTypes()[0]!);
    await user.click(await screen.findByRole('option', { name: ui('transitionCut') }));
    expect(lastDraft(onChange).params.clips[0]!.transition).toEqual({ kind: 'cut', duration: 0 });
  });

  it('shows the same single type with the second clip selected', async () => {
    open(twoClips().draft);
    fireEvent.focus(screen.getByTestId(`timeline-clip-${PICKED_CLIP}`));
    const types = transitionTypes();
    expect(types).toHaveLength(1);
    expect(types[0]).toHaveTextContent(ui('transitionFade'));
    expect(screen.getAllByTestId('video-clip-overlap')).toHaveLength(1);
  });
});

describe('a transition length out of its bounds is said under its field', () => {
  // 30 fps and clips of four seconds: one frame (0.0334 s, said as 0.04) up to half the shorter clip.
  it.each(['9', '0', '0.01', 'abc'])('%s is refused with the bounds under the field, the export hint staying', (text) => {
    const onChange = open(twoClips().draft);
    const field = screen.getByTestId('video-clip-overlap');
    fireEvent.change(field, { target: { value: text } });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    const message = screen.getByTestId('video-clip-overlap-message');
    expect(message).toHaveTextContent(t('canvas.miniTool.videoUI.transitionDurationInvalid', { min: '0.04', max: '2.00' }));
    expect(message).toHaveTextContent('0.04');
    expect(message).toHaveClass('text-status-error-foreground');
    expect(screen.getByText(ui('timelineExportHint'))).toBeInTheDocument();
    expect(screen.queryByText(ui('invalidNumber'))).toBeNull();
    expect(screen.getByRole('button', { name: ui('export') })).toHaveAttribute('aria-disabled', 'true');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('the hint names no length the field refuses: 88 frames at 30 fps take at most 1.46 s', () => {
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [hostClip, { ...picked, out: 88 }] } });
    expect(screen.getByTestId('video-clip-overlap-message')).toHaveTextContent(t('canvas.miniTool.videoUI.overlapLimit', { limit: '1.46 s' }));
  });

  // Round 7 finding 4: one frame at 30 fps is 0.0333 s, which no field value of whole hundredths can name.
  it('offers no length when no whole hundredth fits, the shorter clip being two frames at 30 fps', () => {
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [hostClip, { ...picked, out: 2 }] } });
    expect(screen.queryByTestId('video-clip-overlap')).toBeNull();
  });

  it('a valid length keeps the limit as a quiet hint', () => {
    open(twoClips().draft);
    const message = screen.getByTestId('video-clip-overlap-message');
    expect(message).toHaveTextContent(t('canvas.miniTool.videoUI.overlapLimit', { limit: '2.00 s' }));
    expect(message).not.toHaveClass('text-status-error-foreground');
  });
});

describe('a refused export', () => {
  it.each([
    ['says nothing more when the plan prompt has told it', 'tier_limit_reached', []],
    ['says any other reason in one toast', undefined, [['Storage is full.']]],
  ])('keeps the Dialog open and %s', async (_says, reason, toasts) => {
    vi.mocked(toast.error).mockClear();
    const error = new ApiException({ status: 507, message: 'Storage is full.', fromServer: true, ...(reason !== undefined && { reason }) });
    const onRun = vi.fn(async () => ({ kind: 'failed', error }));
    const onOpenChange = vi.fn();
    open(twoClips().draft, undefined, { onRun, onOpenChange });

    await userEvent.setup().click(screen.getByRole('button', { name: ui('export') }));

    expect(onRun).toHaveBeenCalledOnce();
    expect(vi.mocked(toast.error).mock.calls).toEqual(toasts);
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('Export says what it costs', () => {
  it('shows the panel\'s quote beside Export', () => {
    open(twoClips().draft, undefined, { creditText: '10' });
    const credit = screen.getByTestId('video-timeline-credit');
    expect(credit).toHaveTextContent('10');
    expect(credit.closest('footer')).toBe(screen.getByRole('button', { name: ui('export') }).closest('footer'));
  });
});

describe('a trimmed end has room to be dragged back into', () => {
  // Before the lane is laid out a frame is four pixels, beside the header: the tracks are as wide as their last frame.
  const tracksWidth = (): number => Number.parseFloat((screen.getByTestId('timeline-lane-transition-clip-1').closest('[style*="width"]:has([data-testid^="timeline-track-"])') as HTMLElement).style.width);

  it('lays the second clip out to its source\'s end, at its own rate too', () => {
    // The first clip runs 120 frames and the fade 15, so the second starts at 105; its whole source is 150 frames. The 30
    // frames trimmed off the first clip's head stand before it.
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [hostClip, { ...picked, in: 30, out: 60 }] } });
    expect(tracksWidth()).toBe((30 + 105 + 120 + 1) * 4 + TIMELINE_TRACK_HEADER_PX);
  });

  it('lays an untrimmed second clip out to its end alone', () => {
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [{ ...hostClip, in: 0 }, { ...picked, in: 0, out: 150 }] } });
    expect(tracksWidth()).toBe((135 + 150 + 1) * 4 + TIMELINE_TRACK_HEADER_PX);
  });

  it('counts a second clip at another rate in output frames', () => {
    const film: FrameRate = { numerator: 24, denominator: 1 };
    const { draft, picked } = twoClips(film);
    open({ ...draft, params: { clips: [hostClip, { ...picked, in: 0, out: 24 }] } }, film);
    // Five seconds of 24 fps are 120 of its own frames and 150 output frames.
    expect(tracksWidth()).toBe((30 + 105 + 150 + 1) * 4 + TIMELINE_TRACK_HEADER_PX);
  });

  it('says no frame before the timeline while the first start is dragged back', () => {
    open(twoClips().draft);
    fireEvent.focus(screen.getByTestId(`timeline-clip-${HOST_CLIP}`));
    pointer(screen.getByTestId(`timeline-trim-start-${HOST_CLIP}`), 'pointerDown', 0);
    pointer(document, 'pointerMove', -10);
    pointer(document, 'pointerMove', -40);
    // Forty pixels are ten frames, taken back from the thirty trimmed off.
    expect(screen.getByTestId('timeline-ghost-label')).toHaveTextContent(t('timeline.clipFrames', { start: 0, duration: 130 }));
  });

  // Round 7 finding 1: the room on each side is at most the kept timeline, so the clips keep a third of the lane.
  it('gives each side at most the kept timeline\'s length of room', () => {
    // 60 + 30 frames with a 15-frame fade keep 75 frames; 90 frames were trimmed off the head and 120 off the tail.
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [{ ...hostClip, in: 90 }, { ...picked, in: 0, out: 30 }] } });
    expect(tracksWidth()).toBe((75 + 75 + 75 + 1) * 4 + TIMELINE_TRACK_HEADER_PX);
  });

  it('keeps short pieces of two long videos a third of the tracks wide', () => {
    // Two ten-minute videos at 30 fps, the last three seconds of one and the first three of the other.
    const long: VideoPlanGrid = { fps: { numerator: 30, denominator: 1 }, frameCount: 18000 };
    const { draft, picked } = twoClips();
    const kept = 90 + 90 - 15;
    render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><VideoTimelineDialog open onOpenChange={vi.fn()}
      draft={{ ...draft, params: { clips: [{ ...hostClip, in: 17910, out: 18000 }, { ...picked, in: 0, out: 90 }] } }} onChange={vi.fn()}
      inputNames={new Map([[CURRENT_INPUT, 'Current'], [PICKED_INPUT, 'Picked']])} inputGrids={new Map([[CURRENT_INPUT, long], [PICKED_INPUT, long]])}
      disabled={false} onRun={vi.fn()} /></TooltipProvider></QueryClientProvider>);
    expect(tracksWidth()).toBe((kept * 3 + 1) * 4 + TIMELINE_TRACK_HEADER_PX);
  });

  it('takes back at most the kept length of a long trimmed head in one drag', async () => {
    // 90 frames trimmed off the head and 75 kept: one drag takes 75 back, the next the last 15.
    const { draft, picked } = twoClips();
    const onChange = open({ ...draft, params: { clips: [{ ...hostClip, in: 90 }, { ...picked, in: 0, out: 30 }] } });
    fireEvent.focus(screen.getByTestId(`timeline-clip-${HOST_CLIP}`));
    await drag(screen.getByTestId(`timeline-trim-start-${HOST_CLIP}`), -400);
    expect(lastDraft(onChange).params.clips[0]!.in).toBe(15);
  });
});

describe('the ruler\'s seconds (inner#2466)', () => {
  /**
   * The ruler's labels.
   * @returns Their texts.
   */
  function rulerLabels(): (string | null)[] {
    return [...screen.getByTestId('timeline-ruler').querySelectorAll('span')].map((label) => label.textContent);
  }

  it.each([['en', '5 s'], ['zh-CN', '5 秒'], ['ru', '5\u00a0с']])('carry the unit %s uses', (locale, label) => {
    setLocale(locale);
    open(twoClips().draft);
    expect(rulerLabels()[5]).toBe(label);
  });

  it('leave out one with less than 40 px before the tracks end', () => {
    // 112 + 150 frames with a 15-frame fade keep 247, and the tracks are 248 long at 4 px a frame: second 8 starts at
    // frame 240, 32 px before their end.
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [{ ...hostClip, in: 0, out: 112 }, { ...picked, in: 0, out: 150 }] } });
    expect(rulerLabels().at(-1)).toMatch(/^7/);
  });
});

describe('undo and redo work while the Dialog is open', () => {
  beforeEach(() => { useCanvasStore.setState({ pendingHistoryCommand: null }); });

  it.each([
    ['undo on macOS', { key: 'z', metaKey: true }, 'undo'],
    ['redo on macOS', { key: 'z', metaKey: true, shiftKey: true }, 'redo'],
    ['undo on Windows', { key: 'z', ctrlKey: true }, 'undo'],
    ['redo on Windows', { key: 'y', ctrlKey: true }, 'redo'],
  ] as const)('%s asks the canvas for it', (_name, init, command) => {
    open(twoClips().draft);
    fireEvent.keyDown(screen.getByRole('button', { name: ui('swapClips') }), init);
    expect(useCanvasStore.getState().pendingHistoryCommand).toBe(command);
  });

  it('leaves the keys to a field being typed in', () => {
    open(twoClips().draft);
    fireEvent.keyDown(screen.getByTestId('video-clip-overlap'), { key: 'z', metaKey: true });
    expect(useCanvasStore.getState().pendingHistoryCommand).toBeNull();
  });

  it('leaves other keys alone', () => {
    open(twoClips().draft);
    fireEvent.keyDown(screen.getByRole('button', { name: ui('swapClips') }), { key: 'z' });
    expect(useCanvasStore.getState().pendingHistoryCommand).toBeNull();
  });
});

// Visual review round 2 (inner#2047 demo 2026-12-12), items 1, 3, 4, 6 and 7 as approved.
describe('the trim lane reads at a glance (visual review round 2)', () => {
  const tracksBox = (): HTMLElement => screen.getByTestId('timeline-lane-transition-clip-1').closest('[style*="width"]:has([data-testid^="timeline-track-"])') as HTMLElement;

  it('item 1: a trim handle catches the pointer 24 px wide, its bar still 6 px', () => {
    open(twoClips().draft);
    fireEvent.focus(screen.getByTestId(`timeline-clip-${HOST_CLIP}`));
    const handle = screen.getByTestId(`timeline-trim-start-${HOST_CLIP}`);
    expect(handle).toHaveClass('w-1.5');
    expect(handle).toHaveClass('before:-inset-x-[9px]');
  });

  it('item 3: the drag readout of the first lane sits inside the lane, clear of the ruler', () => {
    open(twoClips().draft);
    fireEvent.focus(screen.getByTestId(`timeline-clip-${HOST_CLIP}`));
    pointer(screen.getByTestId(`timeline-trim-start-${HOST_CLIP}`), 'pointerDown', 0);
    pointer(document, 'pointerMove', -10);
    pointer(document, 'pointerMove', -40);
    const label = screen.getByTestId('timeline-ghost-label');
    // The readout's row is what the lane places; above the lane it falls under the sticky ruler.
    expect(label.parentElement).not.toHaveClass('-top-5');
    expect(screen.getByTestId('timeline-lane-transition-clip-1').contains(label)).toBe(true);
  });

  it('item 4: a clip too narrow for its name shows its icon alone; a wide one keeps its name', () => {
    // Eight frames at four pixels a frame before layout: 32 px, joined by a Cut.
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [{ ...hostClip, transition: { kind: 'cut', duration: 0 } }, { ...picked, out: 8 }] } });
    const short = screen.getByTestId(`timeline-clip-${PICKED_CLIP}`);
    expect(short).not.toHaveTextContent('Picked');
    expect(short.querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId(`timeline-clip-${HOST_CLIP}`)).toHaveTextContent('Current');
  });

  it('item 6: the room before frame 0 and after the composition end is marked as unused footage', () => {
    // The first clip keeps 120 frames from 30 with a 15-frame fade into the second's 30 frames from 30: 135 kept frames,
    // 30 trimmed off the head before them and 90 of the second source after them.
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [hostClip, { ...picked, in: 30, out: 60 }] } });
    expect(tracksBox()).toBeTruthy();
    const before = screen.getAllByTestId('timeline-room-before');
    const after = screen.getAllByTestId('timeline-room-after');
    expect(before.length).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(0);
    for (const band of before) expect(band.style).toMatchObject({ left: '0px', width: '120px' });
    for (const band of after) expect(band.style.left).toBe(`${(30 + 135) * 4}px`);
    // Ruler seconds past the composition end (4.5 s) read as outside it; those inside do not.
    const ruler = screen.getByTestId('timeline-ruler');
    expect(within(ruler).getByText('6 s')).toHaveAttribute('data-outside', 'true');
    expect(within(ruler).getByText('2 s')).not.toHaveAttribute('data-outside', 'true');
  });

  it('item 6: a lane with no trimmed room draws no bands', () => {
    const { draft, picked } = twoClips();
    open({ ...draft, params: { clips: [{ ...hostClip, in: 0 }, { ...picked, in: 0, out: 150 }] } });
    expect(screen.queryAllByTestId('timeline-room-before')).toHaveLength(0);
    expect(screen.queryAllByTestId('timeline-room-after')).toHaveLength(0);
  });

  it('item 7: the tracks and the selected clip are numbered as the panel numbers them, "N · name"', () => {
    open(twoClips().draft);
    expect(screen.getAllByText('1 · Current').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2 · Picked').length).toBeGreaterThan(0);
    expect(screen.queryByText('1. Current')).toBeNull();
  });
});
