// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How the audio player's bars come from a peaks file (inner#2060 §3.1): one bar
 * per 4px of the player's width (48 before the width is known), each bar the
 * loudest peak of its equal stretch, scaled so the loudest bar reaches the top;
 * with no peaks to read the player keeps its fixed shape.
 */

import { describe, expect, it } from 'vitest';

import {
  barsFromPeaks,
  FIXED_WAVEFORM_BARS,
  fixedWaveformBars,
  WAVEFORM_BAR_COUNT,
  waveformBarCount,
} from '@web/spaces/canvas/nodes/_shared/waveform-bars';

/**
 * A run of the same value.
 * @param count - How many.
 * @param value - The value.
 * @returns The run.
 */
function run(count: number, value: number): number[] {
  return Array.from({ length: count }, () => value);
}

describe('WAVEFORM_BAR_COUNT', () => {
  it('is 48 bars', () => {
    expect(WAVEFORM_BAR_COUNT).toBe(48);
  });
});

describe('FIXED_WAVEFORM_BARS', () => {
  it('keeps the fixed shape every audio showed before it had peaks', () => {
    const before = Array.from({ length: 48 }, (_, i) =>
      Math.max(0.25, Math.abs(Math.sin(i * 1.7) * 0.6 + Math.sin(i * 0.5) * 0.4)),
    );
    expect(FIXED_WAVEFORM_BARS).toEqual(before);
  });
});

describe('barsFromPeaks', () => {
  it('repeats peaks across bars when there are fewer peaks than bars', () => {
    expect(barsFromPeaks([0, 255, 51])).toEqual([...run(16, 0), ...run(16, 1), ...run(16, 51 / 255)]);
  });

  it('gives one bar per peak when there are exactly 48', () => {
    const peaks = Array.from({ length: 48 }, (_, i) => i + 1);
    expect(barsFromPeaks(peaks)).toEqual(peaks.map((p) => p / 48));
  });

  it('takes the loudest peak of each stretch, not its average', () => {
    // 1000 peaks: bar 24 covers indexes 500..519, and only index 510 is loud.
    const peaks = run(1000, 10);
    peaks[510] = 200;
    const bars = barsFromPeaks(peaks);
    expect(bars).toHaveLength(48);
    expect(bars[24]).toBe(1);
    expect(bars.filter((_, i) => i !== 24)).toEqual(run(47, 10 / 200));
  });

  it('puts a loud stretch at its own place in time', () => {
    // Bar 0 covers indexes 0..19 and bar 47 covers 979..999.
    const peaks = run(1000, 0);
    peaks[19] = 100;
    peaks[979] = 50;
    const bars = barsFromPeaks(peaks);
    expect(bars[0]).toBe(1);
    expect(bars[1]).toBe(0);
    expect(bars[46]).toBe(0);
    expect(bars[47]).toBe(0.5);
  });

  it('gives 48 flat bars for silence', () => {
    expect(barsFromPeaks(run(1000, 0))).toEqual(run(48, 0));
    expect(barsFromPeaks([0])).toEqual(run(48, 0));
  });

  it('scales a quiet clip so its loudest bar reaches the top', () => {
    const peaks = run(48, 4);
    peaks[47] = 8;
    expect(barsFromPeaks(peaks)).toEqual([...run(47, 0.5), 1]);
  });

  it('keeps every bar between 0 and 1', () => {
    const peaks = Array.from({ length: 1000 }, (_, i) => (i * 37) % 256);
    const bars = barsFromPeaks(peaks);
    expect(bars).toHaveLength(48);
    expect(bars.every((h) => h >= 0 && h <= 1)).toBe(true);
    expect(Math.max(...bars)).toBe(1);
  });
});

describe('waveformBarCount', () => {
  it('fits one 3px bar and its 1px gap per 4px of width', () => {
    expect(waveformBarCount(264)).toBe(66);
    expect(waveformBarCount(751)).toBe(188);
    expect(waveformBarCount(191)).toBe(48);
  });

  it('draws at least one bar on a width too narrow for one', () => {
    expect(waveformBarCount(0)).toBe(1);
  });
});

describe('barsFromPeaks over a given count', () => {
  it('spreads three peaks over 66 bars, 22 each', () => {
    expect(barsFromPeaks([0, 255, 51], 66)).toEqual([...run(22, 0), ...run(22, 1), ...run(22, 0.2)]);
  });

  it('keeps the loudest peak of each stretch when the bars are fewer than the peaks', () => {
    const peaks = [...run(500, 10), ...run(500, 100)];
    expect(barsFromPeaks(peaks, 2)).toEqual([0.1, 1]);
  });
});

describe('fixedWaveformBars', () => {
  it('is the 48-bar fixed shape at 48 bars', () => {
    expect(fixedWaveformBars(48)).toEqual(FIXED_WAVEFORM_BARS);
  });

  it('keeps the same pattern over any count, each bar at least a quarter high', () => {
    const bars = fixedWaveformBars(188);
    expect(bars).toHaveLength(188);
    expect(bars.slice(0, 48)).toEqual(FIXED_WAVEFORM_BARS);
    expect(Math.min(...bars)).toBeGreaterThanOrEqual(0.25);
  });
});

