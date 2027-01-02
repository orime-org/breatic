// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The selected clip's start, in-point and duration fields (inner#1708 P4). */

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { INTERFACE_LOCALE_CODES, TIMELINE_LAYER_TRANSFORM_LIMITS, setLocale, t, type TimelineClip, type TimelineDocumentV1, type TimelineVideoClip } from '@breatic/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import type { TimelineEditCommand, TimelineEditPlacement } from '@web/data/yjs/timeline-edit';
import { FPS, MAIN, OFF, ON, SHORT_SOURCE, SOURCE, V2, cid, clip, timeline } from '@web/data/yjs/__tests__/timeline-document-fixtures';
import { RESOLUTION, webClip } from '@web/data/yjs/__tests__/timeline-web-fixtures';
import { uploadClip } from '@web/data/yjs/__tests__/timeline-upload-fixtures';
import { TimelineClipProperties } from '@web/spaces/timeline/TimelineClipProperties';
import { interrupt } from '@web/test-utils/interrupt';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { toast } from '@web/lib/toast';
import type { TimelineTrackLabels } from '@web/spaces/timeline/timeline-track-labels';

vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const SELECTED = clip(cid(1), V2, 10, 14, { sourceInFrame: 4 });
const LABELS: TimelineTrackLabels = { visual: [{ id: V2, label: 'Visual 2' }], nameOf: () => 'Visual 2' };

afterEach(() => {
  cleanup();
});

/**
 * Render the fields for a selected sub-track clip.
 * @param selected - The clip, SELECTED by default.
 * @returns The commit callback.
 * @throws {Error} When rendering fails.
 */
function showFields(selected: TimelineVideoClip = SELECTED): ReturnType<typeof vi.fn<(command: TimelineEditCommand) => void>> {
  const onCommit = vi.fn<(command: TimelineEditCommand) => void>();
  renderWithTooltips(<TimelineClipProperties spaceId='space' document={timeline([selected])} clip={selected} name='Clip'
    labels={LABELS} readOnly={false} placement={OFF} atFrame onCommit={onCommit} />);
  return onCommit;
}

/**
 * Type into a field and leave it.
 * @param testId - The field.
 * @param value - The typed text.
 * @throws {Error} When the field is absent.
 */
function typeAndBlur(testId: string, value: string): void {
  const input = screen.getByTestId(testId);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

describe('TimelineClipProperties field input', () => {
  it('keeps a half-typed value unsaved under a dialog that came up by itself, and saves it when the user leaves', () => {
    const onCommit = showFields();
    const start = screen.getByTestId('timeline-clip-start');
    act(() => start.focus());
    fireEvent.change(start, { target: { value: '1' } });
    const over = interrupt();
    expect(onCommit).not.toHaveBeenCalled();
    over();
    act(() => start.focus());
    fireEvent.change(start, { target: { value: '30' } });
    act(() => start.blur());
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it.each(['timeline-clip-start', 'timeline-clip-in', 'timeline-clip-duration'])('commits nothing and shows the error when %s is cleared', (testId) => {
    const onCommit = showFields();
    typeAndBlur(testId, '');
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByTestId('timeline-clip-field-error')).toBeInTheDocument();
  });

  it.each(['timeline-clip-start', 'timeline-clip-in', 'timeline-clip-duration'])('says the range is inside the media, not only a video, for an invalid %s (inner#1709 design §6.7)', (testId) => {
    act(() => { setLocale('zh-CN'); });
    try {
      showFields();
      typeAndBlur(testId, '');
      expect(screen.getByTestId('timeline-clip-field-error')).toHaveTextContent('请输入素材内的帧区间。');
    } finally { act(() => { setLocale('en'); }); }
  });

  it.each(['timeline-clip-start', 'timeline-clip-in', 'timeline-clip-duration'])('keeps only the digits typed in %s, a plain text field with the numeric keypad', (testId) => {
    showFields();
    const field = screen.getByTestId(testId);
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveAttribute('inputmode', 'numeric');
    fireEvent.change(field, { target: { value: '-1e1.5' } });
    expect(field).toHaveValue('115');
  });

  it('names the in-point and duration fields in frames', () => {
    showFields();
    expect(t('timeline.edit.inPoint')).toBe('In point (frames)');
    expect(t('timeline.edit.duration')).toBe('Duration (frames)');
    expect(screen.getByText('In point (frames)').tagName).toBe('LABEL');
    expect(screen.getByText('Duration (frames)').tagName).toBe('LABEL');
  });

  it('commits a typed start frame as a move', () => {
    const onCommit = showFields();
    typeAndBlur('timeline-clip-start', '30');
    expect(onCommit).toHaveBeenCalledWith({ operation: 'move', parameters: { clipId: SELECTED.id, startFrame: 30 }, placement: OFF });
    expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
  });

  it('commits a typed in-point as a set_range', () => {
    const onCommit = showFields();
    typeAndBlur('timeline-clip-in', '2');
    expect(onCommit).toHaveBeenCalledWith({
      operation: 'set_range', parameters: { clipId: SELECTED.id, startFrame: 10, sourceInFrame: 2, durationFrames: 14 }, placement: OFF,
    });
  });
});

describe('TimelineClipProperties for a clip whose source is missing (inner#1708 R1)', () => {
  const SOURCELESS = clip(cid(2), V2, 10, 14, { sourceInFrame: 4, sourceId: '10000000-0000-4000-8000-0000000000ff' });

  it('commits a valid in-point for the planner to judge', () => {
    const onCommit = showFields(SOURCELESS);
    typeAndBlur('timeline-clip-in', '2');
    expect(onCommit).toHaveBeenCalledWith({
      operation: 'set_range', parameters: { clipId: SOURCELESS.id, startFrame: 10, sourceInFrame: 2, durationFrames: 14 }, placement: OFF,
    });
    expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
  });

  it('commits a valid duration for the planner to judge', () => {
    const onCommit = showFields(SOURCELESS);
    typeAndBlur('timeline-clip-duration', '20');
    expect(onCommit).toHaveBeenCalledWith({
      operation: 'set_range', parameters: { clipId: SOURCELESS.id, startFrame: 10, sourceInFrame: 4, durationFrames: 20 }, placement: OFF,
    });
    expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
  });

  it('still shows the field error and commits nothing for an out-of-source range of a clip with its source', () => {
    const onCommit = showFields();
    typeAndBlur('timeline-clip-duration', '2000');
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByTestId('timeline-clip-field-error')).toBeInTheDocument();
  });
});

/** How the panel is shown besides its clip. */
interface PanelOptions { readOnly?: boolean; placement?: TimelineEditPlacement }

/**
 * Render the fields and keep a way to rerender them with another stored clip, as a store update does.
 * @param selected - The first clip.
 * @returns The commit callback and the rerender.
 * @throws {Error} When rendering fails.
 */
function showLive(selected: TimelineVideoClip = SELECTED): { onCommit: ReturnType<typeof vi.fn<(command: TimelineEditCommand) => void>>; show: (next: TimelineVideoClip, options?: PanelOptions) => void } {
  const onCommit = vi.fn<(command: TimelineEditCommand) => void>();
  /**
   * The panel for one stored clip.
   * @param item - The clip.
   * @param options - The role and switches, read-write with every switch off by default.
   * @returns The element, keyed by the clip id as TimelineSpace renders it.
   * @throws {never} Never.
   */
  const panel = (item: TimelineVideoClip, options: PanelOptions = {}): React.JSX.Element => <TimelineClipProperties key={item.id} spaceId='space' document={timeline([item], undefined, [SOURCE, SHORT_SOURCE])} clip={item} name='Clip'
    labels={LABELS} readOnly={options.readOnly ?? false} placement={options.placement ?? OFF} atFrame onCommit={onCommit} />;
  const view = renderWithTooltips(panel(selected));
  return { onCommit, show: (next, options) => view.rerender(panel(next, options)) };
}

/**
 * Whether a field shows the out-of-range note beside it.
 * @param testId - The field.
 * @returns Whether its own container holds the note.
 * @throws {Error} When the field is absent.
 */
function noteBeside(testId: string): boolean {
  const container = screen.getByTestId(testId).parentElement;
  if (container === null) throw new Error(`${testId} has no container`);
  return within(container).queryByTestId('timeline-clip-field-error') !== null;
}

/**
 * The text a field shows.
 * @param testId - The field.
 * @returns Its input value.
 * @throws {Error} When the field is absent.
 */
function shown(testId: string): string {
  return (screen.getByTestId(testId) as HTMLInputElement).value;
}

describe('TimelineClipProperties judges each field with the stored values of the others (inner#1708 G1)', () => {
  it('commits an in-point with the stored duration while the duration holds an out-of-range draft (a)', () => {
    const { onCommit } = showLive();
    typeAndBlur('timeline-clip-duration', '2000');
    expect(onCommit).not.toHaveBeenCalled();
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    typeAndBlur('timeline-clip-in', '2');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({
      operation: 'set_range', parameters: { clipId: SELECTED.id, startFrame: 10, sourceInFrame: 2, durationFrames: 14 }, placement: OFF,
    });
    expect(shown('timeline-clip-duration')).toBe('2000');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    expect(noteBeside('timeline-clip-in')).toBe(false);
  });

  it('commits a duration with the stored in-point while the in-point holds an out-of-range draft (b)', () => {
    const { onCommit } = showLive();
    typeAndBlur('timeline-clip-in', '995');
    expect(onCommit).not.toHaveBeenCalled();
    expect(noteBeside('timeline-clip-in')).toBe(true);
    typeAndBlur('timeline-clip-duration', '10');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({
      operation: 'set_range', parameters: { clipId: SELECTED.id, startFrame: 10, sourceInFrame: 4, durationFrames: 10 }, placement: OFF,
    });
    expect(shown('timeline-clip-in')).toBe('995');
    expect(noteBeside('timeline-clip-in')).toBe(true);
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });

  it('judges an in-point with the stored duration, not a pending duration draft (c)', () => {
    const { onCommit } = showLive();
    fireEvent.change(screen.getByTestId('timeline-clip-duration'), { target: { value: '5' } });
    typeAndBlur('timeline-clip-in', '990');
    expect(onCommit).not.toHaveBeenCalled();
    expect(noteBeside('timeline-clip-in')).toBe(true);
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });

  it('commits a start frame as a move and leaves the duration draft and its note (d)', () => {
    const { onCommit } = showLive();
    typeAndBlur('timeline-clip-duration', '2000');
    typeAndBlur('timeline-clip-start', '30');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ operation: 'move', parameters: { clipId: SELECTED.id, startFrame: 30 }, placement: OFF });
    expect(shown('timeline-clip-duration')).toBe('2000');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    expect(noteBeside('timeline-clip-start')).toBe(false);
  });
});

describe('TimelineClipProperties resets a field only when its own stored value changes (inner#1708 G2)', () => {
  it('keeps the duration draft and note when a peer shifts the start frame', () => {
    const { show } = showLive();
    typeAndBlur('timeline-clip-duration', '2000');
    show({ ...SELECTED, startFrame: 5 });
    expect(shown('timeline-clip-duration')).toBe('2000');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
  });

  it('shows the new stored duration without a note when the duration itself changes', () => {
    const { show } = showLive();
    typeAndBlur('timeline-clip-duration', '2000');
    show({ ...SELECTED, durationFrames: 20 });
    expect(shown('timeline-clip-duration')).toBe('20');
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });

  it('keeps a pending in-point draft and note when a valid duration is committed and stored', () => {
    const { onCommit, show } = showLive();
    typeAndBlur('timeline-clip-in', '995');
    typeAndBlur('timeline-clip-duration', '20');
    expect(onCommit).toHaveBeenCalledWith({
      operation: 'set_range', parameters: { clipId: SELECTED.id, startFrame: 10, sourceInFrame: 4, durationFrames: 20 }, placement: OFF,
    });
    show({ ...SELECTED, durationFrames: 20 });
    expect(shown('timeline-clip-duration')).toBe('20');
    expect(shown('timeline-clip-in')).toBe('995');
    expect(noteBeside('timeline-clip-in')).toBe(true);
  });

  it('resets every field when another clip is selected', () => {
    const { show } = showLive();
    typeAndBlur('timeline-clip-duration', '2000');
    fireEvent.change(screen.getByTestId('timeline-clip-in'), { target: { value: '7' } });
    const other = clip(cid(3), V2, 40, 30, { sourceInFrame: 6 });
    show(other);
    expect(shown('timeline-clip-start')).toBe('40');
    expect(shown('timeline-clip-in')).toBe('6');
    expect(shown('timeline-clip-duration')).toBe('30');
    expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
  });
});

/**
 * Type into a field and press Enter.
 * @param testId - The field.
 * @param value - The typed text.
 * @throws {Error} When the field is absent.
 */
function typeAndEnter(testId: string, value: string): void {
  const input = screen.getByTestId(testId);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

/**
 * The text a field shows, whether it is an input or plain text.
 * @param testId - The field.
 * @returns Its value or text.
 * @throws {Error} When the field is absent.
 */
function fieldText(testId: string): string {
  const element = screen.getByTestId(testId);
  return element instanceof HTMLInputElement ? element.value : element.textContent ?? '';
}

describe('TimelineClipProperties shows the stored value of a field that cannot be edited (inner#1708 R1)', () => {
  it('drops an out-of-range start draft while magnet locks the start, and starts again from the stored start (a)', () => {
    const onMain = clip(cid(5), MAIN, 30, 14, { sourceInFrame: 4 });
    const { show } = showLive(onMain);
    typeAndBlur('timeline-clip-start', '99999999999999999999');
    expect(noteBeside('timeline-clip-start')).toBe(true);
    show(onMain, { placement: ON });
    expect(screen.getByTestId('timeline-clip-start')).not.toBeInstanceOf(HTMLInputElement);
    expect(fieldText('timeline-clip-start')).toBe('30');
    expect(noteBeside('timeline-clip-start')).toBe(false);
    show(onMain, { placement: OFF });
    expect(screen.getByTestId('timeline-clip-start')).toBeInstanceOf(HTMLInputElement);
    expect(fieldText('timeline-clip-start')).toBe('30');
    expect(noteBeside('timeline-clip-start')).toBe(false);
  });

  it('drops an out-of-range duration draft while read-only, and starts again from the stored duration (b)', () => {
    const { show } = showLive();
    typeAndBlur('timeline-clip-duration', '0');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    show(SELECTED, { readOnly: true });
    expect(fieldText('timeline-clip-duration')).toBe('14');
    expect(noteBeside('timeline-clip-duration')).toBe(false);
    show(SELECTED, { readOnly: false });
    expect(screen.getByTestId('timeline-clip-duration')).toBeInstanceOf(HTMLInputElement);
    expect(fieldText('timeline-clip-duration')).toBe('14');
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });
});

describe('TimelineClipProperties shows the stored value after a committed entry (inner#1708 Q1)', () => {
  it.each([
    ['timeline-clip-start', '30', { operation: 'move', parameters: { clipId: SELECTED.id, startFrame: 30 }, placement: OFF }, '10'],
    ['timeline-clip-in', '2', { operation: 'set_range', parameters: { clipId: SELECTED.id, startFrame: 10, sourceInFrame: 2, durationFrames: 14 }, placement: OFF }, '4'],
    ['timeline-clip-duration', '20', { operation: 'set_range', parameters: { clipId: SELECTED.id, startFrame: 10, sourceInFrame: 4, durationFrames: 20 }, placement: OFF }, '14'],
  ] as const)('returns %s to its stored value when the planner refuses the commit (a)', (testId, typed, command, stored) => {
    const { onCommit } = showLive();
    typeAndEnter(testId, typed);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(command);
    expect(fieldText(testId)).toBe(stored);
    expect(noteBeside(testId)).toBe(false);
  });

  it('commits nothing for the stored in-point in another spelling and shows the stored value (b)', () => {
    const { onCommit } = showLive();
    typeAndEnter('timeline-clip-in', '04');
    expect(onCommit).not.toHaveBeenCalled();
    expect(fieldText('timeline-clip-in')).toBe('4');
  });

  it('commits once for Enter followed by blur on the same entry (c)', () => {
    const { onCommit } = showLive();
    typeAndEnter('timeline-clip-start', '30');
    fireEvent.blur(screen.getByTestId('timeline-clip-start'));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('returns a refused in-point to its stored value while the duration keeps its draft and note (d)', () => {
    const { onCommit } = showLive();
    typeAndBlur('timeline-clip-duration', '2000');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    typeAndEnter('timeline-clip-in', '2');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(fieldText('timeline-clip-in')).toBe('4');
    expect(noteBeside('timeline-clip-in')).toBe(false);
    expect(fieldText('timeline-clip-duration')).toBe('2000');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
  });
});

describe('TimelineClipProperties clears a field note once an in-range entry is committed (inner#1708 E1)', () => {
  const A = clip(cid(7), V2, 10, 20, { sourceInFrame: 20, sourceId: SHORT_SOURCE.id });

  /**
   * Leave duration 40 out of range beside in 20, then commit in 0 and store it, so 40 now fits.
   * @returns The commit callback and the rerender.
   * @throws {Error} When a step does not behave as set up.
   */
  function durationFitsAfterInPoint(): ReturnType<typeof showLive> {
    const live = showLive(A);
    typeAndBlur('timeline-clip-duration', '40');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    typeAndBlur('timeline-clip-in', '0');
    expect(live.onCommit).toHaveBeenLastCalledWith({
      operation: 'set_range', parameters: { clipId: A.id, startFrame: 10, sourceInFrame: 0, durationFrames: 20 }, placement: OFF,
    });
    live.show({ ...A, sourceInFrame: 0 });
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    return live;
  }

  it('shows the stored duration without a note after the planner refuses the now-fitting entry', () => {
    const { onCommit } = durationFitsAfterInPoint();
    fireEvent.keyDown(screen.getByTestId('timeline-clip-duration'), { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith({
      operation: 'set_range', parameters: { clipId: A.id, startFrame: 10, sourceInFrame: 0, durationFrames: 40 }, placement: OFF,
    });
    expect(fieldText('timeline-clip-duration')).toBe('20');
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });

  it('shows the stored duration without a note when the entry equals it', () => {
    const { onCommit } = durationFitsAfterInPoint();
    typeAndEnter('timeline-clip-duration', '20');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(fieldText('timeline-clip-duration')).toBe('20');
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });
});

describe('TimelineClipProperties marks an out-of-range field invalid (inner#1708 visual V8)', () => {
  it('sets aria-invalid with the note and clears it after an in-range commit', () => {
    showLive();
    typeAndBlur('timeline-clip-duration', '99999999');
    expect(screen.getByTestId('timeline-clip-duration')).toHaveAttribute('aria-invalid', 'true');
    expect(noteBeside('timeline-clip-duration')).toBe(true);
    typeAndBlur('timeline-clip-duration', '20');
    expect(screen.getByTestId('timeline-clip-duration')).not.toHaveAttribute('aria-invalid', 'true');
    expect(noteBeside('timeline-clip-duration')).toBe(false);
  });
});

describe('TimelineClipProperties names the source length and rate (inner#1708 visual V18)', () => {
  it('shows the source frames at a whole frame rate, named by the clip kind (inner#1709 design §6.7)', () => {
    act(() => { setLocale('zh-CN'); });
    try {
      showLive();
      expect(screen.getByTestId('timeline-clip-source')).toHaveTextContent('视频共 1000 帧 · 24 fps');
    } finally { act(() => { setLocale('en'); }); }
  });

  it('shows a fractional frame rate rounded to two decimals', () => {
    const ntsc = { num: 30000, den: 1001 };
    const base = timeline([SELECTED]);
    const document: TimelineDocumentV1 = {
      ...base, settings: { ...base.settings, fps: ntsc },
      sources: { [SOURCE.id]: { ...SOURCE, timebase: ntsc } },
    };
    renderWithTooltips(<TimelineClipProperties spaceId='space' document={document} clip={SELECTED} name='Clip'
      labels={LABELS} readOnly={false} placement={OFF} atFrame onCommit={vi.fn()} />);
    expect(screen.getByTestId('timeline-clip-source')).toHaveTextContent(t('timeline.sourceExtent', { kind: 'video', frames: SOURCE.extentFrames, fps: 29.97 }));
  });

  // inner#2466: a rate handed over as text read NaN wherever the decimal mark is a comma.
  it.each(INTERFACE_LOCALE_CODES)('writes a fractional rate as %s writes numbers', (locale) => {
    act(() => { setLocale(locale); });
    const ntsc = { num: 30000, den: 1001 };
    const base = timeline([SELECTED]);
    const document: TimelineDocumentV1 = { ...base, settings: { ...base.settings, fps: ntsc }, sources: { [SOURCE.id]: { ...SOURCE, timebase: ntsc } } };
    renderWithTooltips(<TimelineClipProperties spaceId='space' document={document} clip={SELECTED} name='Clip'
      labels={LABELS} readOnly={false} placement={OFF} atFrame onCommit={vi.fn()} />);

    const shown = screen.getByTestId('timeline-clip-source').textContent!;
    expect(shown).toMatch(['de', 'es', 'pt-BR', 'fr', 'ru', 'uk', 'tr'].includes(locale) ? /(?<!\d)29,97(?!\d)/ : /(?<!\d)29\.97(?!\d)/);
    expect(shown).not.toContain('NaN');
  });

  it.each(['de', 'en'])('writes a whole rate without decimals in %s', (locale) => {
    act(() => { setLocale(locale); });
    showLive();
    expect(screen.getByTestId('timeline-clip-source').textContent).toMatch(/· 24 fps$/);
  });

  it('shows no source line when the source is missing', () => {
    showLive(clip(cid(8), V2, 10, 14, { sourceId: '10000000-0000-4000-8000-0000000000fe' }));
    expect(screen.queryByTestId('timeline-clip-source')).toBe(null);
    expect(screen.getByTestId('timeline-clip-duration')).toBeInTheDocument();
  });
});

/**
 * The position and size group (breatic#1410 design §5, §3.1; breatic#1502 design §4). Fields `timeline-clip-x`, `-y`
 * (canvas pixels of the document's frame, whole numbers shown, stored as fractions of the frame's width and height), `-scale-x`, `-scale-y` (percent, one decimal, 1% to 10000%), `-rotation` (degrees, one decimal) and the
 * ratio lock `timeline-clip-lock-ratio` (a labelled Switch with `aria-checked`, on by default, last in the group). Fields commit like the frame
 * fields and SceneField: Enter or blur, only when the text differs from what is shown; an invalid entry is marked
 * (`aria-invalid` and the note beside it) and writes nothing; Escape restores the shown value. A commit is
 * `{ operation: 'set_transform', parameters: { clipId, transform }, placement }` with the other parts as stored and
 * the edited part rounded (frameX, frameY to 0.00001, scale to 0.0001, rotation to 0.01 and normalised to -180..180).
 */
describe('TimelineClipProperties position and size (breatic#1410)', () => {
  type Transform = TimelineVideoClip['transform'];
  // On the 1920 x 1080 frame, shown as 100 (100.3968), -51 (-50.598), 33.3, 25.7 and 12.3, with no rounding ambiguity.
  const STORED: Transform = { frameX: 0.05229, frameY: -0.04685, scaleX: 0.3333, scaleY: 0.2567, rotation: 12.34 };
  const PLACED = clip(cid(21), V2, 10, 14, { transform: STORED });
  const FIELDS = ['timeline-clip-x', 'timeline-clip-y', 'timeline-clip-scale-x', 'timeline-clip-scale-y', 'timeline-clip-rotation'] as const;

  /**
   * Render the panel for one clip.
   * @param selected - The clip.
   * @param readOnly - Whether the user is a Viewer.
   * @param atFrame - Whether the clip covers the playhead.
   * @returns The commit callback.
   * @throws {Error} When rendering fails.
   */
  function showPlaced(selected: TimelineClip = PLACED, readOnly = false, atFrame = true): ReturnType<typeof vi.fn<(command: TimelineEditCommand) => void>> {
    const onCommit = vi.fn<(command: TimelineEditCommand) => void>();
    renderWithTooltips(<TimelineClipProperties spaceId='space' document={timeline([selected])} web={RESOLUTION} clip={selected} name='Clip'
      labels={LABELS} readOnly={readOnly} placement={OFF} atFrame={atFrame} onCommit={onCommit} />);
    return onCommit;
  }

  /**
   * The command a commit of this transform sends.
   * @param transform - The whole transform.
   * @param clipId - The clip.
   * @returns The command.
   * @throws {never} Never.
   */
  const setTransform = (transform: Transform, clipId = PLACED.id): unknown => ({ operation: 'set_transform', parameters: { clipId, transform }, placement: OFF });

  it('shows position in whole canvas pixels, scale in percent and rotation in degrees with one decimal', () => {
    showPlaced();
    expect(fieldText('timeline-clip-x')).toBe('100');
    expect(fieldText('timeline-clip-y')).toBe('-51');
    expect(fieldText('timeline-clip-scale-x')).toBe('33.3');
    expect(fieldText('timeline-clip-scale-y')).toBe('25.7');
    expect(fieldText('timeline-clip-rotation')).toBe('12.3');
    expect(screen.getByTestId('timeline-clip-lock-ratio')).toHaveAttribute('aria-checked', 'true');
  });

  it('commits a changed X on Enter as one set_transform storing the fraction of the frame width, the other parts as stored', () => {
    const onCommit = showPlaced();
    typeAndEnter('timeline-clip-x', '300');
    expect(onCommit).toHaveBeenCalledTimes(1);
    // 300 / 1920
    expect(onCommit).toHaveBeenCalledWith(setTransform({ ...STORED, frameX: 0.15625 }));
  });

  it('commits a changed Y on blur as the fraction of the frame height, rounded to 0.00001', () => {
    const onCommit = showPlaced();
    typeAndBlur('timeline-clip-y', '-20.456');
    expect(onCommit).toHaveBeenCalledTimes(1);
    // -20.456 / 1080 = -0.0189407...
    expect(onCommit).toHaveBeenCalledWith(setTransform({ ...STORED, frameY: -0.01894 }));
  });

  it('shows and takes position in canvas pixels of the document\'s own frame (9:16)', () => {
    const portrait = clip(cid(27), V2, 10, 14, { transform: { ...STORED, frameX: 0.25, frameY: -0.25 } });
    const onCommit = vi.fn<(command: TimelineEditCommand) => void>();
    renderWithTooltips(<TimelineClipProperties spaceId='space' document={{ ...timeline([portrait]), settings: { width: 1080, height: 1920, fps: FPS } }} clip={portrait} name='Clip'
      labels={LABELS} readOnly={false} placement={OFF} atFrame onCommit={onCommit} />);
    expect(fieldText('timeline-clip-x')).toBe('270');
    expect(fieldText('timeline-clip-y')).toBe('-480');
    typeAndEnter('timeline-clip-x', '540');
    expect(onCommit).toHaveBeenLastCalledWith(setTransform({ ...STORED, frameX: 0.5, frameY: -0.25 }, portrait.id));
    typeAndEnter('timeline-clip-y', '960');
    expect(onCommit).toHaveBeenLastCalledWith(setTransform({ ...STORED, frameX: 0.25, frameY: 0.5 }, portrait.id));
  });

  it('reads back every whole-pixel entry unchanged on the 2520-wide 21:9 frame (fast-check)', () => {
    const WIDE = { width: 2520, height: 1080, fps: FPS };
    fc.assert(fc.property(fc.integer({ min: -25_200, max: 25_200 }), fc.integer({ min: -10_800, max: 10_800 }), (x, y) => {
      const onCommit = vi.fn<(command: TimelineEditCommand) => void>();
      const start = clip(cid(28), V2, 10, 14, { transform: { ...STORED, frameX: 0, frameY: 0 } });
      const panel = (item: TimelineVideoClip): React.JSX.Element => <TimelineClipProperties key={item.id} spaceId='space' document={{ ...timeline([item]), settings: WIDE }} clip={item}
        name='Clip' labels={LABELS} readOnly={false} placement={OFF} atFrame onCommit={onCommit} />;
      const view = renderWithTooltips(panel(start));
      try {
        typeAndEnter('timeline-clip-x', String(x));
        const afterX = (onCommit.mock.lastCall?.[0] as { parameters?: { transform?: Transform } } | undefined)?.parameters?.transform;
        if (x !== 0) expect(afterX).toBeDefined();
        const stored = afterX === undefined ? start : { ...start, transform: afterX };
        view.rerender(panel(stored));
        typeAndEnter('timeline-clip-y', String(y));
        const afterY = (onCommit.mock.lastCall?.[0] as { parameters?: { transform?: Transform } } | undefined)?.parameters?.transform;
        const final = afterY === undefined ? stored : { ...stored, transform: afterY };
        view.rerender(panel(final));
        expect(fieldText('timeline-clip-x')).toBe(String(x));
        expect(fieldText('timeline-clip-y')).toBe(String(y));
      } finally { view.unmount(); }
    }), { numRuns: 40 });
  });

  it.each(FIELDS)('sends nothing when %s is focused and left without a change', (testId) => {
    const onCommit = showPlaced();
    const input = screen.getByTestId(testId);
    input.focus();
    fireEvent.focus(input);
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });

  it.each([
    ['timeline-clip-x', 'abc'],
    ['timeline-clip-y', ''],
    ['timeline-clip-scale-x', '0.9'],
    ['timeline-clip-scale-y', '10001'],
    ['timeline-clip-rotation', '1e'],
  ] as const)('marks %s invalid for "%s", writes nothing, and Escape restores the shown value', (testId, typed) => {
    const onCommit = showPlaced();
    const shownBefore = fieldText(testId);
    typeAndEnter(testId, typed);
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByTestId(testId)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByTestId('timeline-clip-field-error')).toHaveLength(1);
    fireEvent.keyDown(screen.getByTestId(testId), { key: 'Escape' });
    expect(fieldText(testId)).toBe(shownBefore);
    expect(screen.getByTestId(testId)).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
    fireEvent.blur(screen.getByTestId(testId));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('drops an uncommitted valid entry on Escape and sends nothing when the field is left', () => {
    const onCommit = showPlaced();
    const input = screen.getByTestId('timeline-clip-x');
    fireEvent.change(input, { target: { value: '300' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(fieldText('timeline-clip-x')).toBe('100');
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('accepts the scale bounds 1% and 10000% as 0.01 and 100', () => {
    const onCommit = showPlaced();
    fireEvent.click(screen.getByTestId('timeline-clip-lock-ratio'));
    typeAndEnter('timeline-clip-scale-x', '1');
    expect(onCommit).toHaveBeenLastCalledWith(setTransform({ ...STORED, scaleX: 0.01 }));
    typeAndEnter('timeline-clip-scale-y', '10000');
    expect(onCommit).toHaveBeenLastCalledWith(setTransform({ ...STORED, scaleY: 100 }));
  });

  it('rounds a typed scale to 0.0001 with the ratio unlocked, leaving the other axis as stored', () => {
    const onCommit = showPlaced();
    const lock = screen.getByTestId('timeline-clip-lock-ratio');
    fireEvent.click(lock);
    expect(lock).toHaveAttribute('aria-checked', 'false');
    typeAndEnter('timeline-clip-scale-x', '12.3456');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(setTransform({ ...STORED, scaleX: 0.1235 }));
  });

  it('normalises a typed rotation to -180..180 and rounds it to 0.01 degree', () => {
    const onCommit = showPlaced();
    typeAndEnter('timeline-clip-rotation', '190');
    expect(onCommit).toHaveBeenLastCalledWith(setTransform({ ...STORED, rotation: -170 }));
    typeAndEnter('timeline-clip-rotation', '370.123');
    expect(onCommit).toHaveBeenLastCalledWith(setTransform({ ...STORED, rotation: 10.12 }));
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  describe('with the ratio locked', () => {
    // Shown as X 10 and Y 20 on the 1920 x 1080 frame.
    const HALF = clip(cid(22), V2, 10, 14, { transform: { frameX: 0.00521, frameY: 0.01852, scaleX: 0.5, scaleY: 0.25, rotation: 5 } });

    it('moves the other scale by the same ratio when one scale is edited', () => {
      const onCommit = showPlaced(HALF);
      typeAndEnter('timeline-clip-scale-x', '100');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.00521, frameY: 0.01852, scaleX: 1, scaleY: 0.5, rotation: 5 }, HALF.id));
      typeAndEnter('timeline-clip-scale-y', '50');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.00521, frameY: 0.01852, scaleX: 1, scaleY: 0.5, rotation: 5 }, HALF.id));
    });

    it('changes only the edited part for position and rotation', () => {
      const onCommit = showPlaced(HALF);
      typeAndEnter('timeline-clip-x', '40');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.02083, frameY: 0.01852, scaleX: 0.5, scaleY: 0.25, rotation: 5 }, HALF.id));
      typeAndEnter('timeline-clip-rotation', '-30');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.00521, frameY: 0.01852, scaleX: 0.5, scaleY: 0.25, rotation: -30 }, HALF.id));
    });
  });

  it('shows a Viewer the values as text with no input and no ratio lock', () => {
    const onCommit = showPlaced(PLACED, true);
    for (const testId of FIELDS) expect(screen.getByTestId(testId)).not.toBeInstanceOf(HTMLInputElement);
    expect(fieldText('timeline-clip-x')).toBe('100');
    expect(fieldText('timeline-clip-scale-x')).toBe('33.3');
    expect(fieldText('timeline-clip-rotation')).toBe('12.3');
    expect(screen.queryAllByTestId('timeline-clip-lock-ratio')).toHaveLength(0);
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.queryByText('Lock ratio')).toBe(null);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('offers the group for a web-animation copy and not for an upload placeholder', () => {
    const copy = webClip(cid(23), V2, 0, 48, undefined, { transform: STORED });
    showPlaced(copy);
    expect(fieldText('timeline-clip-x')).toBe('100');
    cleanup();
    showPlaced(uploadClip(cid(24), V2, 0));
    expect(screen.queryByTestId('timeline-clip-x')).toBe(null);
    expect(screen.queryByTestId('timeline-clip-lock-ratio')).toBe(null);
  });

  it('labels the scale and rotation fields from the locale catalogs', () => {
    showPlaced();
    const labelOf = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement).labels?.[0]?.textContent ?? '';
    const english = ['timeline-clip-scale-x', 'timeline-clip-scale-y', 'timeline-clip-rotation'].map(labelOf);
    for (const text of english) expect(text).not.toBe('');
    act(() => { setLocale('ja'); });
    const japanese = ['timeline-clip-scale-x', 'timeline-clip-scale-y', 'timeline-clip-rotation'].map(labelOf);
    japanese.forEach((text, index) => expect(text, english[index]).not.toBe(english[index]));
    act(() => { setLocale('en'); });
  });

  it('takes a position typed with an Arabic keyboard\'s digits (inner#2466)', () => {
    act(() => { setLocale('ar'); });
    const onCommit = showPlaced();
    typeAndEnter('timeline-clip-x', '١٩٫٢');
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(setTransform({ ...STORED, frameX: 0.01 }));
  });

  // A field that opened with a point beside notes written with a comma asked a German for the wrong mark.
  it('opens the fields as the language writes them, and a Viewer reads the same (inner#2466)', () => {
    act(() => { setLocale('de'); });
    const shown = ['100', '-51', '33,3', '25,7', '12,3'];
    const onCommit = showPlaced();
    expect(FIELDS.map(fieldText)).toEqual(shown);
    for (const field of FIELDS) fireEvent.keyDown(screen.getByTestId(field), { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    cleanup();
    showPlaced(PLACED, true);
    expect(FIELDS.map((field) => screen.getByTestId(field).textContent)).toEqual(shown);
  });

  // Arabic writes a mark that shows nothing before the minus; the field holds it, and the text still reads as its number.
  it('commits an Arabic field with its minus kept', () => {
    act(() => { setLocale('ar'); });
    const onCommit = showPlaced();
    const box = screen.getByTestId<HTMLInputElement>('timeline-clip-y');
    fireEvent.change(box, { target: { value: `${box.value}2` } });
    fireEvent.keyDown(box, { key: 'Enter' });
    // -512 / 1080
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(setTransform({ ...STORED, frameY: -0.47407 }));
  });

  it('keeps a number refused in English refused in German, until the user types another (inner#2466)', () => {
    const onCommit = showPlaced();
    typeAndBlur('timeline-clip-x', '1,920');
    act(() => { setLocale('de'); });
    const box = screen.getByTestId('timeline-clip-x');
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect.soft(onCommit).not.toHaveBeenCalled();
    expect.soft(fieldText('timeline-clip-x')).toBe('1,920');
    expect.soft(noteBeside('timeline-clip-x')).toBe(true);
    onCommit.mockClear();
    typeAndBlur('timeline-clip-x', '19,2');
    // 19.2 / 1920
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(setTransform({ ...STORED, frameX: 0.01 }));
  });

  // The stored 12.34 reads 12.3 in English and 12,3 in German: the new writing alone must not take the text away.
  it('keeps a refused text and its error when the language writes the stored value another way (inner#2466)', () => {
    const onCommit = showPlaced();
    typeAndBlur('timeline-clip-rotation', '1,920');
    expect(noteBeside('timeline-clip-rotation')).toBe(true);
    act(() => { setLocale('de'); });
    const box = screen.getByTestId('timeline-clip-rotation');
    for (const visit of ['unvisited', 'left again']) {
      if (visit === 'left again') { fireEvent.focus(box); fireEvent.blur(box); }
      expect.soft(fieldText('timeline-clip-rotation'), visit).toBe('1,920');
      expect.soft(box, visit).toHaveAttribute('aria-invalid', 'true');
      expect.soft(noteBeside('timeline-clip-rotation'), visit).toBe(true);
    }
    // The fields nobody touched read as German writes them.
    expect.soft([fieldText('timeline-clip-scale-x'), fieldText('timeline-clip-scale-y')]).toEqual(['33,3', '25,7']);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect.soft(fieldText('timeline-clip-rotation')).toBe('12,3');
    expect.soft(box).toHaveAttribute('aria-invalid', 'false');
    fireEvent.blur(box);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('gives a refused text up for the value another user stores after the language changed (inner#2466)', () => {
    const { onCommit, show } = showLive(PLACED);
    typeAndBlur('timeline-clip-rotation', '1,920');
    act(() => { setLocale('de'); });
    expect.soft(fieldText('timeline-clip-rotation')).toBe('1,920');
    show({ ...PLACED, transform: { ...STORED, rotation: 45.5 } });
    expect(fieldText('timeline-clip-rotation')).toBe('45,5');
    expect(screen.getByTestId('timeline-clip-rotation')).toHaveAttribute('aria-invalid', 'false');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it.each([['timeline-clip-x', '100'], ['timeline-clip-scale-x', '33.3']])('shows only the stored value of %s, with no error, while a refused text cannot be edited (inner#2466)', (testId, stored) => {
    const { show } = showLive(PLACED);
    typeAndBlur(testId, '1,920');
    expect(noteBeside(testId)).toBe(true);
    show(PLACED, { readOnly: true });
    expect.soft(screen.getByTestId(testId).textContent).toBe(stored);
    expect.soft(noteBeside(testId)).toBe(false);
    // Editable again, an error stands only beside the text it was given for.
    show(PLACED);
    expect(noteBeside(testId)).toBe(fieldText(testId) === '1,920');
  });

  it('takes a decimal comma in German, where a comma in English is no number (inner#2466)', () => {
    act(() => { setLocale('de'); });
    const inGerman = showPlaced();
    typeAndEnter('timeline-clip-x', '19,2');
    // 19.2 / 1920
    expect(inGerman).toHaveBeenLastCalledWith(setTransform({ ...STORED, frameX: 0.01 }));
    typeAndEnter('timeline-clip-rotation', '-1,5');
    expect(inGerman).toHaveBeenLastCalledWith(setTransform({ ...STORED, rotation: -1.5 }));
    expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
    cleanup();
    act(() => { setLocale('en'); });
    const inEnglish = showPlaced();
    typeAndEnter('timeline-clip-rotation', '-1,5');
    expect(inEnglish).not.toHaveBeenCalled();
    expect(noteBeside('timeline-clip-rotation')).toBe(true);
  });

  describe('field errors name what each field takes', () => {
    it.each([
      ['timeline-clip-scale-x', 'abc'], ['timeline-clip-scale-x', '0'], ['timeline-clip-scale-x', '20000'],
      ['timeline-clip-scale-y', 'abc'], ['timeline-clip-scale-y', '0'], ['timeline-clip-scale-y', '20000'],
    ] as const)('shows the scale range beside %s for "%s"', (testId, typed) => {
      const onCommit = showPlaced();
      typeAndEnter(testId, typed);
      expect(onCommit).not.toHaveBeenCalled();
      const range = { min: TIMELINE_LAYER_TRANSFORM_LIMITS.scale.min * 100, max: TIMELINE_LAYER_TRANSFORM_LIMITS.scale.max * 100 };
      expect(t('timeline.errors.scaleRange', range)).toBe('Enter 1 to 10000.');
      expect(noteBeside(testId)).toBe(true);
      expect(screen.getByTestId('timeline-clip-field-error')).toHaveTextContent('Enter 1 to 10000.');
    });

    it.each(['timeline-clip-x', 'timeline-clip-y', 'timeline-clip-rotation'] as const)('asks for a number beside %s for "abc"', (testId) => {
      const onCommit = showPlaced();
      typeAndEnter(testId, 'abc');
      expect(onCommit).not.toHaveBeenCalled();
      expect(t('timeline.errors.notNumber')).toBe('Enter a number.');
      expect(noteBeside(testId)).toBe(true);
      expect(screen.getByTestId('timeline-clip-field-error')).toHaveTextContent('Enter a number.');
    });
  });

  it('labels the position fields in canvas pixels', () => {
    showPlaced();
    const labelOf = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement).labels?.[0]?.textContent ?? '';
    expect(labelOf('timeline-clip-x')).toBe('X (px)');
    expect(labelOf('timeline-clip-y')).toBe('Y (px)');
  });

  describe('the ratio lock switch', () => {
    const HALF = clip(cid(25), V2, 10, 14, { transform: { frameX: 0.00521, frameY: 0.01852, scaleX: 0.5, scaleY: 0.25, rotation: 5 } });

    it('is a switch labelled Lock ratio, on by default, after the Rotation field and last in the group', () => {
      showPlaced();
      const lock = screen.getByTestId('timeline-clip-lock-ratio');
      expect(lock).toHaveAttribute('role', 'switch');
      expect(lock).toHaveAttribute('aria-checked', 'true');
      expect(lock).toHaveAttribute('data-state', 'checked');
      expect(screen.getByRole('switch', { name: 'Lock ratio' })).toBe(lock);
      expect(screen.getByText('Lock ratio')).toBeVisible();
      const follows = (earlier: Element, later: Element): boolean => (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      expect(follows(screen.getByTestId('timeline-clip-rotation'), lock)).toBe(true);
      // The source line follows the group, so nothing of the group comes after the lock.
      expect(follows(lock, screen.getByTestId('timeline-clip-source'))).toBe(true);
    });

    it('turns off from its text label, and then a scale edit changes only its own axis', () => {
      const onCommit = showPlaced(HALF);
      fireEvent.click(screen.getByText('Lock ratio'));
      const lock = screen.getByTestId('timeline-clip-lock-ratio');
      expect(lock).toHaveAttribute('aria-checked', 'false');
      expect(lock).toHaveAttribute('data-state', 'unchecked');
      typeAndEnter('timeline-clip-scale-x', '100');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.00521, frameY: 0.01852, scaleX: 1, scaleY: 0.25, rotation: 5 }, HALF.id));
      typeAndEnter('timeline-clip-scale-y', '50');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.00521, frameY: 0.01852, scaleX: 0.5, scaleY: 0.5, rotation: 5 }, HALF.id));
    });

    it('carries the other axis again once switched back on', () => {
      const onCommit = showPlaced(HALF);
      const lock = screen.getByTestId('timeline-clip-lock-ratio');
      fireEvent.click(lock);
      fireEvent.click(lock);
      expect(lock).toHaveAttribute('aria-checked', 'true');
      typeAndEnter('timeline-clip-scale-x', '100');
      expect(onCommit).toHaveBeenLastCalledWith(setTransform({ frameX: 0.00521, frameY: 0.01852, scaleX: 1, scaleY: 0.5, rotation: 5 }, HALF.id));
    });
  });

  describe('the off-frame note', () => {
    const NOTE = 'This clip is not at the current frame.';

    it('shows the note in the group when the clip is not at the current frame', () => {
      showPlaced(PLACED, false, false);
      expect(screen.getByTestId('timeline-clip-off-frame')).toHaveTextContent(NOTE);
      expect(screen.getByTestId('timeline-clip-x')).toBeInstanceOf(HTMLInputElement);
    });

    it('shows no note when the clip is at the current frame', () => {
      showPlaced(PLACED, false, true);
      expect(screen.getByTestId('timeline-clip-x')).toBeInTheDocument();
      expect(screen.queryByTestId('timeline-clip-off-frame')).toBe(null);
      expect(screen.queryByText(NOTE)).toBe(null);
    });

    it('shows no note for an upload placeholder, which has no position and size group', () => {
      showPlaced(uploadClip(cid(26), V2, 0), false, false);
      expect(screen.queryByTestId('timeline-clip-x')).toBe(null);
      expect(screen.queryByTestId('timeline-clip-off-frame')).toBe(null);
    });
  });
});

/**
 * The properties of the new clip kinds (inner#1709 design §6.5, demo properties card). Field ids chosen here: the body
 * `timeline-clip-text-body` (a multi-line field, maxLength 2000), the size `timeline-clip-text-size` (whole pixels of
 * the current frame height, stored as a share of it), the volume `timeline-clip-gain` (a Slider, 0 to
 * floor(TIMELINE_MAX_GAIN x 100) = 398 percent, committed once on release) and the mute switch `timeline-clip-mute`.
 * Text commits are `set_text` with the whole `text`; sound commits are `set_audio` with `gain` and `mute`.
 */
describe('TimelineClipProperties for text, picture and sound clips (inner#1709 design §6.5)', () => {
  const IMAGE_SOURCE = { id: '10000000-0000-4000-8000-0000000000a1', kind: 'image', assetId: '20000000-0000-4000-8000-0000000000a1', width: 1920, height: 1080 };
  const AUDIO_SOURCE = { ...SOURCE, id: '10000000-0000-4000-8000-0000000000a2', kind: 'audio', assetId: '20000000-0000-4000-8000-0000000000a2', extentFrames: 336, durationSeconds: '14' };
  const BASE = { trackId: V2, startFrame: 10, sourceInFrame: 0, durationFrames: 72, rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 } };
  const TEXT = { ...BASE, id: cid(31), kind: 'text', text: { body: '镜头 1：开场', size: 0.06 } } as unknown as TimelineClip;
  const IMAGE = { ...BASE, id: cid(32), kind: 'image', sourceId: IMAGE_SOURCE.id } as unknown as TimelineClip;
  const AUDIO = { ...BASE, id: cid(33), kind: 'audio', sourceId: AUDIO_SOURCE.id, gain: 0.6 } as unknown as TimelineClip;
  const VIDEO = clip(cid(34), V2, 10, 72, { gain: 1.5 });
  const IMAGE_UPLOAD = { ...uploadClip(cid(35), V2, 10, 120), upload: { uploadId: 'b0000000-0000-4000-8000-000000000001', name: '镜头1-分镜图.png', kind: 'image', durationSeconds: null } } as unknown as TimelineClip;
  const AUDIO_UPLOAD = { ...uploadClip(cid(36), V2, 10, 36), upload: { uploadId: 'b0000000-0000-4000-8000-000000000002', name: '音效-转场.wav', kind: 'audio', durationSeconds: 1.5 } } as unknown as TimelineClip;

  /**
   * Render the panel for one clip on a frame of the given size.
   * @param selected - The clip.
   * @param frame - The frame width and height.
   * @param readOnly - Whether the user is a Viewer.
   * @returns The commit callback.
   * @throws {Error} When rendering fails.
   */
  function showKind(selected: TimelineClip, frame = { width: 1920, height: 1080 }, readOnly = false): ReturnType<typeof vi.fn<(command: TimelineEditCommand) => void>> {
    const onCommit = vi.fn<(command: TimelineEditCommand) => void>();
    const document = {
      schemaVersion: 3,
      settings: { ...frame, fps: FPS },
      tracks: { [MAIN]: { id: MAIN, order: 0 }, [V2]: { id: V2, order: 1 } },
      clips: { [selected.id]: selected },
      sources: { [SOURCE.id]: SOURCE, [IMAGE_SOURCE.id]: IMAGE_SOURCE, [AUDIO_SOURCE.id]: AUDIO_SOURCE },
    } as unknown as TimelineDocumentV1;
    renderWithTooltips(<TimelineClipProperties spaceId='space' document={document} clip={selected} name='Clip'
      labels={LABELS} readOnly={readOnly} placement={OFF} atFrame onCommit={onCommit} />);
    return onCommit;
  }

  beforeEach(() => {
    act(() => { setLocale('zh-CN'); });
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.error).mockClear();
  });
  afterEach(() => { act(() => { setLocale('en'); }); });

  describe('a text clip', () => {
    it('shows the body in a multi-line field limited to 2000 characters and the size in pixels of the frame height, with no in-point', () => {
      showKind(TEXT);
      const body = screen.getByTestId('timeline-clip-text-body');
      expect(body.tagName).toBe('TEXTAREA');
      expect(body).toHaveValue('镜头 1：开场');
      expect(body).toHaveAttribute('maxlength', '2000');
      // 0.06 x 1080 = 64.8 px.
      expect(screen.getByTestId('timeline-clip-text-size')).toHaveValue('65');
      expect(screen.queryByTestId('timeline-clip-in')).toBe(null);
      expect(screen.getByTestId('timeline-clip-duration')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-clip-source')).toHaveTextContent('时长不限');
      expect(screen.getByText('正文')).toBeInTheDocument();
      expect(screen.getByText('字号（px）')).toBeInTheDocument();
    });

    it('shows the size against the current frame height on a 9:16 frame', () => {
      showKind(TEXT, { width: 1080, height: 1920 });
      // 0.06 x 1920 = 115.2 px.
      expect(screen.getByTestId('timeline-clip-text-size')).toHaveValue('115');
    });

    it('commits an edited body on leaving the field as set_text with the stored size', () => {
      const onCommit = showKind(TEXT);
      typeAndBlur('timeline-clip-text-body', '新的正文\n第二行');
      expect(onCommit).toHaveBeenCalledWith({ operation: 'set_text', parameters: { clipId: TEXT.id, text: { body: '新的正文\n第二行', size: 0.06 } }, placement: OFF });
    });

    it('cuts a pasted body of 2001 characters to 2000 before committing it', () => {
      const onCommit = showKind(TEXT);
      typeAndBlur('timeline-clip-text-body', 'a'.repeat(2001));
      const command = onCommit.mock.calls[0]?.[0] as { parameters: { text: { body: string } } } | undefined;
      expect(command?.parameters.text.body).toBe('a'.repeat(2000));
    });

    it.each([['emptied', ''], ['left with spaces only', '   \n ']])('restores the body and says it cannot be empty when it is %s, committing nothing', (_case, value) => {
      const onCommit = showKind(TEXT);
      typeAndBlur('timeline-clip-text-body', value);
      expect(onCommit).not.toHaveBeenCalled();
      expect(screen.getByTestId('timeline-clip-text-body')).toHaveValue('镜头 1：开场');
      expect([...vi.mocked(toast.warning).mock.calls, ...vi.mocked(toast.error).mock.calls].map(([message]) => message)).toEqual(['正文不能为空。']);
    });

    it('commits a typed size as its share of the frame height', () => {
      const onCommit = showKind(TEXT);
      fireEvent.change(screen.getByTestId('timeline-clip-text-size'), { target: { value: '108' } });
      fireEvent.keyDown(screen.getByTestId('timeline-clip-text-size'), { key: 'Enter' });
      const command = onCommit.mock.calls[0]?.[0] as { operation: string; parameters: { clipId: string; text: { body: string; size: number } } } | undefined;
      expect(command?.operation).toBe('set_text');
      expect(command?.parameters.clipId).toBe(TEXT.id);
      expect(command?.parameters.text.body).toBe('镜头 1：开场');
      expect(command?.parameters.text.size).toBeCloseTo(0.1, 6);
    });

    it('commits the largest size, half the frame height, for a size above it', () => {
      const onCommit = showKind(TEXT);
      typeAndBlur('timeline-clip-text-size', '5000');
      const command = onCommit.mock.calls[0]?.[0] as { parameters: { text: { size: number } } } | undefined;
      expect(command?.parameters.text.size).toBeCloseTo(0.5, 6);
    });

    it('commits a size inside the smallest share, 0.01 of the frame height, for a size below it', () => {
      const onCommit = showKind(TEXT);
      typeAndBlur('timeline-clip-text-size', '1');
      const command = onCommit.mock.calls[0]?.[0] as { parameters: { text: { size: number } } } | undefined;
      expect(command?.parameters.text.size).toBeGreaterThanOrEqual(0.01);
      // The smallest whole pixel at or above 0.01 x 1080 = 10.8 px is 11 px.
      expect(command?.parameters.text.size).toBeLessThanOrEqual(11 / 1080);
    });

    it('has no volume or mute', () => {
      showKind(TEXT);
      expect(screen.queryByTestId('timeline-clip-gain')).toBe(null);
      expect(screen.queryByTestId('timeline-clip-mute')).toBe(null);
    });
  });

  describe('a picture clip', () => {
    it('has no in-point, keeps position and size, and ends with an unbounded length', () => {
      showKind(IMAGE);
      expect(screen.queryByTestId('timeline-clip-in')).toBe(null);
      expect(screen.getByTestId('timeline-clip-x')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-clip-source')).toHaveTextContent('时长不限');
      expect(screen.queryByTestId('timeline-clip-gain')).toBe(null);
      expect(screen.queryByTestId('timeline-clip-text-body')).toBe(null);
    });

    it('commits any longer duration, a picture having no length of its own', () => {
      const onCommit = showKind(IMAGE);
      typeAndBlur('timeline-clip-duration', '100000');
      expect(onCommit).toHaveBeenCalledWith({ operation: 'set_range', parameters: { clipId: IMAGE.id, startFrame: 10, sourceInFrame: 0, durationFrames: 100000 }, placement: OFF });
      expect(screen.queryByTestId('timeline-clip-field-error')).toBe(null);
    });
  });

  describe('a sound clip', () => {
    it('shows the volume up to 398% and the mute switch, has no position and size, and names its length in frames', () => {
      showKind(AUDIO);
      const gain = within(screen.getByTestId('timeline-clip-gain')).getByRole('slider');
      expect(gain).toHaveAttribute('aria-valuemax', '398');
      expect(gain).toHaveAttribute('aria-valuemin', '0');
      expect(gain).toHaveAttribute('aria-valuenow', '60');
      expect(screen.getByText('60%')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-clip-mute')).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByText('音量')).toBeInTheDocument();
      expect(screen.getByText('静音')).toBeInTheDocument();
      expect(screen.queryByTestId('timeline-clip-x')).toBe(null);
      expect(screen.getByTestId('timeline-clip-in')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-clip-source')).toHaveTextContent('音频共 336 帧 · 24 fps');
    });

    it.each([
      ['en', '60%'], ['tr', '%60'], ['de', '60 %'],
    ])('writes the volume as %s writes a percentage, beside the slider and for a Viewer (inner#2466)', (locale, text) => {
      act(() => { setLocale(locale); });
      for (const readOnly of [false, true]) {
        showKind(AUDIO, undefined, readOnly);
        expect.soft(screen.getByTestId('timeline-clip-gain').textContent!.replace(/[\u00a0\u202f]/u, ' '), `readOnly ${String(readOnly)}`).toBe(text);
        cleanup();
      }
    });

    it('refuses a duration past the end of the sound file', () => {
      const onCommit = showKind(AUDIO);
      typeAndBlur('timeline-clip-duration', '337');
      expect(onCommit).not.toHaveBeenCalled();
      expect(screen.getByTestId('timeline-clip-field-error')).toBeInTheDocument();
    });

    it('commits the volume once on release as set_audio with the stored mute', () => {
      const onCommit = showKind(AUDIO);
      const gain = within(screen.getByTestId('timeline-clip-gain')).getByRole('slider');
      // Radix commits a keyboard step on the key itself; End moves to the maximum.
      fireEvent.keyDown(gain, { key: 'End' });
      expect(onCommit).toHaveBeenCalledTimes(1);
      const command = onCommit.mock.calls[0]?.[0] as { operation: string; parameters: { clipId: string; gain: number; mute: boolean } } | undefined;
      expect(command?.operation).toBe('set_audio');
      expect(command?.parameters).toMatchObject({ clipId: AUDIO.id, mute: false });
      expect(command?.parameters.gain).toBeCloseTo(3.98, 6);
      // Inside the +12 dB ceiling.
      expect(command?.parameters.gain).toBeLessThanOrEqual(10 ** (12 / 20));
    });

    it('commits mute as set_audio with the stored gain', () => {
      const onCommit = showKind(AUDIO);
      fireEvent.click(screen.getByTestId('timeline-clip-mute'));
      expect(onCommit).toHaveBeenCalledWith({ operation: 'set_audio', parameters: { clipId: AUDIO.id, gain: 0.6, mute: true }, placement: OFF });
    });
  });

  describe('a video clip', () => {
    it('shows the volume and the mute switch under its duration, beside its position and size', () => {
      showKind(VIDEO);
      expect(within(screen.getByTestId('timeline-clip-gain')).getByRole('slider')).toHaveAttribute('aria-valuenow', '150');
      expect(screen.getByTestId('timeline-clip-mute')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-clip-x')).toBeInTheDocument();
      const duration = screen.getByTestId('timeline-clip-duration');
      expect(duration.compareDocumentPosition(screen.getByTestId('timeline-clip-gain')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe('an upload placeholder by the kind it becomes', () => {
    it('has no in-point and an unbounded length for a picture', () => {
      showKind(IMAGE_UPLOAD);
      expect(screen.queryByTestId('timeline-clip-in')).toBe(null);
      expect(screen.getByTestId('timeline-clip-source')).toHaveTextContent('时长不限');
    });

    it('keeps the in-point for a sound', () => {
      showKind(AUDIO_UPLOAD);
      expect(screen.getByTestId('timeline-clip-in')).toBeInTheDocument();
      expect(screen.queryByText('时长不限')).toBe(null);
    });
  });
});
