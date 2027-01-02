// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The bars an audio player's waveform draws (inner#2060): the audio's own shape from the peaks file beside it, or a
 * fixed shape while there is none.
 */

/** How many bars the player's waveform draws before its width is known. */
export const WAVEFORM_BAR_COUNT = 48;

/** Each bar's width and the gap after it, in CSS pixels (the `gap-px` between bars). */
const BAR_WIDTH = 3;
const BAR_GAP = 1;

/**
 * How many bars a waveform of this width holds: one 3px bar and its 1px gap per 4px, so the bars keep one stroke
 * width in every player and a wider player shows more of the audio.
 * @param width - The waveform's laid-out width in CSS pixels.
 * @returns The bar count, at least one.
 */
export function waveformBarCount(width: number): number {
  return Math.max(1, Math.floor((width + BAR_GAP) / (BAR_WIDTH + BAR_GAP)));
}

/**
 * The shape drawn while an audio's peaks are not in hand: still being read, not there yet, not a peaks file, or its
 * address names no stored object (0..1 heights).
 * @param count - How many bars.
 * @returns The heights; its first 48 are the same at every count.
 */
export function fixedWaveformBars(count: number): number[] {
  return Array.from({ length: count }, (_, i) => Math.max(0.25, Math.abs(Math.sin(i * 1.7) * 0.6 + Math.sin(i * 0.5) * 0.4)));
}

/** The fixed shape at {@link WAVEFORM_BAR_COUNT} bars. */
export const FIXED_WAVEFORM_BARS: readonly number[] = fixedWaveformBars(WAVEFORM_BAR_COUNT);

/**
 * Reduce a peaks file to the player's bars: each bar is the loudest peak of its equal stretch of the audio, and the
 * loudest bar reaches the top, as the cut band's waveform is scaled.
 * @param peaks - The peaks file's values, 0..255, at least one.
 * @param count - How many bars.
 * @returns As many heights as count, from 0 to 1; all 0 for silence.
 */
export function barsFromPeaks(peaks: readonly number[], count: number = WAVEFORM_BAR_COUNT): number[] {
  const n = peaks.length;
  const bars = Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * n) / count);
    return Math.max(...peaks.slice(from, Math.max(from + 1, Math.floor(((i + 1) * n) / count))));
  });
  const top = Math.max(...bars);
  return top > 0 ? bars.map((bar) => bar / top) : bars;
}
