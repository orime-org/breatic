// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one time strip every tool that selects a time span uses (inner#2263 design §5.2, §5.4.2): the two thumbs sit on
 * the track and alone take the pointer, the rest of the track seeks on a press and drags out a range, a drag commits
 * once on release, and the Start and End fields with the length sit under the track.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlaybackStrip } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';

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
function mountStrip(over: Partial<React.ComponentProps<typeof PlaybackStrip>> = {}): { onSeek: ReturnType<typeof vi.fn>; onRangeChange: ReturnType<typeof vi.fn>; onDragRange: ReturnType<typeof vi.fn> } {
  const onSeek = vi.fn();
  const onRangeChange = vi.fn();
  const onDragRange = vi.fn();
  render(<PlaybackStrip background={null} duration={10} presentedTime={0} range={{ start: 2, end: 6 }} rangeStep={0.04} rangeLabel='Time range'
    onSeek={onSeek} onRangeChange={onRangeChange} onDragRange={onDragRange} {...over} />);
  return { onSeek, onRangeChange, onDragRange };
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
    const { onSeek, onDragRange } = mountStrip();
    layOutTrack();
    const thumb = screen.getAllByRole('slider')[0]!;
    fireEvent.pointerDown(thumb, { button: 0, clientX: 40, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 40, pointerId: 1 });
    expect(onSeek).not.toHaveBeenCalled();
    expect(onDragRange).not.toHaveBeenCalled();
  });
});

describe('PlaybackStrip track gestures', () => {
  it('seeks once to a press on the bare track that does not move', () => {
    const { onSeek, onDragRange } = mountStrip();
    const track = layOutTrack();
    fireEvent.pointerDown(track, { button: 0, clientX: 150, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 150, pointerId: 1 });
    expect(onSeek).toHaveBeenCalledOnce();
    expect(onSeek).toHaveBeenCalledWith(7.5);
    expect(onDragRange).not.toHaveBeenCalled();
  });

  it('shows a range dragged along the track while it moves and reports it once, on release', () => {
    const { onSeek, onDragRange } = mountStrip();
    const track = layOutTrack();
    fireEvent.pointerDown(track, { button: 0, clientX: 20, pointerId: 1 });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 60 }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 100 }));
    });
    expect(onDragRange).not.toHaveBeenCalled();
    // The dragged span is drawn from the press to the pointer before anything is written.
    expect(screen.getByTestId('video-playback-range').style.left).toBe('10%');
    expect(screen.getByTestId('video-playback-range').style.width).toBe('40%');
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 100 })); });
    expect(onDragRange).toHaveBeenCalledOnce();
    expect(onDragRange).toHaveBeenCalledWith({ start: 1, end: 5 });
    expect(onSeek).not.toHaveBeenCalled();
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
    expect(screen.getByTestId('video-playback-times')).toHaveTextContent('4.00');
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

// Design §5.4.2: a kept span has both ends on the step, inside the media and at least one step apart; a typed end that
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
    const { onDragRange } = mountStrip({ rangeStep: 1 });
    const track = layOutTrack();
    fireEvent.pointerDown(track, { button: 0, clientX: 100, pointerId: 1 });
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 106 })); });
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 106 })); });
    expect(onDragRange).not.toHaveBeenCalled();
  });
});
