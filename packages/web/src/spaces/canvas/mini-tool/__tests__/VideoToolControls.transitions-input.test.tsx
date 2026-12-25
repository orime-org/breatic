// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 the transitions panel's two clips: both rows show their picture at one size, the current video's read from its
 * node (`inputCovers`, by input id) since its draft input holds none, and the slot's own text never carries the picked
 * node's name, whose length would set the tile's width.
 */

import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setLocale } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';

import { setApart } from '@web/test-utils/own-direction';
import { VideoToolControls } from '../video/VideoToolControls';

const CURRENT = '60000000-0000-4000-8000-000000000001'; const PICKED = '60000000-0000-4000-8000-000000000002';
const HOST = '10000000-0000-4000-8000-000000000001';
const LONG = 'A very long node name that would not fit a panel of three hundred and forty two pixels';
const source = { nodeId: HOST, canonicalURL: 'https://media.example.test/a.mp4', mediaInfo: { width: 960, height: 540, duration: 6, mimeType: 'video/mp4' } };
const draft: VideoToolDraftById['video.transitions'] = {
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source,
  inputs: [
    { inputId: CURRENT, url: source.canonicalURL, mediaInfo: source.mediaInfo, sourceNodeId: HOST },
    { inputId: PICKED, url: 'https://media.example.test/b.mp4', cover: 'https://media.example.test/b.jpg', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } },
  ],
  params: { clips: [
    { clipId: '50000000-0000-4000-8000-000000000001', inputId: CURRENT, in: 0, out: 180, transition: { kind: 'cut', duration: 0 } },
    { clipId: '50000000-0000-4000-8000-000000000002', inputId: PICKED, in: 0, out: 150, transition: { kind: 'cut', duration: 0 } },
  ] },
};

/**
 * Mounts the transitions panel's controls.
 * @param extra - Props over the defaults.
 */
function mount(extra: object = {}): void {
  const props: object = { toolId: 'video.transitions', draft, analyses: [], grid: null, presentedTime: 0, disabled: false, pickingSlot: null,
    inputNames: new Map([[CURRENT, 'Video'], [PICKED, LONG]]), onPick: vi.fn(), onAnalyse: vi.fn(), analysing: false, onChange: vi.fn(), ...extra };
  render(<VideoToolControls {...(props as React.ComponentProps<typeof VideoToolControls>)} />);
}

describe('the transitions panel\'s clips', () => {
  it('shows the current video\'s picture beside the picked one, both the same size', () => {
    mount({ inputCovers: new Map([[CURRENT, 'https://media.example.test/a.jpg']]) });
    const pictures = screen.getAllByTestId('video-timeline-clip-summary').map((row) => row.querySelector('img'));
    expect(pictures.map((img) => img?.getAttribute('src'))).toEqual(['https://media.example.test/a.jpg', 'https://media.example.test/b.jpg']);
    for (const img of pictures) for (const name of ['h-8', 'w-14']) expect(img!.classList.contains(name), name).toBe(true);
  });

  it('keeps a clip without a picture as tall as the others', () => {
    mount();
    const box = screen.getAllByTestId('video-timeline-clip-summary')[0]!.firstElementChild!;
    for (const name of ['h-8', 'w-14']) expect(box.classList.contains(name), name).toBe(true);
  });

  it('sets each clip\'s length apart with its unit (inner#2466)', () => {
    const grid = { fps: { numerator: 30, denominator: 1 }, frameCount: 180 };
    mount({ inputGrids: new Map([[CURRENT, grid], [PICKED, grid]]) });
    // A name beside it may be set apart too; the length is the last part of its row.
    expect(screen.getAllByTestId('video-timeline-clip-summary').map((row) => setApart(row).at(-1))).toEqual(['6.00 s', '5.00 s']);
  });

  it('writes each clip\'s length as German does (inner#2466)', () => {
    setLocale('de');
    const grid = { fps: { numerator: 24, denominator: 1 }, frameCount: 180 };
    mount({ inputGrids: new Map([[CURRENT, grid], [PICKED, grid]]) });
    expect(screen.getAllByTestId('video-timeline-clip-summary').map((row) => setApart(row).at(-1))).toEqual(['7,50\u00a0s', '6,25\u00a0s']);
  });

  it.each([['zh-CN', ['6.00 秒', '5.00 秒']], ['ru', ['6,00\u00a0с', '5,00\u00a0с']]])('writes each clip\'s length with the unit %s uses (inner#2466)', (locale, lengths) => {
    setLocale(locale);
    const grid = { fps: { numerator: 30, denominator: 1 }, frameCount: 180 };
    mount({ inputGrids: new Map([[CURRENT, grid], [PICKED, grid]]) });
    expect(screen.getAllByTestId('video-timeline-clip-summary').map((row) => setApart(row).at(-1))).toEqual(lengths);
  });

  it('names the picked video in its row and not in the slot', () => {
    mount();
    expect(screen.getAllByTestId('video-timeline-clip-summary')[1]).toHaveTextContent(LONG);
    expect(screen.getByTestId('video-timeline-input')).not.toHaveTextContent(LONG);
  });
});
