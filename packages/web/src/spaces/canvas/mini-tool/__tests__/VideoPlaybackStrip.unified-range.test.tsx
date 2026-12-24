// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one time strip every tool that selects a time span uses (inner#2263 design §5.2, §5.4.2): the two thumbs sit on
 * the track and alone take the pointer, the rest of the track seeks on a press and drags out a range, a drag commits
 * once on release, and the Start and End fields with the length sit under the track.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setLocale, t } from '@breatic/shared';
import { PlaybackStrip, secondsLabel } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';
import { RightToLeftRoot, directionAt, sliderRuns, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

/** The track's on-screen width in the cases; jsdom lays nothing out, so the track is given this box. */
const TRACK_WIDTH = 200;

/**
 * Give the rendered track a box, so a pointer position maps to a time.
 * @returns The track.
 */
function layOutTrack(): HTMLElement {
  const track = screen.getByTestId('video-playback-track');
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: TRACK_WIDTH, bottom: 48, width: TRACK_WIDTH, height: 48, x: 0, y: 0, toJSON: () => ({}) });
  return track;
}

/**
 * Render a ten-second strip with a range and every taker.
 * @param over - Props to override.
 * @returns The takers.
 */
function mountStrip(over: Partial<React.ComponentProps<typeof PlaybackStrip>> = {}): { onSeek: ReturnType<typeof vi.fn>; onRangeChange: ReturnType<typeof vi.fn>; unmount: () => void } {
  const onSeek = vi.fn();
  const onRangeChange = vi.fn();
  const { unmount } = render(<PlaybackStrip background={null} duration={10} presentedTime={0} range={{ start: 2, end: 6 }} rangeStep={0.04} rangeLabel='Time range'
    onSeek={onSeek} onRangeChange={onRangeChange} {...over} />);
  return { onSeek, onRangeChange, unmount };
}

/**
 * Moves pointer 1 on the window.
 * @param type - The event.
 * @param clientX - Where it is.
 */
function pointer(type: 'pointermove' | 'pointerup' | 'pointercancel', clientX: number): void {
  act(() => { window.dispatchEvent(new PointerEvent(type, { clientX, pointerId: 1 })); });
}

afterEach(() => vi.restoreAllMocks());

describe('PlaybackStrip range thumbs', () => {
  it('sits the two thumbs on the track, where only they take the pointer', () => {
    mountStrip();
    const track = screen.getByTestId('video-playback-track');
    const thumbs = screen.getAllByRole('slider');
    expect(thumbs).toHaveLength(2);
    for (const thumb of thumbs) {
      expect(track).toContainElement(thumb);
      expect(thumb).toHaveClass('pointer-events-auto');
    }
    // The slider's own root would jump the nearest thumb to any press on the track (Radix onSlideStart).
    const root = thumbs[0]!.closest('[data-slot="slider"]');
    expect(root).not.toBeNull();
    expect(root).toHaveClass('pointer-events-none');
  });

  it('seeks nowhere when a press starts on a thumb', () => {
    const { onSeek, onRangeChange } = mountStrip();
    layOutTrack();
    const thumb = screen.getAllByRole('slider')[0]!;
    fireEvent.pointerDown(thumb, { button: 0, clientX: 40, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 40, pointerId: 1 });
    expect(onSeek).not.toHaveBeenCalled();
    expect(onRangeChange).not.toHaveBeenCalled();
  });
});

// The strip sits in panels that run with the interface, and its span, head and dimmed ends are placed from the left.
describe('PlaybackStrip on a right-to-left page', () => {
  it('runs time from the left: the span with its thumbs, the marks above it and the times under it', () => {
    turnPageRightToLeft();
    const { rerender } = render(<PlaybackStrip background={null} duration={10} presentedTime={0} range={{ start: 2, end: 6 }} onRangeChange={vi.fn()} marks={<span data-testid='mark' />} />, { wrapper: RightToLeftRoot });
    const span = { ...sliderRuns(screen.getByTestId('video-playback-track')), marks: directionAt(screen.getByTestId('mark')) };
    rerender(<PlaybackStrip background={null} duration={10} presentedTime={0} />);
    expect({ ...span, times: directionAt(screen.getByTestId('video-playback-times')) }).toEqual({ dir: 'ltr', from: 'left', marks: 'ltr', times: 'ltr' });
  });

  it('keeps the time after an Arabic word together with its unit (inner#2466)', () => {
    setLocale('ar');
    const { rerender } = render(<PlaybackStrip background={null} duration={10} presentedTime={1.25} />);
    expect.soft(screen.getByTestId('video-playback-times')).toHaveTextContent(`${t('canvas.miniTool.videoUI.playhead')} · \u20681.25 ث\u2069`);
    rerender(<PlaybackStrip background={null} duration={10} presentedTime={1.25} range={{ start: 2, end: 6 }} rangeLabel='المدة' />);
    expect.soft(screen.getByTestId('video-playback-times')).toHaveTextContent('المدة · \u20684.00 ث\u2069');
  });
});

describe('the strip\'s times in the interface language (inner#2466)', () => {
  it.each([['en', '1.50 s', '0.00 s'], ['de', '1,50\u00a0s', '0,00\u00a0s']])('writes two decimals as %s does', (locale, time, start) => {
    setLocale(locale);
    expect([secondsLabel(1.5), secondsLabel(-0.001), secondsLabel(0)]).toEqual([time, start, start]);
    render(<PlaybackStrip background={null} duration={10} presentedTime={1.5} />);
    expect(screen.getByTestId('video-playback-times')).toHaveTextContent(`${t('canvas.miniTool.videoUI.playhead')} · ${time.replace('\u00a0', ' ')}`);
  });

  it.each([
    ['en', '1.50 s', '4 s'],
    ['zh-CN', '1.50 秒', '4 秒'],
    ['ru', '1,50\u00a0с', '4\u00a0с'],
    ['ar', '\u20681.50 ث\u2069', '4 ث'],
  ])('writes the unit %s uses, on a time and on the range\'s length', (locale, time, length) => {
    setLocale(locale);
    expect.soft(secondsLabel(1.5)).toBe(time);
    mountStrip();
    expect.soft(screen.getByTestId('video-range-length').textContent?.replace(/[\u2068\u2069]/g, '')).toBe(length);
  });
});

describe('PlaybackStrip track gestures', () => {
  it('seeks once to a press on the bare track that does not move', () => {
    const { onSeek, onRangeChange } = mountStrip();
    const track = layOutTrack();
    fireEvent.pointerDown(track, { button: 0, clientX: 150, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 150, pointerId: 1 });
    expect(onSeek).toHaveBeenCalledOnce();
    expect(onSeek).toHaveBeenCalledWith(7.5);
    expect(onRangeChange).not.toHaveBeenCalled();
  });

  it('shows a range dragged along the track while it moves and reports it once, on release', () => {
    const { onSeek, onRangeChange } = mountStrip();
    const track = layOutTrack();
    fireEvent.pointerDown(track, { button: 0, clientX: 20, pointerId: 1 });
    pointer('pointermove', 60);
    pointer('pointermove', 100);
    expect(onRangeChange).not.toHaveBeenCalled();
    // The dragged span is drawn from the press to the pointer before anything is written.
    expect(screen.getByTestId('video-playback-range').style.left).toBe('10%');
    expect(screen.getByTestId('video-playback-range').style.width).toBe('40%');
    pointer('pointerup', 100);
    expect(onRangeChange).toHaveBeenCalledOnce();
    expect(onRangeChange).toHaveBeenCalledWith({ start: 1, end: 5 });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it('only seeks on a disabled range, which it shows dimmed', () => {
    const { onSeek, onRangeChange } = mountStrip({ disabled: true });
    const track = layOutTrack();
    expect(track).toHaveClass('opacity-50');
    // Its handles are dimmed with it, once.
    expect(track.querySelector('[data-slot="slider"]')).toHaveClass('data-[disabled]:opacity-100');
    expect(track.querySelector('[data-slot="slider"]')).not.toHaveClass('data-[disabled]:opacity-50');
    fireEvent.pointerDown(track, { button: 0, clientX: 20, pointerId: 1 });
    pointer('pointermove', 100);
    pointer('pointerup', 100);
    expect(screen.getByTestId('video-playback-range').style.left).toBe('20%');
    expect(onRangeChange).not.toHaveBeenCalled();
    expect(onSeek).toHaveBeenCalledOnce();
    expect(onSeek).toHaveBeenCalledWith(1);
  });
});

describe('PlaybackStrip range fields', () => {
  it('reads the range in Start and End fields under the track, with its length', () => {
    mountStrip();
    const strip = screen.getByTestId('video-playback-strip');
    const start = screen.getByTestId('video-range-start');
    const end = screen.getByTestId('video-range-end');
    expect(strip).toContainElement(start);
    expect(strip).toContainElement(end);
    expect(start).toHaveValue('2');
    expect(end).toHaveValue('6');
    // Visual adversary item 6: the length closes the fields' row, at the fields' precision (item 4), with no label.
    expect(screen.getByTestId('video-range-fields')).toContainElement(screen.getByTestId('video-range-length'));
    expect(screen.getByTestId('video-range-length')).toHaveTextContent(/^4 s$/);
    expect(screen.queryByTestId('video-playback-times')).toBeNull();
  });

  it('commits a typed start snapped to the step, keeping the end', () => {
    const { onRangeChange } = mountStrip();
    fireEvent.change(screen.getByTestId('video-range-start'), { target: { value: '1.234' } });
    expect(onRangeChange).toHaveBeenLastCalledWith({ start: 1.24, end: 6 });
  });

  it('shows no fields for a strip that only plays', () => {
    render(<PlaybackStrip background={null} duration={10} presentedTime={0} onSeek={vi.fn()} />);
    expect(screen.queryByTestId('video-range-start')).toBeNull();
  });
});

// Design §5.4.2: a kept span has the end the user set on the step, the media's end as it is, both inside the media and
// at least one step apart; a typed end that
// comes too close stops a step from the other, so the field shows what is stored.
describe('PlaybackStrip kept spans', () => {
  it('stops a typed start one step before the end when it snaps onto it', () => {
    const { onRangeChange } = mountStrip({ range: { start: 2, end: 5 }, rangeStep: 1 / 30 });
    fireEvent.change(screen.getByTestId('video-range-start'), { target: { value: '4.99' } });
    const kept = onRangeChange.mock.lastCall?.[0] as { start: number; end: number };
    expect(kept.end).toBe(5);
    expect(kept.start).toBeCloseTo(5 - 1 / 30, 6);
  });

  // 9.98 is inside the media but snaps to 10.0 on the 0.04 s step; the kept end stays at the media's end.
  it('keeps a typed end that snaps past the media at the media\'s end', () => {
    const { onRangeChange } = mountStrip({ range: { start: 2, end: 5 }, rangeStep: 0.04, rangeEndMax: 9.98 });
    fireEvent.change(screen.getByTestId('video-range-end'), { target: { value: '9.98' } });
    expect(onRangeChange).toHaveBeenLastCalledWith({ start: 2, end: 9.98 });
  });

  it('commits no dragged-out span shorter than a step', () => {
    const { onRangeChange } = mountStrip({ rangeStep: 1 });
    const track = layOutTrack();
    fireEvent.pointerDown(track, { button: 0, clientX: 100, pointerId: 1 });
    pointer('pointermove', 106);
    pointer('pointerup', 106);
    expect(onRangeChange).not.toHaveBeenCalled();
  });
});

// Design §5.4.2: the media's end is a valid end; only the end the user sets snaps to the step.
describe('PlaybackStrip media end', () => {
  it('keeps the media\'s end when only the start is set', () => {
    const { onRangeChange } = mountStrip({ duration: 12.34, range: { start: 0, end: 12.34 }, rangeStep: 0.1 });
    fireEvent.change(screen.getByTestId('video-range-start'), { target: { value: '2' } });
    expect(onRangeChange).toHaveBeenLastCalledWith({ start: 2, end: 12.34 });
  });

  it('takes the media\'s end for an end typed at it', () => {
    const { onRangeChange } = mountStrip({ duration: 12.34, range: { start: 0, end: 5 }, rangeStep: 0.1 });
    fireEvent.change(screen.getByTestId('video-range-end'), { target: { value: '12.34' } });
    expect(onRangeChange).toHaveBeenLastCalledWith({ start: 0, end: 12.34 });
  });
});

// Design §5.4.1: a drag-out ends with its own pointer; a cancelled pointer, Escape or leaving the window drops the span,
// and an unmount counts as a release.
describe('PlaybackStrip drag-out ends', () => {
  it.each([
    ['a cancelled pointer', () => pointer('pointercancel', 100)],
    ['leaving the window', () => act(() => { window.dispatchEvent(new Event('blur')); })],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
  ])('drops the span on %s and follows the pointer no more', (_name, stop) => {
    const { onRangeChange } = mountStrip();
    fireEvent.pointerDown(layOutTrack(), { button: 0, clientX: 20, pointerId: 1 });
    pointer('pointermove', 100);
    stop();
    expect(screen.getByTestId('video-playback-range').style.left).toBe('20%');
    pointer('pointermove', 160);
    pointer('pointerup', 160);
    expect(onRangeChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('video-playback-range').style.left).toBe('20%');
  });

  it('keeps every key from the page while the drag runs', () => {
    mountStrip();
    fireEvent.pointerDown(layOutTrack(), { button: 0, clientX: 20, pointerId: 1 });
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    document.removeEventListener('keydown', reached);
    expect(reached).not.toHaveBeenCalled();
  });

  it('follows only the pointer that pressed', () => {
    const { onRangeChange } = mountStrip();
    fireEvent.pointerDown(layOutTrack(), { button: 0, clientX: 20, pointerId: 1 });
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 100, pointerId: 2 })); });
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 100, pointerId: 2 })); });
    expect(onRangeChange).not.toHaveBeenCalled();
  });

  it('keeps the span dragged out when the strip unmounts mid-drag', () => {
    const { onRangeChange, onSeek, unmount } = mountStrip();
    fireEvent.pointerDown(layOutTrack(), { button: 0, clientX: 20, pointerId: 1 });
    pointer('pointermove', 100);
    unmount();
    expect(onRangeChange).toHaveBeenCalledExactlyOnceWith({ start: 1, end: 5 });
    pointer('pointerup', 100);
    expect(onSeek).not.toHaveBeenCalled();
    expect(onRangeChange).toHaveBeenCalledOnce();
  });
});

// inner#2263 visual adversary items 1, 2 and 4.
describe('PlaybackStrip look', () => {
  // The 6px bar with its 1px border is 4px inside; 10px either side makes the 24px the frame handles take.
  it('lets each bar take presses across 24px, as the frame handles do', () => {
    mountStrip();
    for (const thumb of screen.getAllByRole('slider')) expect(thumb.className).toContain('after:-inset-x-[10px]');
  });

  it('keeps the playhead cap whole at the start and the end, over a layer inset by half the cap', () => {
    mountStrip({ presentedTime: 0 });
    const cap = screen.getByTestId('video-playback-cap');
    expect(cap.parentElement).toHaveClass('inset-x-1');
    expect(cap.style.left).toBe('0%');
  });

  it('writes the length at the fields\' precision', () => {
    mountStrip({ duration: 12, range: { start: 0, end: 6.144 }, rangeStep: 0.001 });
    expect(screen.getByTestId('video-range-end')).toHaveValue('6.144');
    expect(screen.getByTestId('video-range-length')).toHaveTextContent(/^6\.144 s$/);
  });
});
