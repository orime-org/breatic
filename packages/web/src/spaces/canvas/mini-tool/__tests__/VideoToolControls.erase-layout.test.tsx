// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 approved demo main.tsx erase branch and video-controls.tsx PlaybackStrip range, restored for inner#2048: the
 * erase panel reads the range on the playback strip with a two-thumb slider and its length, then the tracking status,
 * then one row with the selection modes and a clear icon on the left and the tracking cost and Track selection on the
 * right, then the prompt. The failure line is covered in `VideoToolControls.erase-tracking-failure.test.tsx`.
 */

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolControls } from '../video/VideoToolControls';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const draft: VideoToolDraftById['video.erase'] = {
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } },
  params: { range: { start: 25, end: 75 }, anchor: { frameIndex: 25 }, region: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, points: [] }, trackingPrompt: '' },
};
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };

/**
 * Renders the erase controls.
 * @param overrides - Props to change.
 * @returns The container.
 */
function mount(overrides: Partial<React.ComponentProps<typeof VideoToolControls>> = {}): HTMLElement {
  return render(<VideoToolControls toolId='video.erase' draft={draft} analyses={[]} grid={grid} presentedTime={2} disabled={false}
    onAnalyse={vi.fn()} analysing={false} onChange={vi.fn()} analysisCreditText='8' {...overrides} />).container;
}

describe('the erase range strip (D1)', () => {
  it('dims outside the range, outlines it and reads its length between its ends', () => {
    mount();
    expect(screen.getByTestId('video-playback-before').style.width).toBe('20%');
    expect(screen.getByTestId('video-playback-after').style.width).toBe('40%');
    expect(screen.getByTestId('video-playback-range').style).toMatchObject({ left: '20%', width: '40%' });
    expect(screen.getByTestId('video-playback-head')).toBeInTheDocument();
    // Visual adversary round 1 item 14: the Start and End fields hold the ends, so the strip reads only the length.
    // Visual adversary items 4 and 6: the length closes the fields' row, at the fields' precision.
    expect(screen.getByTestId('video-range-length').textContent).toBe('2 s');
  });

  it('seeks when the strip is pressed', () => {
    const onSeek = vi.fn();
    mount({ onSeek });
    const track = screen.getByTestId('video-playback-track');
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 48, width: 100, height: 48, toJSON: () => ({}) });
    // The strip also drags out a span (inner#2263), so a press that does not move seeks on release.
    fireEvent.pointerDown(track, { button: 0, clientX: 50 });
    fireEvent.pointerUp(window, { clientX: 50 });
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(2.5);
  });

  it('edits the range with a two-thumb slider under the strip and keeps the Start and End fields', () => {
    const onChange = vi.fn();
    mount({ onChange });
    const thumbs = screen.getAllByRole('slider');
    expect(thumbs).toHaveLength(2);
    expect(thumbs[0]!.getAttribute('aria-valuenow')).toBe('1');
    expect(thumbs[1]!.getAttribute('aria-valuenow')).toBe('3');
    // Radix moves the thumb that last took focus; the strip shows seconds and the draft stores grid frames (§7.16).
    fireEvent.focus(thumbs[1]!);
    fireEvent.keyDown(thumbs[1]!, { key: 'End' });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0].params.range).toEqual({ start: 25, end: 125 });
    expect(screen.getByTestId('video-range-start')).toHaveValue('1');
    expect(screen.getByTestId('video-range-end')).toHaveValue('3');
  });
});

describe('the erase selection row (D2, D3)', () => {
  // Visual adversary round 2 items 3, 7: the status reads on a line of its own, then the two equal mode cells and the clear
  // icon, then the cost and Track selection on the right.
  it('puts the status alone, then the equal modes and the clear icon, then the cost and Track selection, and the prompt last', () => {
    const container = mount();
    const status = screen.getByTestId('video-tracking-status');
    const row = screen.getByTestId('video-selection-row');
    const tracking = screen.getByTestId('video-tracking-row');
    expect(status.contains(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.trackObject') }))).toBe(false);
    expect(tracking.contains(screen.getByText(t('canvas.miniTool.videoUI.trackingEstimate', { credits: '8' })))).toBe(true);
    expect(tracking.contains(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.trackObject') }))).toBe(true);
    expect(tracking.className).toContain('justify-end');
    expect(row.contains(screen.getByTestId('video-region-selection-rectangle'))).toBe(true);
    expect(row.contains(screen.getByTestId('video-region-selection-point'))).toBe(true);
    expect(row.contains(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.clearSelection') }))).toBe(true);
    expect(row.className).toContain('grid-cols-[1fr_1fr_auto]');
    expect(status.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(row.compareDocumentPosition(tracking) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(container.lastElementChild).toBe(screen.getByPlaceholderText(t('canvas.miniTool.videoUI.trackingPrompt')));
  });

  // Visual adversary round 1 items 12, 13: the field names and the prompt match the image mini-tool panels.
  it('draws Start and End as muted field names and the prompt three lines tall without a resize grip', () => {
    mount();
    for (const key of ['rangeStart', 'rangeEnd']) expect(screen.getByText(t(`canvas.miniTool.videoUI.${key}`)).className).toContain('text-muted-foreground');
    const prompt = screen.getByPlaceholderText(t('canvas.miniTool.videoUI.trackingPrompt'));
    expect(prompt.getAttribute('rows')).toBe('3');
    expect(prompt.className).toContain('resize-none');
  });

  it('marks the chosen mode', () => {
    mount({ regionSelection: 'point' });
    expect(screen.getByTestId('video-region-selection-point').getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('video-region-selection-rectangle').getAttribute('aria-current')).toBe('false');
  });

  it('clears the selection with the clear icon', () => {
    const onChange = vi.fn();
    mount({ onChange });
    fireEvent.click(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.clearSelection') }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0].params.region).toEqual({ box: null, points: [] });
  });

  it('disables the clear icon without a selection', () => {
    mount({ draft: { ...draft, params: { ...draft.params, region: { box: null, points: [] } } } });
    expect(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.clearSelection') })).toBeDisabled();
  });

  it('starts a tracking analysis from Track selection', () => {
    const onAnalyse = vi.fn();
    mount({ onAnalyse });
    fireEvent.click(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.trackObject') }));
    expect(onAnalyse).toHaveBeenCalledExactlyOnceWith('tracked_mask');
  });

  // Frames-split §7.13: a stale draft starts no analysis.
  it('keeps Track selection unavailable while a new analysis cannot start', () => {
    const onAnalyse = vi.fn();
    mount({ onAnalyse, analysisDisabled: true });
    const track = screen.getByRole('button', { name: t('canvas.miniTool.videoUI.trackObject') });
    expect(track).toBeDisabled();
    fireEvent.click(track);
    expect(onAnalyse).not.toHaveBeenCalled();
  });
});

// inner#2263 design §5.2: erase's strip drags out a span as every time strip does, stored as the grid frames it covers.
describe('the erase strip drags out a span', () => {
  it('writes the span dragged along the strip once, on release, in grid frames', () => {
    const onChange = vi.fn();
    mount({ onChange });
    const track = screen.getByTestId('video-playback-track');
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 48, width: 100, height: 48, toJSON: () => ({}) });
    fireEvent.pointerDown(track, { button: 0, clientX: 10, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 30, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 50, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 50, pointerId: 1 });
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0]![0].params.range).toEqual({ start: 13, end: 63 });
  });
});
