// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 (execution design §13.5 分块与作业 row; frames-split §5.4 切块, 派发 and 上限 rows): restored as they were from
 * the deleted `video-encode-plan-transition-chunks.test.ts` (TC01–TC04), the transition cases of
 * `video-encode-plan-stage-jobs.test.ts` (SJ05, SJ08) and the `run-window` job identity of `video-encode-plan.test.ts`.
 *
 * - `planTransitionChunks(timeline, { targetSeconds, frameSeconds })` takes the frame-grid timeline `planVideoTimeline`
 *   returns and answers `{ encode, window }` frame windows on the output grid: the window chunks partition the overlap
 *   window, the encode chunks partition the rest of [0, frameCount), and no chunk's cost exceeds `targetSeconds`; a Cut has
 *   no window chunks. Every frame here costs one second, so a target of n seconds is n frames.
 * - The frozen `TransitionExecutionLayout` `{ encode, window }` counts as one encode stage (encode plus window chunks) and
 *   one stitch in `plannedStageJobs`.
 * - A window chunk's container job is `<taskId>:out:<output>:win:<chunk>:a<attempt>` (`run-window`).
 * - inner#2047 (execution design §13.8 "4K window chunk on-disk size; beyond the GL class disk, cut smaller"): the budget takes
 *   an optional `maxWindowFrames`, a positive integer, the most output frames one window chunk may hold because the GL
 *   container writes each window frame to disk three times as raw RGBA (both clips and the render). Admission passes
 *   `floor(lipsyncRawDiskBytes(gl.disk_gb, encoding.raw_disk_share) / (3 · width · height · 4))` of the output profile and
 *   refuses the run itself (400) when that is 0. Window chunks then hold at most that many frames as well as staying within
 *   the share, still the fewest chunks both bounds allow; encode chunks are not bounded by it; a `maxWindowFrames` that is
 *   not a positive integer throws a `RangeError`.
 *
 * Read from the mini-tools entry by name so this compiles before the functions exist.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Rational = { numerator: number; denominator: number };
type FrameWindow = { start: number; end: number };
interface PlannedClip { clipId: string; inputId: string; startFrame: number; frameCount: number; inFrame: number; outFrame: number }
interface FrameTimeline { fps: Rational; frameCount: number; clips: PlannedClip[]; window: { startFrame: number; frameCount: number; kind: "fade" | "wipeLeft" | "wipeRight" } | null }
interface ChunkApi {
  planTransitionChunks: (timeline: FrameTimeline, budget: { targetSeconds: number; frameSeconds: (frame: number, window: boolean) => number; maxWindowFrames?: number }) => { encode: FrameWindow[]; window: FrameWindow[] };
  plannedStageJobs: (layout: unknown) => { stage: string; jobs: number }[];
  videoContainerJobId: (spec: unknown) => string;
}
const api = miniTools as unknown as ChunkApi;
const w = (start: number, end: number): FrameWindow => ({ start, end });
/**
 * A budget of n one-second frames.
 * @param count - The largest chunk in frames.
 * @returns The budget.
 */
const frames = (count: number): { targetSeconds: number; frameSeconds: () => number } => ({ targetSeconds: count, frameSeconds: () => 1 });

/**
 * A frame-grid timeline of two clips with an optional overlap window.
 * @param first - The first clip's frame count.
 * @param second - The second clip's frame count.
 * @param overlap - The window's frame count, 0 for a Cut.
 * @returns The timeline.
 */
function timeline(first: number, second: number, overlap: number): FrameTimeline {
  const start = first - overlap;
  return {
    fps: { numerator: 30, denominator: 1 }, frameCount: start + second,
    window: overlap === 0 ? null : { startFrame: start, frameCount: overlap, kind: "fade" },
    clips: [
      { clipId: "30000000-0000-4000-8000-000000000001", inputId: "40000000-0000-4000-8000-000000000001", startFrame: 0, frameCount: first, inFrame: 30, outFrame: 30 + first },
      { clipId: "30000000-0000-4000-8000-000000000002", inputId: "40000000-0000-4000-8000-000000000002", startFrame: overlap === 0 ? first : start, frameCount: second, inFrame: 60, outFrame: 60 + second },
    ],
  };
}

/**
 * Whether windows run end to end over [from, to) in order, each non-empty and within the target.
 * @param windows - The windows.
 * @param from - The first frame.
 * @param to - The end frame.
 * @param target - The largest chunk.
 * @returns Whether they partition the range.
 */
function partitions(windows: readonly FrameWindow[], from: number, to: number, target: number): boolean {
  let cursor = from;
  for (const chunk of windows) {
    if (chunk.start !== cursor || chunk.end <= chunk.start || chunk.end - chunk.start > target) return false;
    cursor = chunk.end;
  }
  return cursor === to;
}

describe("transition chunks on the output frame grid (§13.5; frames-split §5.4)", () => {
  it("TC01 a fade: the window chunks cover the window, the encode chunks the frames before and after it", () => {
    const plan = api.planTransitionChunks(timeline(90, 120, 15), frames(50));
    expect(partitions(plan.window, 75, 90, 50)).toBe(true);
    expect(partitions(plan.encode.filter((chunk) => chunk.end <= 75), 0, 75, 50)).toBe(true);
    expect(partitions(plan.encode.filter((chunk) => chunk.start >= 90), 90, 195, 50)).toBe(true);
    expect(plan.encode.every((chunk) => chunk.end <= 75 || chunk.start >= 90)).toBe(true);
  });

  it("TC02 a window longer than the target is split into several window chunks", () => {
    const plan = api.planTransitionChunks(timeline(90, 120, 40), frames(16));
    expect(plan.window.length).toBeGreaterThanOrEqual(3);
    expect(partitions(plan.window, 50, 90, 16)).toBe(true);
  });

  it("TC03 a Cut has no window chunks and the encode chunks cover the whole timeline", () => {
    const plan = api.planTransitionChunks(timeline(90, 120, 0), frames(50));
    expect(plan.window).toEqual([]);
    expect(partitions(plan.encode, 0, 210, 50)).toBe(true);
  });

  it("TC04 for any timeline and target, window and encode chunks together partition [0, frameCount)", () => {
    fc.assert(fc.property(fc.integer({ min: 2, max: 400 }), fc.integer({ min: 2, max: 400 }), fc.double({ min: 0, max: 0.5, noNaN: true }), fc.integer({ min: 1, max: 120 }),
      (first, second, share, target) => {
        const overlap = Math.floor(Math.min(first, second) * share);
        const plan = api.planTransitionChunks(timeline(first, second, overlap), frames(target));
        const all = [...plan.encode, ...plan.window].sort((a, b) => a.start - b.start);
        expect(partitions(all, 0, first - overlap + second, target)).toBe(true);
        if (overlap === 0) expect(plan.window).toEqual([]);
        else expect(partitions(plan.window, first - overlap, first, target)).toBe(true);
      }), { seed: 204721, numRuns: 200 });
  });
});

describe("window chunks fit the GL container's disk (§13.8; frames-split §5.4 chunking row)", () => {
  it("TC05 a window the share keeps whole is cut into chunks of at most maxWindowFrames, the encode chunks unchanged", () => {
    const plain = api.planTransitionChunks(timeline(90, 120, 40), frames(1000));
    const bounded = api.planTransitionChunks(timeline(90, 120, 40), { ...frames(1000), maxWindowFrames: 16 });
    expect(plain.window).toEqual([w(50, 90)]);
    expect(bounded.window).toHaveLength(3);
    expect(partitions(bounded.window, 50, 90, 16)).toBe(true);
    expect(bounded.encode).toEqual(plain.encode);
  });

  it("TC06 for any window, share and disk bound, window chunks are the fewest that fit both and partition the window", () => {
    fc.assert(fc.property(fc.integer({ min: 2, max: 400 }), fc.integer({ min: 2, max: 400 }), fc.double({ min: 0.01, max: 0.5, noNaN: true }), fc.integer({ min: 1, max: 120 }), fc.integer({ min: 1, max: 120 }),
      (first, second, share, target, maxWindowFrames) => {
        const overlap = Math.max(1, Math.floor(Math.min(first, second) * share));
        const plan = api.planTransitionChunks(timeline(first, second, overlap), { ...frames(target), maxWindowFrames });
        const bound = Math.min(target, maxWindowFrames);
        expect(partitions(plan.window, first - overlap, first, bound)).toBe(true);
        expect(plan.window).toHaveLength(Math.ceil(overlap / bound));
        expect(partitions(plan.encode.filter((chunk) => chunk.end <= first - overlap), 0, first - overlap, target)).toBe(true);
      }), { seed: 204707, numRuns: 200 });
  });

  it("TC08 a window whose frames cost unevenly still holds at most maxWindowFrames frames per chunk", () => {
    // Window [96, 100): frame 96 costs far more than the share, so the even cost split leaves the other three frames together.
    const plan = api.planTransitionChunks(timeline(100, 50, 4), { targetSeconds: 1000, frameSeconds: (frame) => (frame === 96 ? 100 : 1), maxWindowFrames: 1 });
    expect(plan.window).toEqual([w(96, 97), w(97, 98), w(98, 99), w(99, 100)]);
  });

  it("TC07 refuses a maxWindowFrames that is not a positive integer", () => {
    for (const maxWindowFrames of [0, -1, 1.5, Number.NaN]) {
      expect(() => api.planTransitionChunks(timeline(90, 120, 40), { ...frames(50), maxWindowFrames })).toThrow(RangeError);
    }
  });
});

describe("stage job counts of a transition layout (frames-split §5.4 上限 row)", () => {
  it("SJ05 transitions: encode is the encode chunks plus the window chunks, then one stitch", () => {
    expect(api.plannedStageJobs({ encode: [w(0, 48), w(60, 120)], window: [w(48, 60)] })).toEqual([{ stage: "encode", jobs: 3 }, { stage: "stitch", jobs: 1 }]);
  });

  // frames-split §5.4 派发 row: a Cut has no overlap window, so no transition_window job is sent.
  it("SJ08 transitions with a Cut: no window chunks, so encode counts only the encode chunks", () => {
    expect(api.plannedStageJobs({ encode: [w(0, 48), w(48, 120)], window: [] })).toEqual([{ stage: "encode", jobs: 2 }, { stage: "stitch", jobs: 1 }]);
  });
});

describe("the window chunk's container job identity (frames-split §5.4 job identity)", () => {
  const task = "70000000-0000-4000-8000-000000000001";

  it.each([
    [{ kind: "run-window", taskId: task, output: 0, chunk: 0, attempt: 1 }, `${task}:out:0:win:0:a1`],
    [{ kind: "run-window", taskId: task, output: 0, chunk: 4, attempt: 3 }, `${task}:out:0:win:4:a3`],
  ] as const)("JW01 %o is %s", (spec, id) => {
    expect(api.videoContainerJobId(spec)).toBe(id);
  });

  it("JW02 a window chunk never shares an id with the encode chunk of the same numbers", () => {
    const window = api.videoContainerJobId({ kind: "run-window", taskId: task, output: 0, chunk: 2, attempt: 1 });
    expect(window).toBe(`${task}:out:0:win:2:a1`);
    expect(window).not.toBe(api.videoContainerJobId({ kind: "run-chunk", taskId: task, output: 0, chunk: 2, attempt: 1 }));
  });
});
