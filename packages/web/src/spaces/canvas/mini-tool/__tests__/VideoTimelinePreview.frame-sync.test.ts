// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 transitions preview on the Timeline playback engine (execution design §13.5 preview and consistency rows;
 * frames-split line 240; restore DD transitions web rows "WebAudio two gains" and "gap: presented frame"):
 * - paused or scrubbing, the preview is ready only when both layers' actually presented frame (rVFC `mediaTime` × that
 *   layer's own grid rate, rounded) equals the frame the plan puts there; a missing frame is not ready;
 * - while the two clips overlap, the two lanes' gains follow the same per-frame progress p = (k − startFrame) ÷ frameCount
 *   of output frame k: the first clip 1 − p, the second p.
 *
 * `layersShowPlannedFrames` and `transitionLaneGains`, exported from the preview module, are the names this test chose;
 * §13.5 names neither.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FrameRate } from '@breatic/shared';
import { layersShowPlannedFrames, transitionLaneGains } from '../video/VideoTimelinePreview';

const F30: FrameRate = { numerator: 30, denominator: 1 };
const F24: FrameRate = { numerator: 24, denominator: 1 };
const NTSC: FrameRate = { numerator: 30000, denominator: 1001 };

/**
 * The media time a renderer reports for a frame of a grid: the frame's own start.
 * @param frame - The frame number.
 * @param fps - The grid rate.
 * @returns Seconds.
 */
function presented(frame: number, fps: FrameRate): number {
  return frame * fps.denominator / fps.numerator;
}

describe('the preview is ready when both layers show their planned frame (§13.5 preview row)', () => {
  it.each([
    ['30 and 24 fps', F30, F24],
    ['30 and 29.97 fps', F30, NTSC],
  ] as const)('is ready with both layers on their planned frames at %s', (_case, front, back) => {
    expect(layersShowPlannedFrames([
      { mediaTime: presented(120, front), fps: front, plannedFrame: 120 },
      { mediaTime: presented(299, back), fps: back, plannedFrame: 299 },
    ])).toBe(true);
  });

  it('is not ready while the second layer still shows the frame before its planned one', () => {
    expect(layersShowPlannedFrames([
      { mediaTime: presented(120, F30), fps: F30, plannedFrame: 120 },
      { mediaTime: presented(298, NTSC), fps: NTSC, plannedFrame: 299 },
    ])).toBe(false);
  });

  it('is not ready while the first layer is off its planned frame', () => {
    expect(layersShowPlannedFrames([
      { mediaTime: presented(121, F30), fps: F30, plannedFrame: 120 },
      { mediaTime: presented(96, F24), fps: F24, plannedFrame: 96 },
    ])).toBe(false);
  });

  it('is not ready while a layer has presented no frame yet', () => {
    expect(layersShowPlannedFrames([
      { mediaTime: presented(120, F30), fps: F30, plannedFrame: 120 },
      { mediaTime: null, fps: F24, plannedFrame: 96 },
    ])).toBe(false);
  });

  it('reads a layer\'s frame on its own grid, not on the output grid', () => {
    // Frame 96 of a 24 fps clip is at 4 s, which is frame 120 of the 30 fps output.
    expect(layersShowPlannedFrames([{ mediaTime: presented(96, F24), fps: F24, plannedFrame: 96 }])).toBe(true);
    expect(layersShowPlannedFrames([{ mediaTime: presented(96, F24), fps: F24, plannedFrame: 120 }])).toBe(false);
  });

  it('holds for every frame presented at its own start on any of the three grids', () => {
    fc.assert(fc.property(fc.constantFrom(F30, F24, NTSC), fc.integer({ min: 0, max: 200_000 }), (fps, frame) => {
      expect(layersShowPlannedFrames([{ mediaTime: presented(frame, fps), fps, plannedFrame: frame }])).toBe(true);
      expect(layersShowPlannedFrames([{ mediaTime: presented(frame, fps), fps, plannedFrame: frame + 1 }])).toBe(false);
    }));
  });
});

describe('the two lanes\' gains follow the transition progress frame by frame (§13.5 preview row)', () => {
  const window = { startFrame: 135, frameCount: 15 };

  it('starts the overlap with the first clip at full gain and the second silent', () => {
    expect(transitionLaneGains(window, 135)).toEqual({ front: 1, back: 0 });
  });

  it('gives the first clip 1 − p and the second p at each output frame of the overlap', () => {
    expect(transitionLaneGains(window, 140)).toEqual({ front: 1 - 5 / 15, back: 5 / 15 });
    expect(transitionLaneGains(window, 149)).toEqual({ front: 1 - 14 / 15, back: 14 / 15 });
  });

  it('keeps the two gains summing to one, the second rising by 1/frameCount per output frame', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 1, max: 600 }), fc.nat(), (startFrame, frameCount, offset) => {
      const k = startFrame + offset % frameCount;
      const p = (k - startFrame) / frameCount;
      const gains = transitionLaneGains({ startFrame, frameCount }, k);
      expect(gains.back).toBeCloseTo(p, 12);
      expect(gains.front).toBeCloseTo(1 - p, 12);
      expect(gains.front + gains.back).toBeCloseTo(1, 12);
    }));
  });
});
