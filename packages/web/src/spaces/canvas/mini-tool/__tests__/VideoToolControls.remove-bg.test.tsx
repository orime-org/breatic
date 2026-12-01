// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 remove background panel, restored for inner#2048 (canvas design §4 remove-background row (source preview);
 * tools design §4 fixed transparent output and kept audio; demo 2026-10-23-1306-video-tools main.tsx matte branch,
 * video-controls.tsx PlaybackStrip). Duration is read off the selected version's grid, falling back to the stored
 * duration while there is none.
 */

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolControls } from '../video/VideoToolControls';
import { VideoPlaybackStrip } from '../video/VideoPlaybackStrip';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.webm', mediaInfo: { width: 160, height: 90, duration: 5, mimeType: 'video/webm' } };
const draft: VideoToolDraftById['video.remove-bg'] = { version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } }, params: {} } as VideoToolDraftById['video.remove-bg'];
const common = { toolId: 'video.remove-bg' as const, draft, analyses: [], grid: null, disabled: false, onAnalyse: vi.fn(), analysing: false, onChange: vi.fn() };

/**
 * Gives the strip's track a fixed on-screen box, as the browser lays it out.
 * @param track - The track element.
 */
function layOut(track: HTMLElement): void {
  track.getBoundingClientRect = () => ({ left: 100, top: 0, width: 200, height: 48, right: 300, bottom: 48, x: 100, y: 0, toJSON: () => ({}) });
}

describe('remove background panel (canvas design §4 remove-background row)', () => {
  it('shows the source playback strip with its playhead and the start, current and end times', () => {
    render(<VideoToolControls {...common} presentedTime={1.25} onSeek={vi.fn()} />);
    const strip = screen.getByTestId('video-playback-strip');
    expect(strip.querySelector('[data-testid="mini-tool-filmstrip"]')).not.toBeNull();
    expect(screen.getByTestId('video-playback-head').style.left).toBe('25%');
    // Visual adversary round 1 item 6: the middle time names the playhead.
    expect(screen.getByTestId('video-playback-times').textContent).toBe(`0.00 s${t('canvas.miniTool.videoUI.playhead')} · 1.25 s5.00 s`);
  });

  it('reads the length off the selected version\'s grid once there is one', () => {
    render(<VideoToolControls {...common} grid={{ fps: { numerator: 25, denominator: 1 }, frameCount: 100 }} presentedTime={1} />);
    expect(screen.getByTestId('video-playback-head').style.left).toBe('25%');
    expect(screen.getByTestId('video-playback-times').textContent).toBe(`0.00 s${t('canvas.miniTool.videoUI.playhead')} · 1.00 s4.00 s`);
  });

  it('seeks the source to the clicked place on the strip', () => {
    const onSeek = vi.fn();
    render(<VideoToolControls {...common} presentedTime={0} onSeek={onSeek} />);
    const track = screen.getByTestId('video-playback-track');
    layOut(track);
    fireEvent.pointerDown(track, { button: 0, clientX: 150 });
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(1.25);
  });

  it('shows the fixed Keep audio row with its check beside the transparent-output line', () => {
    render(<VideoToolControls {...common} presentedTime={0} />);
    const row = screen.getByText(t('canvas.miniTool.videoUI.preserveAudio')).parentElement!;
    // Visual adversary round 1 item 17: the check is drawn in the text colour; success green means a finished task.
    // Visual adversary round 2 item 6: the check leads the words, so the row reads as a fact, not as a switch.
    expect(row.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(row.querySelector('svg.text-status-success')).toBeNull();
    expect(screen.getByText(t('canvas.miniTool.videoUI.transparentOutput'))).toBeInTheDocument();
    expect(t('canvas.miniTool.videoUI.preserveAudio')).toBe('Keep audio');
    expect(t('canvas.miniTool.videoUI.transparentOutput')).toBe('Transparent source stays available for download and downstream tools.');
  });

  it('offers Results ready only when a ready result can be opened, and opens it on press', () => {
    const { rerender } = render(<VideoToolControls {...common} presentedTime={0} />);
    expect(screen.queryByText(t('canvas.miniTool.videoUI.resultsReady'))).toBeNull();
    const onOpenResult = vi.fn();
    rerender(<VideoToolControls {...common} presentedTime={0} onOpenResult={onOpenResult} />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.resultsReady')) }));
    expect(onOpenResult).toHaveBeenCalledOnce();
  });

  it('spaces the trailing arrow of Results ready from its label', () => {
    render(<VideoToolControls {...common} presentedTime={0} onOpenResult={vi.fn()} />);
    expect(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.resultsReady')) }).className.split(' ')).toContain('gap-1.5');
  });
});

describe('the shared playback strip range (for erase)', () => {
  it('dims outside a given range and outlines inside it', () => {
    render(<VideoPlaybackStrip src={source.canonicalURL} source={null} duration={5} aspect={16 / 9} presentedTime={null} range={{ start: 1, end: 4 }} />);
    expect(screen.getByTestId('video-playback-range').style.left).toBe('20%');
    expect(screen.getByTestId('video-playback-range').style.width).toBe('60%');
    expect(screen.getByTestId('video-playback-before').style.width).toBe('20%');
    expect(screen.getByTestId('video-playback-after').style.width).toBe('20%');
    expect(screen.queryByTestId('video-playback-head')).toBeNull();
  });
});
