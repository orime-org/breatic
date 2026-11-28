// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { planModelWindows } from "../model-windows.js";

type Rational = { numerator: number; denominator: number };
type Window = { span: { start: Rational; end: Rational }; duration: 5 | 10 };

const q = (numerator: number, denominator = 1): Rational => ({ numerator, denominator });

/**
 * The sign of a − b, exactly, for integer numerators and positive integer denominators.
 * @param a - One rational.
 * @param b - The other.
 * @returns -1, 0 or 1.
 */
function cmp(a: Rational, b: Rational): number {
  expect(a.denominator).toBeGreaterThan(0);
  expect(b.denominator).toBeGreaterThan(0);
  const difference = BigInt(a.numerator) * BigInt(b.denominator) - BigInt(b.numerator) * BigInt(a.denominator);
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
}

/**
 * a − b as an unreduced rational.
 * @param a - One rational.
 * @param b - The other.
 * @returns The difference.
 */
function minus(a: Rational, b: Rational): Rational {
  return { numerator: a.numerator * b.denominator - b.numerator * a.denominator, denominator: a.denominator * b.denominator };
}

/**
 * Asserts the windows equal the expected spans and durations, comparing every time exactly.
 * @param actual - The planned windows.
 * @param expected - The expected ones.
 */
function expectWindows(actual: readonly Window[], expected: readonly Window[]): void {
  expect(actual.map((window) => window.duration)).toEqual(expected.map((window) => window.duration));
  actual.forEach((window, at) => {
    expect(cmp(window.span.start, expected[at]!.span.start)).toBe(0);
    expect(cmp(window.span.end, expected[at]!.span.end)).toBe(0);
  });
}

const w = (start: Rational, end: Rational, duration: 5 | 10): Window => ({ span: { start, end }, duration });
const grid = (fps: Rational, frameCount: number): { fps: Rational; frameCount: number } => ({ fps, frameCount });

// Execution design §10.5 分窗 row and §12.6: windows are planned on the selected version's grid (fps and frame count) and
// return exact rational spans in presentation seconds from the grid start; at most 10 s each, overlapping the previous one by
// at least 0.625 s and starting after it, a start aligned to the latest frame boundary in that overlap when one exists, else
// inside a long frame; each asks for 10 s, or 5 s when it is the last and spans at most 5 s.
describe("planModelWindows on the grid (execution design §10.5, §12.6)", () => {
  it("MW01 a clip within 10 s is one window requesting 10 s, or 5 s when it spans at most 5 s", () => {
    expectWindows(planModelWindows(grid(q(24), 240), 10, 0.625), [w(q(0), q(10), 10)]);
    expectWindows(planModelWindows(grid(q(24), 96), 10, 0.625), [w(q(0), q(4), 5)]);
    expectWindows(planModelWindows(grid(q(25), 125), 10, 0.625), [w(q(0), q(5), 5)]);
    expectWindows(planModelWindows(grid(q(25), 126), 10, 0.625), [w(q(0), q(126, 25), 10)]);
  });

  it("MW02 one frame past 10 s takes a second window starting on the frame boundary 0.625 s before the first ends", () => {
    expectWindows(planModelWindows(grid(q(24), 241), 10, 0.625), [w(q(0), q(10), 10), w(q(75, 8), q(241, 24), 5)]);
  });

  it("MW03 a single frame is one 5 s request over that frame", () => {
    expectWindows(planModelWindows(grid(q(25), 1), 10, 0.625), [w(q(0), q(1, 25), 5)]);
  });

  // §10.5 test vectors: the 12 s single frame is split inside the frame; window 1's first grid sample is its span start, 75/8 s.
  it("MW04 a single 12 s frame is split inside the frame at exactly 75/8 s", () => {
    const windows = planModelWindows(grid(q(1, 12), 1), 10, 0.625);
    expectWindows(windows, [w(q(0), q(10), 10), w(q(75, 8), q(12), 5)]);
    expect(windows[1]!.span.start.numerator / windows[1]!.span.start.denominator).toBe(9.375);
  });

  it("MW05 a single 9.8 s frame is one window of exactly 49/5 s requesting 10 s", () => {
    expectWindows(planModelWindows(grid(q(5, 49), 1), 10, 0.625), [w(q(0), q(49, 5), 10)]);
  });

  it("MW06 refuses a grid without frames", () => {
    expect(() => planModelWindows(grid(q(25), 0), 10, 0.625)).toThrow(RangeError);
  });

  it("MW07 any grid is covered exactly by greedy windows that overlap, advance and align to frame boundaries (property)", () => {
    const rates = fc.constantFrom(q(24), q(25), q(30000, 1001), q(60), q(5, 49), q(1, 12), q(1, 3), q(16));
    fc.assert(fc.property(rates, fc.integer({ min: 1, max: 2000 }), (fps, wanted) => {
      // At most 200 s of presentation.
      const frameCount = Math.max(1, Math.min(wanted, Math.floor((200 * fps.numerator) / fps.denominator)));
      const total = q(frameCount * fps.denominator, fps.numerator);
      const windows = planModelWindows(grid(fps, frameCount), 10, 0.625) as Window[];
      expect(cmp(windows[0]!.span.start, q(0))).toBe(0);
      expect(cmp(windows.at(-1)!.span.end, total)).toBe(0);
      windows.forEach((window, at) => {
        const last = at === windows.length - 1;
        const length = minus(window.span.end, window.span.start);
        expect(cmp(length, q(10))).toBeLessThanOrEqual(0);
        expect(window.duration).toBe(last && cmp(length, q(5)) <= 0 ? 5 : 10);
        if (!last) expect(cmp(length, q(10))).toBe(0);
        if (at === 0) return;
        const previous = windows[at - 1]!;
        expect(cmp(window.span.start, previous.span.start)).toBe(1);
        const latest = minus(previous.span.end, q(5, 8));
        expect(cmp(window.span.start, latest)).toBeLessThanOrEqual(0);
        // The last frame boundary inside (previous start, latest]: walk down from the frame at or just past `latest`.
        let boundary: Rational | null = null;
        const top = Math.min(frameCount - 1, Math.floor((latest.numerator * fps.numerator) / (latest.denominator * fps.denominator)) + 1);
        for (let frame = top; frame >= 1; frame -= 1) {
          const time = q(frame * fps.denominator, fps.numerator);
          if (cmp(time, previous.span.start) <= 0) break;
          if (cmp(time, latest) <= 0) { boundary = time; break; }
        }
        expect(cmp(window.span.start, boundary ?? latest)).toBe(0);
      });
    }), { seed: 120612, numRuns: 300 });
  });
});
