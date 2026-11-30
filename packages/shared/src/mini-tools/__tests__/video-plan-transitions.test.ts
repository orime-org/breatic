// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 (execution design §13.5 入点与出点, 类型与时长, 预览 rows; §13.8 shared row; frames-split §7.16, §7.17): the
 * two-clip transition timeline on the output frame grid, restored from the deleted `video-plan.test.ts` (TG01–TG03, the
 * placement cases) and moved onto each clip's own grid.
 *
 * - A draft clip's `in`/`out` are frame numbers on that clip's own grid; the transition length is seconds.
 * - `planVideoTimeline(clips, rates)` takes each input's grid rate by input id. The output grid is the first clip's; the
 *   first clip's in/out are output frames as they are; the second clip keeps its own-grid `inFrame`/`outFrame` and covers
 *   `frameCount` output frames, each output frame k showing the grid frame that covers its moment (§7.16).
 * - `clipFrameOnOutput(clip, k, outputFps)` is that one shared conversion: `inFrame + floor((k − startFrame) · clipFps / outputFps)`,
 *   the same formula as the container's `clipOnOutput`; the preview's trim uses it to turn a pointer offset into the clip's
 *   own grid frame.
 * - `transitionProgress(window, k)` is `(k − startFrame) ÷ frameCount`, shared by the container and the preview.
 * - The transition length is rounded to the current first clip's output grid at planning: the nearest frame, a tie going
 *   down, at least one frame (§97 D15-3).
 *
 * Read from the mini-tools entry by name so this compiles before the functions exist.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Rational = { numerator: number; denominator: number };
type Kind = "cut" | "fade" | "wipeLeft" | "wipeRight";
/** A draft clip: in and out are frames on the clip's own grid, the transition length is seconds. */
interface Clip { clipId: string; inputId: string; in: number; out: number; transition: { kind: Kind; duration: number } }
interface PlannedClip { clipId: string; inputId: string; startFrame: number; frameCount: number; inFrame: number; outFrame: number }
interface FrameTimeline { fps: Rational; frameCount: number; clips: PlannedClip[]; window: { startFrame: number; frameCount: number; kind: Exclude<Kind, "cut"> } | null }
type Rates = Readonly<Record<string, Rational>>;
interface PlanApi {
  planVideoTimeline: (clips: readonly Clip[], rates: Rates) => FrameTimeline;
  clipFrameOnOutput: (clip: { startFrame: number; inFrame: number; fps: Rational }, k: number, outputFps: Rational) => number;
  transitionProgress: (window: { startFrame: number; frameCount: number }, k: number) => number;
  timelineClipLacksOutputFrame: (clip: Pick<Clip, "in" | "out">, clipFps: Rational, outputFps: Rational) => boolean;
}

const api = miniTools as unknown as PlanApi;
const fps = (numerator: number, denominator = 1): Rational => ({ numerator, denominator });
const A = "40000000-0000-4000-8000-000000000001";
const B = "40000000-0000-4000-8000-000000000002";
const FPS24 = fps(24);
const FPS30 = fps(30);
const NTSC = fps(30000, 1001);
/**
 * The nearest whole frame, a tie going down (§97 D15-3).
 * @param frames - A frame position.
 * @returns The rounded frame.
 */
const nearest = (frames: number): number => Math.ceil(frames - 0.5);
/**
 * Rates for the two inputs.
 * @param a - Input A's grid rate.
 * @param b - Input B's grid rate.
 * @returns The rates by input id.
 */
const rates = (a: Rational, b: Rational = a): Rates => ({ [A]: a, [B]: b });

// On a 30 fps grid: A's frames 30–120 (1 s to 4 s), B's frames 60–180 (2 s to 6 s), a 0.5 s fade.
const clips: Clip[] = [
  { clipId: "30000000-0000-4000-8000-000000000001", inputId: A, in: 30, out: 120, transition: { kind: "fade", duration: 0.5 } },
  { clipId: "30000000-0000-4000-8000-000000000002", inputId: B, in: 60, out: 180, transition: { kind: "cut", duration: 0 } },
];

describe("the transition timeline on the output frame grid (§13.5; frames-split §7.17)", () => {
  it("places the second trimmed clip at the shared overlap boundary", () => {
    expect(api.planVideoTimeline(clips, rates(FPS30))).toEqual({ fps: FPS30, frameCount: 195, window: { startFrame: 75, frameCount: 15, kind: "fade" }, clips: [
      { clipId: clips[0]!.clipId, inputId: A, startFrame: 0, frameCount: 90, inFrame: 30, outFrame: 120 },
      { clipId: clips[1]!.clipId, inputId: B, startFrame: 75, frameCount: 120, inFrame: 60, outFrame: 180 },
    ] });
  });

  it("keeps source identity independent for repeated uses of one input", () => {
    const repeated = [clips[0]!, { ...clips[1]!, inputId: A }];
    const plan = api.planVideoTimeline(repeated, rates(FPS30));
    expect(plan.clips.map((clip) => [clip.clipId, clip.inputId, clip.inFrame, clip.outFrame, clip.startFrame])).toEqual([
      [clips[0]!.clipId, A, 30, 120, 0],
      [clips[1]!.clipId, A, 60, 180, 75],
    ]);
    expect(plan.frameCount).toBe(195);
  });

  it("preserves the draft clips while deriving the timeline", () => {
    const before = structuredClone(clips);
    api.planVideoTimeline(clips, rates(FPS30));
    expect(clips).toEqual(before);
  });

  it.each([
    ["a fractional in-point", { in: 30.5 }],
    ["an out-point at the in-point", { out: 30 }],
    ["an out-point beyond whole safe frames", { out: Number.MAX_VALUE }],
  ])("refuses %s, since in and out are grid frame numbers", (_name, change) => {
    expect(api.planVideoTimeline).toBeTypeOf("function");
    expect(() => api.planVideoTimeline([{ ...clips[0]!, ...change }, clips[1]!], rates(FPS30))).toThrow();
  });

  it("refuses a timeline without the rate of a clip's input", () => {
    expect(api.planVideoTimeline).toBeTypeOf("function");
    expect(() => api.planVideoTimeline(clips, { [A]: FPS30 })).toThrow();
  });

  // §97 D15-3: the transition length in seconds rounds to the nearest output frame, a tie going down, and lasts at least one
  // frame; the window starts at the first clip's end minus its frames, where the second clip starts.
  it.each([
    ["a 0.1 s fade at 24 fps is 2.4 frames, so 2", { in: 0, out: 48, transition: { kind: "fade" as const, duration: 0.1 } }, 2],
    ["a 0.0625 s wipe at 24 fps is a 1.5-frame tie, so 1", { in: 0, out: 48, transition: { kind: "wipeLeft" as const, duration: 0.0625 } }, 1],
    ["a 0.01 s wipe is at least one frame", { in: 0, out: 48, transition: { kind: "wipeRight" as const, duration: 0.01 } }, 1],
    ["a 0.25 s fade from frame 1 to 49 is 6 frames", { in: 1, out: 49, transition: { kind: "fade" as const, duration: 0.25 } }, 6],
    ["a 0.25 s fade from frame 1 to 25 is 6 frames", { in: 1, out: 25, transition: { kind: "fade" as const, duration: 0.25 } }, 6],
  ])("TG01 %s", (_name, first, windowFrames) => {
    const plan = api.planVideoTimeline([{ ...clips[0]!, ...first }, { ...clips[1]!, in: 0, out: 48 }], rates(FPS24));
    const length = first.out - first.in;
    expect(plan.clips[0]).toEqual({ clipId: clips[0]!.clipId, inputId: A, startFrame: 0, frameCount: length, inFrame: first.in, outFrame: first.out });
    expect(plan.window).toEqual({ startFrame: length - windowFrames, frameCount: windowFrames, kind: first.transition.kind });
    expect(plan.clips[1]).toMatchObject({ startFrame: length - windowFrames, inFrame: 0, outFrame: 48, frameCount: 48 });
    expect(plan.frameCount).toBe(length - windowFrames + 48);
  });

  it("TG02 a Cut has no window and the second clip starts where the first ends", () => {
    const plan = api.planVideoTimeline([{ ...clips[0]!, transition: { kind: "cut", duration: 0 } }, clips[1]!], rates(FPS30));
    expect(plan.window).toBeNull();
    expect(plan.clips.map((clip) => clip.startFrame)).toEqual([0, 90]);
    expect(plan.frameCount).toBe(210);
  });

  it("refuses a window longer than a clip", () => {
    expect(() => api.planVideoTimeline([{ ...clips[0]!, in: 0, out: 10, transition: { kind: "fade", duration: 1 } }, clips[1]!], rates(FPS30))).toThrow(RangeError);
  });
});

// §13.5 入点与出点 row (the restore DD's known correction): the old planner read both in-points as output frames while the
// container read them as each clip's own grid frames, so a second clip at another rate with a non-zero in-point started on
// the wrong picture and sound. The output grid is the first clip's; the second keeps its own-grid in-point.
describe("a second clip at another rate with a non-zero in-point (§13.5, §13.8)", () => {
  // A 30 fps first clip, frames 30–120 with a 0.5 s fade; a 24 fps second clip, frames 48–144 (2 s to 6 s, so 120 output frames).
  const mixed: Clip[] = [clips[0]!, { ...clips[1]!, in: 48, out: 144 }];

  it("TG04 keeps the second clip's in-point on its own grid and counts its output frames on the first clip's grid", () => {
    expect(api.planVideoTimeline(mixed, rates(FPS30, FPS24))).toEqual({ fps: FPS30, frameCount: 195, window: { startFrame: 75, frameCount: 15, kind: "fade" }, clips: [
      { clipId: clips[0]!.clipId, inputId: A, startFrame: 0, frameCount: 90, inFrame: 30, outFrame: 120 },
      { clipId: clips[1]!.clipId, inputId: B, startFrame: 75, frameCount: 120, inFrame: 48, outFrame: 144 },
    ] });
  });

  it("TG05 a 29.97 fps second clip from frame 1001 to 2001 covers 1001 frames of a 30 fps output", () => {
    const plan = api.planVideoTimeline([{ ...clips[0]!, in: 0, out: 90 }, { ...clips[1]!, in: 1001, out: 2001 }], rates(FPS30, NTSC));
    expect(plan.clips[1]).toEqual({ clipId: clips[1]!.clipId, inputId: B, startFrame: 75, frameCount: 1001, inFrame: 1001, outFrame: 2001 });
    expect(plan.frameCount).toBe(75 + 1001);
  });

  it("TG06 the output frames the plan gives the second clip show exactly its trimmed frames through the shared conversion", () => {
    const plan = api.planVideoTimeline(mixed, rates(FPS30, FPS24));
    const second = { ...plan.clips[1]!, fps: FPS24 };
    const shown = Array.from({ length: second.frameCount }, (_, at) => api.clipFrameOnOutput(second, second.startFrame + at, FPS30));
    expect(shown[0]).toBe(48);
    expect(shown.at(-1)).toBe(143);
    expect(api.clipFrameOnOutput(second, second.startFrame + second.frameCount, FPS30)).toBe(144);
    expect(shown.every((frame, at) => at === 0 || frame >= shown[at - 1]!)).toBe(true);
    // The window's first output frame shows the second clip's in-point, and the first clip's last shown frame is its out − 1.
    expect(api.clipFrameOnOutput({ ...plan.clips[0]!, fps: FPS30 }, plan.window!.startFrame + plan.window!.frameCount - 1, FPS30)).toBe(119);
  });

  it("TG07 swapping the order makes the 24 fps clip's grid the output grid and keeps each clip's own in-point", () => {
    const swapped: Clip[] = [{ ...mixed[1]!, transition: { kind: "fade", duration: 0.5 } }, { ...mixed[0]!, transition: { kind: "cut", duration: 0 } }];
    expect(api.planVideoTimeline(swapped, rates(FPS30, FPS24))).toEqual({ fps: FPS24, frameCount: 156, window: { startFrame: 84, frameCount: 12, kind: "fade" }, clips: [
      { clipId: clips[1]!.clipId, inputId: B, startFrame: 0, frameCount: 96, inFrame: 48, outFrame: 144 },
      { clipId: clips[0]!.clipId, inputId: A, startFrame: 84, frameCount: 72, inFrame: 30, outFrame: 120 },
    ] });
  });

  it("TG03 every field is a whole frame count, each clip shows only its trimmed frames, for any pair of rates", () => {
    const pool = [fps(24), fps(25), fps(30), NTSC];
    fc.assert(fc.property(
      fc.constantFrom(...pool), fc.constantFrom(...pool), fc.integer({ min: 0, max: 600 }), fc.integer({ min: 10, max: 600 }),
      fc.integer({ min: 0, max: 600 }), fc.integer({ min: 10, max: 600 }), fc.double({ min: 0, max: 0.4, noNaN: true }),
      fc.constantFrom<Kind>("cut", "fade", "wipeLeft", "wipeRight"),
      (rateA, rateB, firstIn, firstLength, secondIn, secondLength, share, kind) => {
        const perA = rateA.numerator / rateA.denominator;
        const perB = rateB.numerator / rateB.denominator;
        const shorter = Math.min(firstLength / perA, secondLength / perB);
        const duration = kind === "cut" ? 0 : Math.max(shorter * share, 0.05);
        const draft: Clip[] = [
          { ...clips[0]!, in: firstIn, out: firstIn + firstLength, transition: { kind, duration } },
          { ...clips[1]!, in: secondIn, out: secondIn + secondLength },
        ];
        const plan = api.planVideoTimeline(draft, rates(rateA, rateB));
        const [a, b] = plan.clips as [PlannedClip, PlannedClip];
        const numbers = [plan.frameCount, ...plan.clips.flatMap((clip) => [clip.startFrame, clip.frameCount, clip.inFrame, clip.outFrame]), ...(plan.window ? [plan.window.startFrame, plan.window.frameCount] : [])];
        expect(numbers.every((value) => Number.isSafeInteger(value) && value >= 0)).toBe(true);
        expect(plan.fps).toEqual(rateA);
        expect(a).toMatchObject({ startFrame: 0, inFrame: firstIn, outFrame: firstIn + firstLength, frameCount: firstLength });
        expect(b).toMatchObject({ inFrame: secondIn, outFrame: secondIn + secondLength });
        // The second clip's output frames: the exact cover of its trimmed seconds on the output grid, whole.
        const cover = (secondLength * rateA.numerator * rateB.denominator) / (rateA.denominator * rateB.numerator);
        expect(b.frameCount).toBeGreaterThanOrEqual(Math.floor(cover));
        expect(b.frameCount).toBeLessThanOrEqual(Math.ceil(cover));
        const place = { ...b, fps: rateB };
        expect(api.clipFrameOnOutput(place, b.startFrame, rateA)).toBe(secondIn);
        expect(api.clipFrameOnOutput(place, b.startFrame + b.frameCount - 1, rateA)).toBeLessThan(secondIn + secondLength);
        if (kind === "cut") {
          expect(plan.window).toBeNull();
          expect(b.startFrame).toBe(a.frameCount);
        } else {
          expect(plan.window).toEqual({ startFrame: a.frameCount - plan.window!.frameCount, frameCount: Math.max(1, nearest(duration * perA)), kind });
          expect(b.startFrame).toBe(plan.window!.startFrame);
        }
        expect(plan.frameCount).toBe(b.startFrame + b.frameCount);
      },
    ), { seed: 204701, numRuns: 200 });
  });
});

// §13.5 预览 row, frames-split §7.16, §7.17: output frame k shows the clip's grid frame covering k's moment, one exact
// formula shared by planning, admission, the container and the preview's trim (a pointer offset in output frames becomes
// the clip's own grid frame; the step never sticks the way a whole-source-frame trim does when the rates differ).
describe("the shared output-to-clip frame conversion (§13.5 预览 row; frames-split §7.16)", () => {
  it("TV01 a clip on the output's own rate shows one frame per output frame from its in-point", () => {
    expect(Array.from({ length: 5 }, (_, at) => api.clipFrameOnOutput({ startFrame: 10, inFrame: 30, fps: FPS30 }, 10 + at, FPS30))).toEqual([30, 31, 32, 33, 34]);
  });

  it("TV02 a 24 fps clip on a 30 fps output advances four frames every five output frames", () => {
    expect(Array.from({ length: 10 }, (_, at) => api.clipFrameOnOutput({ startFrame: 0, inFrame: 48, fps: FPS24 }, at, FPS30))).toEqual([48, 48, 49, 50, 51, 52, 52, 53, 54, 55]);
  });

  it("TV03 a 30 fps clip on a 29.97 fps output gains one frame every thousand output frames", () => {
    const place = { startFrame: 0, inFrame: 0, fps: FPS30 };
    expect(api.clipFrameOnOutput(place, 999, NTSC)).toBe(999);
    expect(api.clipFrameOnOutput(place, 1000, NTSC)).toBe(1001);
  });

  it("TV04 a 29.97 fps clip on a 30 fps output drops one frame every thousand output frames", () => {
    const place = { startFrame: 0, inFrame: 0, fps: NTSC };
    expect(api.clipFrameOnOutput(place, 1000, FPS30)).toBe(999);
    expect(api.clipFrameOnOutput(place, 1001, FPS30)).toBe(1000);
  });

  it("TV05 is exact, non-decreasing, and moves at most ceil(clip rate / output rate) frames per output frame (property)", () => {
    const pool = [fps(24), fps(25), fps(30), NTSC, fps(60)];
    fc.assert(fc.property(fc.constantFrom(...pool), fc.constantFrom(...pool), fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 0, max: 5_000 }),
      (clipFps, outputFps, inFrame, startFrame, offset) => {
        const place = { startFrame, inFrame, fps: clipFps };
        const here = api.clipFrameOnOutput(place, startFrame + offset, outputFps);
        const next = api.clipFrameOnOutput(place, startFrame + offset + 1, outputFps);
        const exact = inFrame + Number((BigInt(offset) * BigInt(clipFps.numerator) * BigInt(outputFps.denominator)) / (BigInt(clipFps.denominator) * BigInt(outputFps.numerator)));
        expect(here).toBe(exact);
        expect(next - here).toBeGreaterThanOrEqual(0);
        expect(next - here).toBeLessThanOrEqual(Math.ceil((clipFps.numerator * outputFps.denominator) / (clipFps.denominator * outputFps.numerator)));
      }), { seed: 204702, numRuns: 300 });
  });
});

// frames-split §5.4 派发 row and §7.17 transition_window row (§13.5 预览 row: the formula lives in shared, one function for
// both ends): output frame k's transition progress is (k − startFrame) ÷ frameCount, continuous across window chunks.
describe("the shared transition progress (§13.5; frames-split §5.4)", () => {
  it("TP10 runs from 0 at the window's first output frame by one frame count per frame", () => {
    const window = { startFrame: 75, frameCount: 15 };
    expect(api.transitionProgress(window, 75)).toBe(0);
    expect(api.transitionProgress(window, 82)).toBe(7 / 15);
    expect(api.transitionProgress(window, 89)).toBe(14 / 15);
  });

  it("TP11 is the same whichever chunk of the window asks, so it is continuous across chunk boundaries (property)", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 1, max: 2_000 }), fc.nat(1_999), (startFrame, frameCount, at) => {
      fc.pre(at < frameCount);
      const progress = api.transitionProgress({ startFrame, frameCount }, startFrame + at);
      expect(progress).toBe(at / frameCount);
      expect(progress).toBeGreaterThanOrEqual(0);
      expect(progress).toBeLessThan(1);
    }), { seed: 204703, numRuns: 200 });
  });
});

// The restore DD's timelineClipLacksOutputFrame row: the first clip's grid is the output grid, so any out > in has a frame.
describe("a trimmed clip with no output frame (§13.5 类型与时长 row)", () => {
  it("never finds a first clip on the output grid without a frame while out > in", () => {
    fc.assert(fc.property(fc.constantFrom(FPS24, FPS30, NTSC), fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 1, max: 10_000 }), (rate, start, length) => {
      expect(api.timelineClipLacksOutputFrame({ in: start, out: start + length }, rate, rate)).toBe(false);
    }), { seed: 204704, numRuns: 100 });
  });
});
