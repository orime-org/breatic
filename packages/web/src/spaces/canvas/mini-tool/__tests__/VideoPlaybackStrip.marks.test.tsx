// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PlaybackStrip } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';

describe('PlaybackStrip marks', () => {
  // Marks the user presses sit in their own row over the track, which clips: a mark at either end is drawn whole.
  it('draws marks in a row above the track, outside its clip, aligned with its inner edges', () => {
    render(<PlaybackStrip background={null} duration={10} presentedTime={0} marks={<span data-testid='mark' />} />);
    const row = screen.getByTestId('video-playback-marks');
    const track = screen.getByTestId('video-playback-track');
    expect(row).toContainElement(screen.getByTestId('mark'));
    expect(track).not.toContainElement(row);
    expect(row.compareDocumentPosition(track) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row).toHaveClass('relative', 'mx-px');
    expect(row).not.toHaveClass('overflow-hidden');
  });

  it('draws no row without marks', () => {
    render(<PlaybackStrip background={null} duration={10} presentedTime={0} />);
    expect(screen.queryByTestId('video-playback-marks')).toBeNull();
  });
});

// The track clips at its padding edge, where a 1px line placed at 100% would fall outside.
describe('PlaybackStrip head', () => {
  it('sits in a layer one pixel narrower than the track, so its line is drawn at any time up to the end', () => {
    render(<PlaybackStrip background={null} duration={60} presentedTime={59.967} />);
    const head = screen.getByTestId('video-playback-head');
    expect(head.parentElement).toHaveClass('absolute', 'inset-y-0', 'inset-s-0', 'inset-e-px');
    expect(screen.getByTestId('video-playback-track')).toContainElement(head.parentElement);
    expect(head.style.left).toBe(`${(59.967 / 60) * 100}%`);
  });
});
