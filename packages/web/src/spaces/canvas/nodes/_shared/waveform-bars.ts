// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The bars an audio player's waveform draws (inner#2060): the audio's own shape from the peaks file beside it, or a
 * fixed shape while there is none.
 */

/** How many bars the player's waveform draws, whatever its width. */
export const WAVEFORM_BAR_COUNT = 48;

/** The shape drawn while an audio has no peaks file yet, or its address names no stored object (0..1 heights). */
export const FIXED_WAVEFORM_BARS: readonly number[] = Array.from({ length: WAVEFORM_BAR_COUNT }, (_, i) =>
  Math.max(0.25, Math.abs(Math.sin(i * 1.7) * 0.6 + Math.sin(i * 0.5) * 0.4)),
);

/**
 * Reduce a peaks file to the player's bars: each bar is the loudest peak of its equal stretch of the audio, and the
 * loudest bar reaches the top, as the cut band's waveform is scaled.
 * @param peaks - The peaks file's values, 0..255, at least one.
 * @returns As many heights as WAVEFORM_BAR_COUNT, from 0 to 1; all 0 for silence.
 */
export function barsFromPeaks(peaks: readonly number[]): number[] {
  const n = peaks.length;
  const bars = Array.from({ length: WAVEFORM_BAR_COUNT }, (_, i) => {
    const from = Math.min(n - 1, Math.floor((i * n) / WAVEFORM_BAR_COUNT));
    const to = Math.max(from + 1, Math.floor(((i + 1) * n) / WAVEFORM_BAR_COUNT));
    let loudest = 0;
    for (let j = from; j < to; j += 1) loudest = Math.max(loudest, peaks[j] ?? 0);
    return loudest;
  });
  const top = Math.max(...bars);
  return top > 0 ? bars.map((bar) => bar / top) : bars.map(() => 0);
}
