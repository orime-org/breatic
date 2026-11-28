// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { FrameRate } from "@shared/upload/frame-grid-rate.js";

/** An exact time in presentation seconds from the grid start, in lowest terms. */
export interface PresentationTime { numerator: number; denominator: number }

/** A presentation interval, [start, end) seconds from the grid start. */
export interface PresentationSpan { start: PresentationTime; end: PresentationTime }

/** One model window: its presentation span and the request duration the model is asked for. */
export interface ModelWindow { span: PresentationSpan; duration: 5 | 10 }

/** A rational held exactly while windows are planned. */
interface Exact { n: bigint; d: bigint }

/**
 * The greatest common divisor of two non-negative integers.
 * @param a - One.
 * @param b - The other.
 * @returns Their divisor.
 * @throws {never} Never.
 */
function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b);
}

/**
 * A rational in lowest terms with a positive denominator.
 * @param n - Its numerator.
 * @param d - Its denominator, non-zero.
 * @returns The reduced rational.
 * @throws {never} Never.
 */
function exact(n: bigint, d: bigint): Exact {
  const sign = d < 0n ? -1n : 1n;
  const divisor = gcd(n < 0n ? -n : n, d < 0n ? -d : d) || 1n;
  return { n: (sign * n) / divisor, d: (sign * d) / divisor };
}

/**
 * The sign of a − b.
 * @param a - One rational.
 * @param b - The other.
 * @returns -1, 0 or 1.
 * @throws {never} Never.
 */
function compare(a: Exact, b: Exact): number {
  const difference = a.n * b.d - b.n * a.d;
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
}

/**
 * a + b.
 * @param a - One rational.
 * @param b - The other.
 * @returns The sum.
 * @throws {never} Never.
 */
function add(a: Exact, b: Exact): Exact {
  return exact(a.n * b.d + b.n * a.d, a.d * b.d);
}

/**
 * A configured decimal number of seconds held exactly; micro-second steps keep 0.625 and any millisecond value exact.
 * @param value - The seconds.
 * @returns The rational.
 * @throws {never} Never.
 */
function seconds(value: number): Exact {
  return exact(BigInt(Math.round(value * 1_000_000)), 1_000_000n);
}

/**
 * An exact rational as the wire form.
 * @param value - The rational.
 * @returns Its numerator and denominator.
 * @throws {never} Never.
 */
function time(value: Exact): PresentationTime {
  return { numerator: Number(value.n), denominator: Number(value.d) };
}

/**
 * Cuts a video's frame grid into model windows in exact presentation time (execution design §10.5 window row, §12.6): each
 * window spans at most `maxSeconds`, overlaps the previous one by at least `overlapSeconds` and starts after it; a window's
 * start is the latest frame boundary inside that overlap, or a time inside a long frame when the overlap holds none. A window
 * asks for 10 s, or 5 s when it is the last and spans at most 5 s (the two measured request lengths).
 * @param grid - The selected version's frame grid: its rate and frame count.
 * @param grid.fps - The grid's frame rate.
 * @param grid.frameCount - Its frames.
 * @param maxSeconds - The longest span of a window.
 * @param overlapSeconds - The shortest overlap of two windows.
 * @returns The windows in order.
 * @throws {RangeError} When the grid holds no frames.
 */
export function planModelWindows(grid: { fps: FrameRate; frameCount: number }, maxSeconds: number, overlapSeconds: number): ModelWindow[] {
  if (!Number.isInteger(grid.frameCount) || grid.frameCount < 1) throw new RangeError("A model window needs at least one frame");
  const num = BigInt(grid.fps.numerator);
  const den = BigInt(grid.fps.denominator);
  const frames = BigInt(grid.frameCount);
  const longest = seconds(maxSeconds);
  const overlap = seconds(overlapSeconds);
  const five = exact(5n, 1n);
  const end = exact(frames * den, num);
  const windows: ModelWindow[] = [];
  let start = exact(0n, 1n);
  for (;;) {
    const reach = add(start, longest);
    const last = compare(reach, end) >= 0;
    const stop = last ? end : reach;
    const short = compare(add(stop, { n: -start.n, d: start.d }), five) <= 0;
    windows.push({ span: { start: time(start), end: time(stop) }, duration: last && short ? 5 : 10 });
    if (last) return windows;
    const latest = add(stop, { n: -overlap.n, d: overlap.d });
    // The latest frame boundary k / fps at or before `latest`; frame 0 is the grid start, never after a window's start.
    const k = (latest.n * num) / (latest.d * den);
    const boundary = exact(k * den, num);
    start = k >= 1n && compare(boundary, start) > 0 ? boundary : latest;
  }
}
