// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.4 时间计划 row (restore DD shared rows lipsyncTimeline, lipsyncUsedSourceRange): the frozen
 * lip-sync timeline and the source range a run uses are computed in shared from the source's frame grid, so the panel and
 * admission pass the same grid and get the same answer.
 *
 * - `lipsyncTimeline({ grid, dialogues, syncMode })`: `grid` is `{ fps, frameCount, realFrameCount }`; V
 *   (`videoDuration`) is the real picture's duration `realFrameCount ÷ fps`, never `frameCount ÷ fps`, because a grid's
 *   tail-held frames exist only to carry original audio longer than the picture, and lip-sync replaces that audio (§13.4).
 * - `lipsyncUsedSourceRange(timeline, grid, anchorFrames)`: grid frames `[0, e)`; e is the smaller of the result frame count
 *   and V's frames for cut_off and V's frames otherwise, reaching `anchor + 1` for any referenced person's anchor frame at or
 *   after it (restore DD lipsyncUsedSourceRange row).
 *
 * Read from the mini-tools entry by name so this compiles before the functions exist.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Mode = "cut_off" | "silence" | "loop" | "bounce" | "remap";
type Timeline = { duration: number; videoDuration: number; syncMode: Mode };
type Fps = { numerator: number; denominator: number };
type PlanGrid = { fps: Fps; frameCount: number; realFrameCount: number };
type Dialogue = { dialogueId: string; personId: string; audioInputId: string; startTime: number; duration: number };
const lip = miniTools as unknown as {
  lipsyncTimeline: (input: { grid: PlanGrid; dialogues: readonly Dialogue[]; syncMode: Mode }) => Timeline;
  lipsyncUsedSourceRange: (timeline: Timeline, grid: PlanGrid, anchorFrames: readonly number[]) => { start: 0; end: number };
  lipsyncSourceTickAt: (timeline: Timeline, timescale: number, tick: number) => { tick: number; reverse: boolean };
  lipsyncSourceFrameAt: (timeline: Timeline, grid: { fps: Fps; frameCount: number }, k: number) => number;
  lipsyncResultSourceFrames: (timeline: Timeline, grid: { fps: Fps; frameCount: number }) => number[];
};

const rows: Dialogue[] = [
  { dialogueId: "60000000-0000-4000-8000-000000000001", personId: "person-1", audioInputId: "40000000-0000-4000-8000-000000000001", startTime: 0, duration: 3 },
  { dialogueId: "60000000-0000-4000-8000-000000000002", personId: "person-2", audioInputId: "40000000-0000-4000-8000-000000000002", startTime: 2, duration: 5 },
];
// 50 frames of 1/10 s: V = 5 s.
const GRID10: PlanGrid = { fps: { numerator: 10, denominator: 1 }, frameCount: 50, realFrameCount: 50 };

describe("the frozen lip-sync timeline from the frame grid (§13.4 时间计划 row)", () => {
  it.each([
    ["cut_off", 5], ["silence", 7], ["loop", 7], ["bounce", 7], ["remap", 7],
  ] as const)("LP01 %s: the timeline carries the planned duration, V and the mode", (syncMode, duration) => {
    expect(lip.lipsyncTimeline({ grid: GRID10, dialogues: rows, syncMode })).toEqual({ duration, videoDuration: 5, syncMode });
  });

  // Restore DD lipsync-plan.test.ts row: a grid with tail-held frames gives the panel and admission the same V, the real picture's.
  it.each(["cut_off", "silence", "loop", "bounce", "remap"] as const)("LP02 %s: V is realFrameCount ÷ fps on a grid with held tail frames", (syncMode) => {
    const padded: PlanGrid = { ...GRID10, frameCount: 60 };
    const timeline = lip.lipsyncTimeline({ grid: padded, dialogues: rows, syncMode });
    expect(timeline.videoDuration).toBe(5);
    // cut_off is min(V, A): the held tail does not lengthen it.
    if (syncMode === "cut_off") expect(timeline.duration).toBe(5);
  });

  it("LP03 V on an NTSC clock is realFrameCount · denominator ÷ numerator", () => {
    const ntsc: PlanGrid = { fps: { numerator: 30000, denominator: 1001 }, frameCount: 120, realFrameCount: 100 };
    expect(lip.lipsyncTimeline({ grid: ntsc, dialogues: rows, syncMode: "loop" }).videoDuration).toBeCloseTo((100 * 1001) / 30000, 12);
  });

  it("LP04 refuses a run without a dialogue row", () => {
    expect(() => lip.lipsyncTimeline({ grid: GRID10, dialogues: [], syncMode: "loop" })).toThrow();
  });
});

// 125 frames of 1/25 s: V = 5 s = 125 frames.
const GRID25: PlanGrid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125, realFrameCount: 125 };

describe("the used source range in grid frames (restore DD lipsyncUsedSourceRange row; execution design §9.3)", () => {
  it.each([
    ["cut_off ends at the result's frames", { duration: 3, videoDuration: 5, syncMode: "cut_off" }, [], 75],
    ["silence ends at V", { duration: 7, videoDuration: 5, syncMode: "silence" }, [], 125],
    ["loop ends at V", { duration: 7, videoDuration: 5, syncMode: "loop" }, [], 125],
    ["bounce ends at V", { duration: 7, videoDuration: 5, syncMode: "bounce" }, [], 125],
    ["remap ends at V", { duration: 3, videoDuration: 5, syncMode: "remap" }, [], 125],
    ["an anchor inside the range leaves it", { duration: 3, videoDuration: 5, syncMode: "cut_off" }, [25], 75],
    ["an anchor on the last frame of the range leaves it", { duration: 3, videoDuration: 5, syncMode: "cut_off" }, [74], 75],
    ["an anchor exactly at the end extends it to the anchor's frame", { duration: 3, videoDuration: 5, syncMode: "cut_off" }, [75], 76],
    ["an anchor after the end extends it to the anchor's frame", { duration: 3, videoDuration: 5, syncMode: "cut_off" }, [100], 101],
    ["the latest anchor wins", { duration: 3, videoDuration: 5, syncMode: "cut_off" }, [88, 105], 106],
  ] as const)("UR01 %s", (_name, timeline, anchors, end) => {
    expect(lip.lipsyncUsedSourceRange(timeline, GRID25, anchors)).toEqual({ start: 0, end });
  });

  it("UR02 a grid's held tail frames are never part of the range", () => {
    const padded: PlanGrid = { ...GRID25, frameCount: 140 };
    for (const syncMode of ["silence", "loop", "bounce", "remap"] as const) {
      expect(lip.lipsyncUsedSourceRange({ duration: 7, videoDuration: 5, syncMode }, padded, [])).toEqual({ start: 0, end: 125 });
    }
  });

  // §9.3: preparation, tracking and the face search cover exactly the range, so it holds every source frame the result shows
  // and every referenced anchor, and never passes the real picture unless an anchor does.
  it("UR03 the range covers every frame the result shows and every anchor (property)", () => {
    const clocks = [[25, 1], [30000, 1001], [24000, 1001], [600, 20]] as const;
    fc.assert(fc.property(
      fc.constantFrom(...clocks), fc.integer({ min: 1, max: 200 }), fc.constantFrom<Mode>("cut_off", "silence", "loop", "bounce", "remap"),
      fc.array(fc.record({ start: fc.integer({ min: 0, max: 400 }), length: fc.integer({ min: 1, max: 400 }) }), { minLength: 1, maxLength: 4 }),
      fc.array(fc.integer({ min: 0, max: 199 }), { maxLength: 3 }),
      ([numerator, denominator], frames, syncMode, spans, anchorPicks) => {
        const grid: PlanGrid = { fps: { numerator, denominator }, frameCount: frames, realFrameCount: frames };
        // Row times in eighths of a second.
        const dialogues = spans.map((span, at): Dialogue => ({
          dialogueId: `60000000-0000-4000-8000-${String(at + 1).padStart(12, "0")}`, personId: "person-1",
          audioInputId: "40000000-0000-4000-8000-000000000001", startTime: span.start / 8, duration: span.length / 8,
        }));
        const timeline = lip.lipsyncTimeline({ grid, dialogues, syncMode });
        const anchors = anchorPicks.map((pick) => pick % frames);
        const { start, end } = lip.lipsyncUsedSourceRange(timeline, grid, anchors);
        expect(start).toBe(0);
        const shown = lip.lipsyncResultSourceFrames(timeline, { fps: grid.fps, frameCount: frames });
        expect(Math.max(...shown)).toBeLessThan(end);
        for (const anchor of anchors) expect(anchor).toBeLessThan(end);
        expect(end).toBeLessThanOrEqual(Math.max(frames, ...anchors.map((anchor) => anchor + 1)));
      },
    ), { numRuns: 300 });
  });
});

// Execution design §9.2, §9.3 (restored unchanged): `lipsyncSourceTickAt` maps a result tick to the source tick per mode in
// whole ticks of the source's clock; s lies in [0, V], s = V meaning the last frame; `lipsyncSourceFrameAt(timeline, grid, k)`
// is the grid frame covering result frame k's s.
// 50 frames of 1/10 s: V = 50 ticks, last frame 49; result frame k is tick k.
const TABLE = { fps: { numerator: 10, denominator: 1 }, frameCount: 50 };

describe("the source mapping of a frozen timeline (execution design §9.2)", () => {
  it.each([
    ["cut_off", 5, [[15, 15, false], [49, 49, false]]],
    ["silence", 7, [[15, 15, false], [49, 49, false]]],
    ["loop", 7, [[15, 15, false], [65, 15, false]]],
    ["bounce", 7, [[15, 15, false], [60, 40, true]]],
    ["remap", 7, [[35, 25, false], [14, 10, false]]],
  ] as const)("LS01 %s maps a result tick to a source tick", (syncMode, duration, points) => {
    const timeline = { duration, videoDuration: 5, syncMode };
    for (const [t, tick, reverse] of points) expect(lip.lipsyncSourceTickAt(timeline, 10, t)).toEqual({ tick, reverse });
  });

  it.each([
    ["cut_off at the start and at its end", "cut_off", 5, [[0, 0], [50, 50]]],
    ["silence at the video end and through the held tail", "silence", 7, [[50, 50], [60, 50], [70, 50]]],
    ["loop at the period boundary restarts at 0", "loop", 7, [[0, 0], [50, 0], [70, 20]]],
    ["bounce at V is the last frame and at 2V back at 0", "bounce", 12, [[0, 0], [50, 50], [75, 25], [100, 0], [120, 20]]],
    ["remap at its end reaches V", "remap", 7, [[0, 0], [70, 50]]],
  ] as const)("LS01 boundary: %s", (_name, syncMode, duration, points) => {
    const timeline = { duration, videoDuration: 5, syncMode };
    for (const [t, tick] of points) expect(lip.lipsyncSourceTickAt(timeline, 10, t).tick).toBe(tick);
  });

  it.each([
    ["cut_off inside and at its end", "cut_off", 5, [[12, 12], [50, 49]]],
    ["silence through the held tail", "silence", 7, [[49, 49], [50, 49], [70, 49]]],
    ["loop just before and at the period boundary", "loop", 7, [[49, 49], [50, 0], [62, 12]]],
    ["bounce at V and at 2V", "bounce", 12, [[50, 49], [100, 0], [63, 37]]],
    ["remap inside and at its end", "remap", 7, [[35, 25], [70, 49]]],
  ] as const)("LS02 the covering source frame: %s", (_name, syncMode, duration, points) => {
    const timeline = { duration, videoDuration: 5, syncMode };
    for (const [k, frame] of points) expect(lip.lipsyncSourceFrameAt(timeline, TABLE, k)).toBe(frame);
  });
});

// §13.2 第 1 行, restore DD lipsync-plan re-export row: the per-person failure reason and its retry rule are retired.
describe("the retired per-person failure reason", () => {
  it("LP05 is not exported", () => {
    expect(["lipsyncFailureReasonSchema", "lipsyncFailureRetryable"].filter((key) => key in miniTools)).toEqual([]);
    expect(["lipsyncTimeline", "lipsyncUsedSourceRange", "lipsyncMonotonicSegments", "lipsyncSourceFrameAt"].filter((key) => !(key in miniTools))).toEqual([]);
  });
});
