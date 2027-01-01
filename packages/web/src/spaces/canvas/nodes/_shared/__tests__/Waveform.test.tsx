// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The audio player's waveform (inner#2060): it draws the audio's own shape
 * from the peaks file beside it, and keeps the fixed shape until it has them.
 */

import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SharedModule from '@breatic/shared';

const httpRequest = vi.hoisted(() => vi.fn());

vi.mock('@breatic/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  httpRequest,
}));

/** The player's measured size; null until it is laid out, as under jsdom. */
const box = vi.hoisted(() => ({ size: null as { width: number; height: number } | null }));
vi.mock('@web/lib/use-box-size', () => ({ useBoxSize: () => box.size }));

const { Waveform } = await import('@web/spaces/canvas/nodes/_shared/Waveform');
const { barsFromPeaks, FIXED_WAVEFORM_BARS } = await import('@web/spaces/canvas/nodes/_shared/waveform-bars');
const { announceAudioPeaksReady } = await import('@web/spaces/canvas/mini-tool/audio-peaks-ready');

const BASE = 'https://resource-dev.breatic.cc/audio/2026-10-21';
const AUDIO = `${BASE}/1792580000000_18f58aed-b802-4243-a8ea-02d377de9679.mp3`;
const OTHER = `${BASE}/1792580000001_28f58aed-b802-4243-a8ea-02d377de9679.mp3`;
const PEAKS = [0, 255, 51];

/**
 * A peaks file answer.
 * @param peaks - The file's peaks.
 * @returns The response.
 */
function peaksFile(peaks: number[]): Response {
  return new Response(JSON.stringify({ version: 1, peaks }), { status: 200 });
}

/**
 * Answer each peaks address from a table; anything else is not there.
 * @param files - Peaks by audio address.
 */
function serve(files: Record<string, number[]>): void {
  httpRequest.mockImplementation(async (url: string) => {
    const audio = url.replace(/\.peaks\.json$/, '');
    const peaks = files[audio];
    return peaks === undefined ? new Response('Not found', { status: 404 }) : peaksFile(peaks);
  });
}

/**
 * The drawn bar heights.
 * @returns Each bar's `style.height`.
 */
function heights(): string[] {
  return screen.getAllByTestId('waveform-bar').map((bar) => bar.style.height);
}

/**
 * The heights the given bar values draw.
 * @param bars - Bar values 0..1.
 * @returns The `style.height` of each bar.
 */
function drawn(bars: readonly number[]): string[] {
  return bars.map((h) => `${Math.round(h * 100)}%`);
}

/** Let pending reads settle. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  box.size = null;
  httpRequest.mockReset();
});

describe('Waveform', () => {
  it('draws 48 bars in the fixed shape for an address that names no stored object, asking nothing', async () => {
    render(<Waveform src='/a.mp3' progress={0.5} />);
    await settle();
    expect(heights()).toEqual(drawn(FIXED_WAVEFORM_BARS));
    expect(heights()).toHaveLength(48);
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('draws the shape of the peaks file beside its audio', async () => {
    serve({ [AUDIO]: PEAKS });
    render(<Waveform src={AUDIO} progress={0} />);
    await waitFor(() => expect(heights()).toEqual(drawn(barsFromPeaks(PEAKS))));
    expect(heights()).toEqual([...Array(16).fill('0%'), ...Array(16).fill('100%'), ...Array(16).fill('20%')]);
    expect(httpRequest.mock.calls[0]?.[0]).toBe(`${AUDIO}.peaks.json`);
  });

  it('keeps every bar at least 2px, so a silent stretch still shows', async () => {
    serve({ [AUDIO]: PEAKS });
    render(<Waveform src={AUDIO} progress={0} />);
    await waitFor(() => expect(heights()).toEqual(drawn(barsFromPeaks(PEAKS))));
    for (const bar of screen.getAllByTestId('waveform-bar')) expect(bar.className).toContain('min-h-[2px]');
  });

  it('keeps the fixed shape while the peaks are still being read', async () => {
    httpRequest.mockImplementation(() => new Promise(() => undefined));
    render(<Waveform src={AUDIO} progress={0} />);
    await settle();
    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(heights()).toEqual(drawn(FIXED_WAVEFORM_BARS));
  });

  it('keeps the fixed shape when the peaks file is not there', async () => {
    serve({});
    render(<Waveform src={AUDIO} progress={0} />);
    await settle();
    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(heights()).toEqual(drawn(FIXED_WAVEFORM_BARS));
  });

  it('keeps the fixed shape when the file is not a peaks file', async () => {
    httpRequest.mockImplementation(async () => new Response(JSON.stringify({ version: 2, peaks: [1] }), { status: 200 }));
    render(<Waveform src={AUDIO} progress={0} />);
    await settle();
    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(heights()).toEqual(drawn(FIXED_WAVEFORM_BARS));
  });

  it('switches to the real shape in place when the peaks are announced after a miss', async () => {
    serve({});
    render(<Waveform src={AUDIO} progress={0} />);
    await settle();
    const before = screen.getByTestId('waveform');
    expect(heights()).toEqual(drawn(FIXED_WAVEFORM_BARS));

    serve({ [AUDIO]: PEAKS });
    act(() => announceAudioPeaksReady(AUDIO));

    await waitFor(() => expect(heights()).toEqual(drawn(barsFromPeaks(PEAKS))));
    expect(screen.getByTestId('waveform')).toBe(before);
  });

  it('reads the peaks of the new audio when its address changes', async () => {
    serve({ [AUDIO]: PEAKS, [OTHER]: [255] });
    const { rerender } = render(<Waveform src={AUDIO} progress={0} />);
    await waitFor(() => expect(heights()).toEqual(drawn(barsFromPeaks(PEAKS))));

    rerender(<Waveform src={OTHER} progress={0} />);

    await waitFor(() => expect(heights()).toEqual(Array(48).fill('100%')));
    expect(httpRequest.mock.calls.map((call) => call[0])).toEqual([`${AUDIO}.peaks.json`, `${OTHER}.peaks.json`]);
  });

  it('fills whole bars left to right up to the progress over the real shape', async () => {
    serve({ [AUDIO]: PEAKS });
    render(<Waveform src={AUDIO} progress={0.5} />);
    await waitFor(() => expect(heights()).toEqual(drawn(barsFromPeaks(PEAKS))));
    const filled = screen.getAllByTestId('waveform-bar').map((bar) => !bar.className.includes('bg-muted-foreground/30'));
    expect(filled).toEqual([...Array(24).fill(true), ...Array(24).fill(false)]);
  });

  it('fills played bars left-to-right with a mid-grey, never the harsh foreground extreme', () => {
    render(<Waveform src='/a.mp3' progress={0.5} />);
    const bars = screen.getAllByTestId('waveform-bar');
    const played = bars.filter((b) => b.className.includes('bg-muted-foreground'));
    // played uses muted-foreground (mid grey, moderate in both colour modes),
    // NOT bg-foreground (the near-black / near-white extreme).
    expect(bars.some((b) => b.className.includes('bg-foreground'))).toBe(false);
    // at progress 0.5 roughly half are filled (full mid-grey), half are the
    // dimmer unplayed tint — left-to-right.
    const fullyPlayed = bars.filter(
      (b) =>
        b.className.includes('bg-muted-foreground') &&
        !b.className.includes('bg-muted-foreground/30'),
    );
    expect(fullyPlayed.length).toBeGreaterThan(0);
    expect(played.length).toBe(bars.length); // every bar is some muted-foreground tint
  });

  it('does not seek — no seek role / no `nodrag`, so dragging it moves the node', () => {
    render(<Waveform src='/a.mp3' progress={0} />);
    const wave = screen.getByTestId('waveform');
    expect(wave.getAttribute('role')).not.toBe('slider');
    // no `nodrag` → ReactFlow treats a drag here as a node move (seek lives in
    // the control row's slider instead).
    expect(wave.className).not.toContain('nodrag');
  });
});

describe('Waveform bar count (inner#2060 visual review, item 2)', () => {
  it('draws one 3px bar with a 1px gap per 4px of the measured width', () => {
    box.size = { width: 264, height: 48 };
    render(<Waveform src='/a.mp3' progress={0} />);
    expect(screen.getAllByTestId('waveform-bar')).toHaveLength(66);
  });

  it('draws the peaks over as many bars as the width holds', async () => {
    box.size = { width: 751, height: 48 };
    serve({ [AUDIO]: PEAKS });
    render(<Waveform src={AUDIO} progress={0} />);
    await waitFor(() => expect(heights()).toEqual(drawn(barsFromPeaks(PEAKS, 188))));
    expect(heights()).toHaveLength(188);
  });

  it('fills whole bars up to the progress over the measured count', () => {
    box.size = { width: 264, height: 48 };
    render(<Waveform src='/a.mp3' progress={0.5} />);
    const filled = screen.getAllByTestId('waveform-bar').filter((bar) => !bar.className.includes('/30'));
    expect(filled).toHaveLength(33);
  });
});

