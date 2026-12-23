// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setLocale } from '@breatic/shared';
import type * as Thumbnails from '../video/use-video-frame-thumbnails';
import { setApart } from '@web/test-utils/own-direction';
import { VideoToolControls } from '../video/VideoToolControls';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';

// §97 G1 (canvas design §4 抽帧行, line 100; demo 2026-10-23-1306-video-tools): below the one row of mode buttons the frames
// panel shows ONE preview of the actually selected frame, filling the row width, with its image and its time.
vi.mock('@web/spaces/canvas/mini-tool/video/use-video-frame-thumbnails', async (importOriginal) => ({
  ...(await importOriginal<typeof Thumbnails>()),
  useVideoFrameThumbnails: (): Thumbnails.VideoThumbnailState => ({ status: 'ready', frames: [{ frameIndex: 3, url: 'blob:selected-frame' }] }),
}));
const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.webm', mediaInfo: { width: 160, height: 240, duration: 0.28, mimeType: 'video/webm' } };
const draft = { version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  params: { mode: 'current', frameIndex: 3 } } as unknown as VideoToolDraftById['video.extract-frames'];
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 7 };

describe('the single frame preview (§97 G1; canvas design §4)', () => {
  it('shows exactly one full-row preview of the selected frame with its image and time', () => {
    render(<VideoToolControls toolId='video.extract-frames' draft={draft} analyses={[]} grid={grid} disabled={false} onAnalyse={vi.fn()} analysing={false} presentedTime={0.13} onChange={vi.fn()} />);
    const previews = screen.getByTestId('video-frame-previews');
    const images = previews.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute('src')).toBe('blob:selected-frame');
    // Presented at 0.13 s, the shown frame is round(0.13 × 25) = 3, which starts at 3 / 25 = 0.120 s (frames-split §4.3).
    expect(previews.textContent).toContain('0.120');
    // On an Arabic page the time and its unit keep their order (inner#2466).
    expect.soft(setApart(previews)).toEqual(['0.120 s']);
    // Full row width: no ancestor between the image and the preview root is a half-width card.
    const chain: Element[] = [];
    for (let node = images[0].parentElement; node !== null && node !== previews; node = node.parentElement) chain.push(node);
    expect(chain.some((node) => node.className.includes('50%'))).toBe(false);
    expect(chain.some((node) => node.classList.contains('w-full'))).toBe(true);
  });

  it.each([['zh-CN', '0.120 秒'], ['ru', '0,120\u00a0с']])('writes the frame\'s time with the unit %s uses (inner#2466)', (locale, time) => {
    setLocale(locale);
    render(<VideoToolControls toolId='video.extract-frames' draft={draft} analyses={[]} grid={grid} disabled={false} onAnalyse={vi.fn()} analysing={false} presentedTime={0.13} onChange={vi.fn()} />);
    expect(setApart(screen.getByTestId('video-frame-previews'))).toEqual([time]);
  });

  it('writes the frame\'s time as German does, and keeps the number itself for the page (inner#2466)', () => {
    setLocale('de');
    render(<VideoToolControls toolId='video.extract-frames' draft={draft} analyses={[]} grid={grid} disabled={false} onAnalyse={vi.fn()} analysing={false} presentedTime={0.13} onChange={vi.fn()} />);
    const previews = screen.getByTestId('video-frame-previews');
    expect(setApart(previews)).toEqual(['0,120\u00a0s']);
    expect(previews.querySelector('img')).toHaveAttribute('data-frame-time', '0.12');
  });
});
