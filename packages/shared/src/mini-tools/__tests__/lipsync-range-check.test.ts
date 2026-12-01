// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.3 时长上下限 row, §13.4 受理与报价 row, §11.5 厂商输入限制 row: the panel and lip-sync
 * admission refuse a draft by one shared check, as `eraseRangeCheck` does for erase (tracking-clips.ts), so they cannot
 * disagree.
 *
 * Contract of `lipsyncRangeCheck(grid, dialogues, syncMode, anchor, generator, tracker)`, exported from
 * `@breatic/shared/mini-tools`:
 * - `grid` is `{ fps, frameCount, realFrameCount }`; `dialogues` are execution dialogue rows with durations; `anchor` is
 *   `{ frameIndex }`; `generator` and `tracker` are `{ minSeconds, maxSeconds: number | null }` as `modelSecondsRange` and
 *   the panel's model list give them.
 * - It returns `{ timeline, usedRange, refusal }`: `timeline` is `lipsyncTimeline({ grid, dialogues, syncMode })` and
 *   `usedRange` is `lipsyncUsedSourceRange(timeline, grid, [anchor.frameIndex])`.
 * - `refusal` is checked in this order: `"unavailable"` when either model's range has no longest length; `"duration"`
 *   when the timeline's duration lies outside the generator's seconds; `"tracking"` when the used range's seconds
 *   (`usedRange.end · fps.denominator / fps.numerator`) lie outside the tracker's; else `null`. Both ends are inclusive.
 * - It throws `RangeError` when the anchor lies outside the grid, and whatever `lipsyncTimeline` throws for rows that do
 *   not fit; both callers already treat those as an unmeasurable or foreign draft.
 *
 * Why a missing longest length refuses ("unavailable") rather than meaning "no upper bound": §11.5 makes each model's
 * provider `rejects` the only source of its seconds, and §13.3 gives every lip-sync model a longest length (the page's
 * rejection, the measured or truncation length, else 300 s) and SAM3 ≤ 600 s. A model with no longest length is a
 * binding the deployment left incomplete; admission answers it 503 (planned-lipsync-admission LR02), so the panel must
 * refuse it too instead of letting Run reach that 503 (the panel's current `inSeconds` passes a null maximum).
 *
 * Read from the mini-tools entry by name so this compiles before the function exists.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Mode = "cut_off" | "silence" | "loop" | "bounce" | "remap";
type Fps = { numerator: number; denominator: number };
type PlanGrid = { fps: Fps; frameCount: number; realFrameCount: number };
type Dialogue = { dialogueId: string; personId: string; audioInputId: string; startTime: number; duration: number };
type Timeline = { duration: number; videoDuration: number; syncMode: Mode };
type Range = { minSeconds: number; maxSeconds: number | null };
type Check = { timeline: Timeline; usedRange: { start: 0; end: number }; refusal: "unavailable" | "duration" | "tracking" | null };
const lip = miniTools as unknown as {
  lipsyncTimeline: (input: { grid: PlanGrid; dialogues: readonly Dialogue[]; syncMode: Mode }) => Timeline;
  lipsyncUsedSourceRange: (timeline: Timeline, grid: PlanGrid, anchorFrames: readonly number[]) => { start: 0; end: number };
  lipsyncRangeCheck?: (grid: PlanGrid, dialogues: readonly Dialogue[], syncMode: Mode, anchor: { frameIndex: number }, generator: Range, tracker: Range) => Check;
};

/**
 * The shared check, failing the case while it is not exported.
 * @returns It.
 */
function check(): NonNullable<typeof lip.lipsyncRangeCheck> {
  expect(lip.lipsyncRangeCheck, "lipsyncRangeCheck is exported from @breatic/shared/mini-tools").toBeTypeOf("function");
  return lip.lipsyncRangeCheck!;
}

/**
 * One dialogue row starting at 0.
 * @param duration - Its audio length in seconds.
 * @returns The row.
 */
const spoken = (duration: number): Dialogue => ({ dialogueId: "60000000-0000-4000-8000-000000000001", personId: "person-1", audioInputId: "40000000-0000-4000-8000-000000000001", startTime: 0, duration });
// 50 frames of 1/25 s: V = 2 s.
const GRID: PlanGrid = { fps: { numerator: 25, denominator: 1 }, frameCount: 50, realFrameCount: 50 };
const ORIGIN = { frameIndex: 0 };
const WIDE: Range = { minSeconds: 0.5, maxSeconds: 600 };

describe("lipsyncRangeCheck: the one lip-sync range check of the panel and admission (§13.3, §13.4, §11.5)", () => {
  it("LC01 returns the shared timeline and used range with no refusal when both fit", () => {
    const rows = [spoken(4)];
    const result = check()(GRID, rows, "silence", ORIGIN, { minSeconds: 1, maxSeconds: 5 }, WIDE);
    const timeline = lip.lipsyncTimeline({ grid: GRID, dialogues: rows, syncMode: "silence" });
    expect(result).toEqual({ timeline, usedRange: lip.lipsyncUsedSourceRange(timeline, GRID, [0]), refusal: null });
  });

  it.each([
    ["longer than the generator's longest", 6, "duration"],
    ["exactly the generator's longest", 5, null],
    ["shorter than the generator's shortest", 0.5, "duration"],
    ["exactly the generator's shortest", 1, null],
  ] as const)("LC02 a cut_off or silence result %s", (_name, seconds, refusal) => {
    const mode: Mode = seconds <= 2 ? "cut_off" : "silence";
    expect(check()(GRID, [spoken(seconds)], mode, ORIGIN, { minSeconds: 1, maxSeconds: 5 }, WIDE).refusal).toBe(refusal);
  });

  it("LC03 judges the used range on the tracker's seconds, an anchor past the result included", () => {
    const tracker: Range = { minSeconds: 0.5, maxSeconds: 1.5 };
    const generator: Range = { minSeconds: 0.5, maxSeconds: 5 };
    // silence uses all of V (2 s): over 1.5 s.
    expect(check()(GRID, [spoken(4)], "silence", ORIGIN, generator, tracker).refusal).toBe("tracking");
    // cut_off with 1 s of dialogue uses 25 frames (1 s).
    expect(check()(GRID, [spoken(1)], "cut_off", ORIGIN, generator, tracker)).toMatchObject({ usedRange: { start: 0, end: 25 }, refusal: null });
    // An anchor on frame 45 stretches the used range to 46 frames (1.84 s).
    expect(check()(GRID, [spoken(1)], "cut_off", { frameIndex: 45 }, generator, tracker)).toMatchObject({ usedRange: { start: 0, end: 46 }, refusal: "tracking" });
    // Below the tracker's shortest.
    expect(check()(GRID, [spoken(1)], "cut_off", ORIGIN, generator, { minSeconds: 3, maxSeconds: 600 }).refusal).toBe("tracking");
  });

  it("LC04 names the duration before the tracking when both lie outside", () => {
    expect(check()(GRID, [spoken(4)], "silence", ORIGIN, { minSeconds: 0.5, maxSeconds: 3 }, { minSeconds: 0.5, maxSeconds: 1.5 }).refusal).toBe("duration");
  });

  it("LC05 refuses as unavailable when either model's range states no longest length, before judging any seconds", () => {
    expect(check()(GRID, [spoken(4)], "silence", ORIGIN, { minSeconds: 1, maxSeconds: null }, WIDE).refusal).toBe("unavailable");
    expect(check()(GRID, [spoken(4)], "silence", ORIGIN, { minSeconds: 1, maxSeconds: 5 }, { minSeconds: 0.5, maxSeconds: null }).refusal).toBe("unavailable");
    // A result below the generator's shortest still answers unavailable, as admission answers 503 first.
    expect(check()(GRID, [spoken(0.2)], "cut_off", ORIGIN, { minSeconds: 1, maxSeconds: null }, WIDE).refusal).toBe("unavailable");
  });

  it("LC06 throws a RangeError for an anchor outside the grid", () => {
    expect(() => check()(GRID, [spoken(1)], "cut_off", { frameIndex: 50 }, WIDE, WIDE)).toThrow(RangeError);
  });

  it("LC07 for any draft, the refusal is the one the timeline, the used range and the two ranges give (fast-check)", () => {
    const rangeCheck = check();
    const seconds = fc.integer({ min: 1, max: 40 }).map((tenths) => tenths / 10);
    fc.assert(fc.property(
      fc.constantFrom<Fps>({ numerator: 25, denominator: 1 }, { numerator: 30000, denominator: 1001 }, { numerator: 24, denominator: 1 }),
      fc.integer({ min: 1, max: 120 }), fc.integer({ min: 0, max: 4 }), fc.constantFrom<Mode>("cut_off", "silence", "loop", "bounce", "remap"),
      fc.integer({ min: 1, max: 60 }), fc.integer({ min: 0, max: 1000 }), seconds, seconds, seconds, seconds,
      (fps, realFrameCount, holdFrames, syncMode, dialogueTenths, anchorShare, genMin, genSpan, trackMin, trackSpan) => {
        const grid: PlanGrid = { fps, frameCount: realFrameCount + holdFrames, realFrameCount };
        const rows = [spoken(dialogueTenths / 10)];
        const anchor = { frameIndex: Math.min(grid.frameCount - 1, Math.floor((anchorShare / 1000) * grid.frameCount)) };
        const generator = { minSeconds: genMin, maxSeconds: genMin + genSpan };
        const tracker = { minSeconds: trackMin, maxSeconds: trackMin + trackSpan };
        const timeline = lip.lipsyncTimeline({ grid, dialogues: rows, syncMode });
        const usedRange = lip.lipsyncUsedSourceRange(timeline, grid, [anchor.frameIndex]);
        const used = (usedRange.end * fps.denominator) / fps.numerator;
        const inside = (value: number, range: { minSeconds: number; maxSeconds: number }): boolean => value >= range.minSeconds && value <= range.maxSeconds;
        const refusal = !inside(timeline.duration, generator) ? "duration" : !inside(used, tracker) ? "tracking" : null;
        expect(rangeCheck(grid, rows, syncMode, anchor, generator, tracker)).toEqual({ timeline, usedRange, refusal });
      },
    ), { seed: 204717, numRuns: 300 });
  });
});
