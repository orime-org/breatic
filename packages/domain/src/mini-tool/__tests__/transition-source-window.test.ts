// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The grid frames a transition chunk shows (inner#2047 execution design §13.5 in/out row; frames-split design §7.17
 * transition output profile row: each clip takes, at output frame k, the grid frame covering that moment; §4.1: grid frame
 * i covers [i/fps, (i+1)/fps)), shared by the admission estimate and the worker's chunk cut.
 *
 * §13.5 stores each clip's In point as a frame number on the clip's own grid, not on the output grid: output frame k of a
 * clip placed at output frame `startFrame` shows the moment inFrame / clipFps + (k − startFrame) / outputFps of that clip,
 * the same moment the container's `clipOnOutput` reads, so a later clip whose rate differs and whose In point is not 0
 * is estimated on the frames the export decodes.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gridFrameCovering, transitionSourceWindow } from "@domain/mini-tool/transition-source-window.js";

const SIXTY = { fps: { numerator: 60, denominator: 1 }, frameCount: 130 };
const TWENTY_FIVE = { numerator: 25, denominator: 1 };

describe("transitionSourceWindow", () => {
  it("TSW01 a chunk starting at output frame 1 of 25 fps starts on the 60 fps frame shown at 1/25 s", () => {
    // 1/25 s is 2.4 grid frames in: frame 2 covers it; output frame 2 (4.8 frames in) is frame 4.
    expect(transitionSourceWindow(SIXTY, { inFrame: 0, startFrame: 0 }, { start: 1, end: 3 }, TWENTY_FIVE)).toEqual({ start: 2, end: 5 });
  });

  it("TSW02 the clip's In frame, on its own grid, and its first output frame shift the slot time", () => {
    // In frame 6 of the 60 fps clip is 0.1 s; output frame 10 of a clip placed at output frame 4 is 6/25 s = 0.24 s later:
    // 0.34 s is 20.4 grid frames in, so frame 20 (read as an output frame, In 6 would wrongly give 12/25 s = frame 28).
    expect(transitionSourceWindow(SIXTY, { inFrame: 6, startFrame: 4 }, { start: 10, end: 11 }, TWENTY_FIVE)).toEqual({ start: 20, end: 21 });
  });

  it("TSW09 a 24 fps later clip with In frame 12 on a 30 fps output shows the frame its own grid covers", () => {
    // In 12 of 24 fps is 0.5 s; output frames 30..34 of a clip placed at output frame 30 are 0.5 s + 0/30 .. 4/30 s, that is
    // 12, 12.8, 13.6, 14.4 and 15.2 grid frames: frames 12, 12, 13, 14 and 15.
    const grid = { fps: { numerator: 24, denominator: 1 }, frameCount: 240 };
    const shownFrames = [30, 31, 32, 33, 34].map((k) => transitionSourceWindow(grid, { inFrame: 12, startFrame: 30 }, { start: k, end: k + 1 }, { numerator: 30, denominator: 1 }).start);
    expect(shownFrames).toEqual([12, 12, 13, 14, 15]);
  });

  it("TSW10 a later clip's first output frame shows its In frame, whatever the two rates", () => {
    const rate = fc.record({ numerator: fc.integer({ min: 1, max: 120_000 }), denominator: fc.constantFrom(1, 1001) })
      .filter((fps) => fps.numerator / fps.denominator >= 1 && fps.numerator / fps.denominator <= 120);
    fc.assert(fc.property(rate, rate, fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 500 }), (clipFps, outputFps, inFrame, startFrame) => {
      const grid = { fps: clipFps, frameCount: inFrame + 1 };
      expect(transitionSourceWindow(grid, { inFrame, startFrame }, { start: startFrame, end: startFrame + 1 }, outputFps)).toEqual({ start: inFrame, end: inFrame + 1 });
    }));
  });
});

describe("gridFrameCovering", () => {
  it("TSW03 a time on a frame's start is that frame, a moment before is the frame before", () => {
    expect(gridFrameCovering(SIXTY, [30n, 60n])).toBe(30);
    expect(gridFrameCovering(SIXTY, [29n * 1000n + 999n, 60_000n])).toBe(29);
  });

  it("TSW05 a time outside the grid is refused: before it, or at or after the last frame's end", () => {
    expect(() => gridFrameCovering(SIXTY, [-1n, 60n])).toThrow(RangeError);
    expect(() => gridFrameCovering(SIXTY, [130n, 60n])).toThrow(RangeError);
    expect(gridFrameCovering(SIXTY, [1299n, 600n])).toBe(129);
  });
});

/**
 * The grid frames a clip at In 0 shows on an output grid, one per output frame.
 * @param grid - The clip's grid.
 * @param grid.fps - Its rate.
 * @param grid.frameCount - Its frames.
 * @param fps - The output rate.
 * @param count - The output frames.
 * @returns The shown frames.
 */
function shown(grid: { fps: { numerator: number; denominator: number }; frameCount: number }, fps: { numerator: number; denominator: number }, count: number): number[] {
  return Array.from({ length: count }, (_unused, k) => transitionSourceWindow(grid, { inFrame: 0, startFrame: 0 }, { start: k, end: k + 1 }, fps).start);
}

describe("clips whose grid rate differs from the output rate (frames-split §7.17)", () => {
  it("TSW07 a 30 fps grid on a 30 fps output shows every frame once", () => {
    expect(shown({ fps: { numerator: 30, denominator: 1 }, frameCount: 30 }, { numerator: 30, denominator: 1 }, 30)).toEqual(Array.from({ length: 30 }, (_unused, k) => k));
  });

  it.each<[string, { numerator: number; denominator: number }, { numerator: number; denominator: number }, (k: number) => number]>([
    ["a 29.97 fps grid on a 30 fps output", { numerator: 30000, denominator: 1001 }, { numerator: 30, denominator: 1 }, (k) => Math.floor((k * 1000) / 1001)],
    ["a 30 fps grid on a 29.97 fps output", { numerator: 30, denominator: 1 }, { numerator: 30000, denominator: 1001 }, (k) => Math.floor((k * 1001) / 1000)],
    ["a 23.976 fps grid on a 24 fps output", { numerator: 24000, denominator: 1001 }, { numerator: 24, denominator: 1 }, (k) => Math.floor((k * 1000) / 1001)],
    ["a 59.94 fps grid on a 29.97 fps output", { numerator: 60000, denominator: 1001 }, { numerator: 30000, denominator: 1001 }, (k) => 2 * k],
  ])("TSW08 %s shows the frame covering each output frame", (_name, rate, fps, expected) => {
    expect(shown({ fps: rate, frameCount: 1200 }, fps, 590)).toEqual(Array.from({ length: 590 }, (_unused, k) => expected(k)));
  });
});
