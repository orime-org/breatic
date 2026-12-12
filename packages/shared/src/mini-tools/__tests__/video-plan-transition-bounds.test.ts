// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 (execution design §13.5 类型与时长 row, §13.8 shared row; frames-split §5.4, §7.17; canvas design §4 转场行):
 * restored from the deleted `video-plan-transition-bounds.test.ts` (TR01–TR08) onto each clip's own grid.
 *
 * - A non-Cut transition lasts from one output frame to half the shorter trimmed clip counted on the output grid (the
 *   first clip's grid); `transitionDurationBounds(clips, rates)` answers that range in seconds, the unit the draft stores
 *   the length in, or null when no whole hundredth of a second lies within that range.
 * - `fitTransitions` keeps a junction's type and stored seconds while it lies in the bounds, otherwise makes it a Cut (the
 *   panel and admission share it); `clampTransitions` holds a Dialog edit inside the bounds and keeps its type, a junction
 *   no transition fits becoming a Cut; the last clip carries no transition.
 * - Swapping the order keeps the transition seconds; only the frames are rounded again on the new first clip's grid.
 *
 * The microsecond tolerance (old TR09) and the "rate unknown" branch (old TR06, TR08 second half) are not restored: a clip's
 * in/out exist only on a selected grid, so the rates are always known (restore DD fitTransitions row). Read from the
 * mini-tools entry by name so this compiles before the functions exist.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Rational = { numerator: number; denominator: number };
type Kind = "cut" | "fade" | "wipeLeft" | "wipeRight";
/** A draft clip: in and out are frames on the clip's own grid, the transition length is seconds. */
interface Clip { clipId: string; inputId: string; in: number; out: number; transition: { kind: Kind; duration: number } }
type Rates = Readonly<Record<string, Rational>>;
type Bounds = { min: number; max: number } | null;
interface BoundsApi {
  transitionDurationBounds: (clips: readonly Clip[], rates: Rates) => Bounds;
  fitTransitions: (clips: readonly Clip[], rates: Rates) => Clip[];
  clampTransitions: (clips: readonly Clip[], rates: Rates) => Clip[];
  planVideoTimeline: (clips: readonly Clip[], rates: Rates) => { fps: Rational; window: { frameCount: number } | null };
}

const api = miniTools as unknown as BoundsApi;
const fps = (numerator: number, denominator = 1): Rational => ({ numerator, denominator });
const A = "60000000-0000-4000-8000-000000000001";
const B = "60000000-0000-4000-8000-000000000002";
const CUT = { kind: "cut", duration: 0 } as const;
/**
 * Rates for the two inputs.
 * @param a - Input A's grid rate.
 * @param b - Input B's grid rate.
 * @returns The rates by input id.
 */
const rates = (a: Rational, b: Rational = a): Rates => ({ [A]: a, [B]: b });
/**
 * A two-clip timeline: A trimmed to `first` frames from frame 25 with a 0.5 s fade, then B's first `second` frames.
 * @param first - The first clip's trimmed frames on its own grid.
 * @param second - The second clip's trimmed frames on its own grid.
 * @returns The clips.
 */
function clips(first: number, second: number): Clip[] {
  return [
    { clipId: "50000000-0000-4000-8000-000000000001", inputId: A, in: 25, out: 25 + first, transition: { kind: "fade", duration: 0.5 } },
    { clipId: "50000000-0000-4000-8000-000000000002", inputId: B, in: 0, out: second, transition: { kind: "cut", duration: 0 } },
  ];
}
/**
 * The two clips swapped, the junction's transition moving to the new first clip unchanged.
 * @param pair - The ordered clips.
 * @returns The swapped clips.
 */
function swapped(pair: readonly Clip[]): Clip[] {
  const [first, second] = pair as [Clip, Clip];
  return [{ ...second, transition: first.transition }, { ...first, transition: CUT }];
}
/**
 * Assert bounds equal the expected seconds to within float rounding.
 * @param actual - The bounds.
 * @param min - The expected minimum seconds.
 * @param max - The expected maximum seconds.
 */
function expectBounds(actual: Bounds, min: number, max: number): void {
  expect(actual).not.toBeNull();
  expect(actual!.min).toBeCloseTo(min, 12);
  expect(actual!.max).toBeCloseTo(max, 12);
}
/**
 * The nearest whole frame, a tie going down (§97 D15-3).
 * @param frames - A frame position.
 * @returns The rounded frame.
 */
const nearest = (frames: number): number => Math.ceil(frames - 0.5);

describe("transition duration bounds (§13.5; canvas design §4, frames-split §7.17)", () => {
  it("TR01 spans one output frame to half the shorter trimmed clip, in seconds", () => {
    expectBounds(api.transitionDurationBounds(clips(100, 75), rates(fps(25))), 1 / 25, 1.5);
    expectBounds(api.transitionDurationBounds(clips(60, 180), rates(fps(30))), 1 / 30, 1);
  });

  it("TR02 is null when half the shorter clip is under one output frame", () => {
    expect(api.transitionDurationBounds(clips(100, 75), rates(fps(25)))).not.toBeNull();
    expect(api.transitionDurationBounds(clips(100, 1), rates(fps(25)))).toBeNull();
  });

  // The field takes whole hundredths: a junction whose bounds hold none takes no transition (round 7 finding 4).
  it.each([[30, 2], [30, 3], [24, 2], [24, 3]])("is null when no whole hundredth lies within the bounds: %d fps, a %d-frame shorter clip", (rate, frames) => {
    expect(api.transitionDurationBounds(clips(100, frames), rates(fps(rate)))).toBeNull();
    const [first, second] = clips(100, frames);
    expect(api.fitTransitions([{ ...first!, transition: { kind: "fade", duration: 1 / rate } }, second!], rates(fps(rate)))[0]!.transition).toEqual(CUT);
  });

  it("always holds a whole hundredth when it is not null (property)", () => {
    const pool = [fps(24), fps(25), fps(30), fps(30000, 1001), fps(60), fps(120)];
    fc.assert(fc.property(fc.constantFrom(...pool), fc.constantFrom(...pool), fc.integer({ min: 1, max: 400 }), fc.integer({ min: 1, max: 400 }), (rateA, rateB, lengthA, lengthB) => {
      const bounds = api.transitionDurationBounds(clips(lengthA, lengthB), rates(rateA, rateB));
      if (bounds === null) return;
      expect(Math.ceil(bounds.min * 100 - 1e-9)).toBeLessThanOrEqual(Math.floor(bounds.max * 100 + 1e-9));
    }), { seed: 204707, numRuns: 300 });
  });

  it("TR03 at exactly two output frames the window is one frame wide", () => {
    expectBounds(api.transitionDurationBounds(clips(2, 100), rates(fps(25))), 0.04, 0.04);
  });

  // §13.5: the output grid is the first clip's; the second clip's length counts on it.
  it("TR10 counts a second clip at another rate on the first clip's grid, in either order", () => {
    // 90 frames at 30 fps then 48 frames at 24 fps (60 output frames): half is 30 output frames, 1 s.
    expectBounds(api.transitionDurationBounds(clips(90, 48), rates(fps(30), fps(24))), 1 / 30, 1);
    // Swapped: 48 frames at 24 fps then 90 frames at 30 fps (72 output frames): half of 48 is 24 frames at 24 fps, 1 s.
    expectBounds(api.transitionDurationBounds(swapped(clips(90, 48)), rates(fps(30), fps(24))), 1 / 24, 1);
  });
});

describe("a Dialog edit clamps a junction to its bounds (canvas design §4 转场)", () => {
  it.each([
    ["over the maximum to it", 1.4, 1],
    ["under the minimum to it", 0.01, 0.04],
    ["inside the bounds as it is", 0.5, 0.5],
  ] as const)("TR07 holds a length %s and keeps its type", (_name, duration, held) => {
    const [first, second] = clips(100, 50);
    const result = api.clampTransitions([{ ...first!, transition: { kind: "wipeRight", duration } }, second!], rates(fps(25)));
    expect(result[0]!.transition.kind).toBe("wipeRight");
    expect(result[0]!.transition.duration).toBeCloseTo(held, 12);
    expect(result[1]!.transition).toEqual(CUT);
  });

  it.each([[30, 58, 0.96], [24, 46, 0.95], [30, 3, 0.05]])("a length held at the longest one is whole hundredths inside it: %d fps, %d frames give %d s", (rate, frames, held) => {
    const [first, second] = clips(100, frames);
    expect(api.clampTransitions([{ ...first!, transition: { kind: "fade", duration: 9 } }, second!], rates(fps(rate)))[0]!.transition).toEqual({ kind: "fade", duration: held });
  });

  it("makes a junction a Cut when no whole hundredth of a second lies within its bounds", () => {
    const [first, second] = clips(100, 2);
    expect(api.clampTransitions([{ ...first!, transition: { kind: "fade", duration: 9 } }, second!], rates(fps(30)))[0]!.transition).toEqual(CUT);
  });

  it("TR08 makes a junction no transition fits a Cut", () => {
    const [first, second] = clips(100, 1);
    expect(api.clampTransitions([first!, second!], rates(fps(25)))[0]!.transition).toEqual(CUT);
  });
});

// frames-split §5.4 (前后端用同一个校验函数): the panel's pick keeps a junction only while it fits the bounds above.
describe("a junction fits its bounds or becomes a Cut (frames-split §5.4; canvas design §4 转场)", () => {
  it("TR04 keeps a junction inside the bounds and makes the last clip a Cut", () => {
    const [first, second] = clips(100, 75);
    const fitted = api.fitTransitions([first!, { ...second!, transition: { kind: "fade", duration: 0.2 } }], rates(fps(25)));
    expect(fitted.map((clip) => clip.transition)).toEqual([{ kind: "fade", duration: 0.5 }, CUT]);
  });

  it.each([
    ["longer than half the shorter clip", 2, 38],
    ["shorter than one output frame", 0.02, 75],
  ] as const)("TR05 turns a junction %s into a Cut", (_name, duration, second) => {
    const [first, last] = clips(100, second);
    expect(api.fitTransitions([{ ...first!, transition: { kind: "wipeLeft", duration } }, last!], rates(fps(25)))[0]!.transition).toEqual(CUT);
  });

  // §13.5: the length is stored in seconds and only rounded to frames when planned, so a length between two frames stays.
  it("TR11 keeps a fitting length in seconds as stored, not rounded to output frames", () => {
    const [first, last] = clips(100, 75);
    expect(api.fitTransitions([{ ...first!, transition: { kind: "fade", duration: 0.45 } }, last!], rates(fps(25)))[0]!.transition).toEqual({ kind: "fade", duration: 0.45 });
  });
});

// §13.5 类型与时长 row, §13.8 shared row: swapping the order keeps the transition seconds; the frames follow the new grid.
describe("swapping the order keeps the transition seconds (§13.5, §13.8)", () => {
  it("TR12 a 0.5 s fade between a 30 fps and a 24 fps clip is 15 frames one way and 12 the other", () => {
    const draft = clips(90, 48).map((clip) => ({ ...clip, in: 0, out: clip.out - clip.in }));
    const back = swapped(draft);
    const both = rates(fps(30), fps(24));
    expect(api.fitTransitions(draft, both)[0]!.transition).toEqual({ kind: "fade", duration: 0.5 });
    expect(api.fitTransitions(back, both)[0]!.transition).toEqual({ kind: "fade", duration: 0.5 });
    expect(api.planVideoTimeline(draft, both).window?.frameCount).toBe(15);
    expect(api.planVideoTimeline(back, both).window?.frameCount).toBe(12);
  });

  it("TR13 for any pair of rates and a length that fits, both orders keep the same seconds and round them on their own first grid (property)", () => {
    const pool = [fps(24), fps(25), fps(30), fps(30000, 1001)];
    fc.assert(fc.property(
      fc.constantFrom(...pool), fc.constantFrom(...pool), fc.integer({ min: 10, max: 900 }), fc.integer({ min: 10, max: 900 }),
      fc.double({ min: 0.05, max: 0.4, noNaN: true }), fc.constantFrom<Kind>("fade", "wipeLeft", "wipeRight"),
      (rateA, rateB, lengthA, lengthB, share, kind) => {
        const perA = rateA.numerator / rateA.denominator;
        const perB = rateB.numerator / rateB.denominator;
        const seconds = Math.min(lengthA / perA, lengthB / perB) * share;
        fc.pre(seconds >= 0.05);
        const draft: Clip[] = [
          { ...clips(lengthA, lengthB)[0]!, in: 0, out: lengthA, transition: { kind, duration: seconds } },
          clips(lengthA, lengthB)[1]!,
        ];
        const both = rates(rateA, rateB);
        for (const [order, first] of [[draft, perA], [swapped(draft), perB]] as const) {
          expect(api.fitTransitions(order, both)[0]!.transition).toEqual({ kind, duration: seconds });
          expect(api.clampTransitions(order, both)[0]!.transition).toEqual({ kind, duration: seconds });
          expect(api.planVideoTimeline(order, both).window?.frameCount).toBe(Math.max(1, nearest(seconds * first)));
        }
      },
    ), { seed: 204711, numRuns: 200 });
  });
});
