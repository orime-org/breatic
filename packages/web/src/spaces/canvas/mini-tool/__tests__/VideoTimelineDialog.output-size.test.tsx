// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 transitions Dialog (execution design §13.5 output profile and placement and preview rows; frames-split §7.17 transition output
 * profile row): the preview frame is the export's output frame. The export takes an opaque output's odd sides down to even
 * (`transitionOutputProfile`), so an opaque first clip of 853×480 exports at 852×480 and the Dialog's preview format and
 * composition size say 852×480 too; a transparent output keeps its odd sides. The size comes from the shared
 * `transitionOutputSize(firstDisplay, alpha)` the profile uses, not from a copy of the rule in web. The GL preview is
 * replaced by a stub that records the format it is given (jsdom cannot draw it).
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import type { VideoPlanGrid, VideoToolDraftById } from '@breatic/shared/mini-tools';

const preview = vi.hoisted(() => ({ formats: [] as unknown[] }));
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/mini-tool/video/VideoTimelinePreview', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  VideoTimelinePreview: (props: { format: unknown }) => { preview.formats.push(props.format); return null; },
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { setApart } from '@web/test-utils/own-direction';
import { VideoTimelineDialog } from '../video/VideoTimelineDialog';

type Draft = VideoToolDraftById['video.transitions'];

const HOST = '10000000-0000-4000-8000-000000000001';
const CURRENT_INPUT = '60000000-0000-4000-8000-000000000001';
const PICKED_INPUT = '60000000-0000-4000-8000-000000000002';
const media = (width: number, height: number): { width: number; height: number; duration: number; mimeType: string } => ({ width, height, duration: 5, mimeType: 'video/mp4' });
const GRID: VideoPlanGrid = { fps: { numerator: 30, denominator: 1 }, frameCount: 150 };

/**
 * A two-clip transitions draft whose first clip has this display size.
 * @param width - The first clip's width.
 * @param height - The first clip's height.
 * @returns The draft.
 */
function draftOf(width: number, height: number): Draft {
  const source = { nodeId: HOST, canonicalURL: 'https://media.example.test/a.mp4', mediaInfo: media(width, height) };
  return {
    version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source,
    inputs: [
      { inputId: CURRENT_INPUT, url: source.canonicalURL, mediaInfo: source.mediaInfo, sourceNodeId: HOST },
      { inputId: PICKED_INPUT, url: 'https://media.example.test/b.mp4', mediaInfo: media(640, 360), sourceNodeId: '10000000-0000-4000-8000-000000000002' },
    ],
    params: { clips: [
      { clipId: '50000000-0000-4000-8000-000000000001', inputId: CURRENT_INPUT, in: 0, out: 120, transition: { kind: 'fade', duration: 0.5 } },
      { clipId: '50000000-0000-4000-8000-000000000002', inputId: PICKED_INPUT, in: 0, out: 120, transition: { kind: 'cut', duration: 0 } },
    ] },
  };
}

/**
 * Mounts the open Dialog with each input's display format.
 * @param width - The first clip's display width.
 * @param height - The first clip's display height.
 * @param transparent - Whether the first clip is transparent.
 * @param grid - Both clips' grid.
 */
function open(width: number, height: number, transparent: boolean, grid = GRID): void {
  const formats = new Map([[CURRENT_INPUT, { width, height, transparent }], [PICKED_INPUT, { width: 640, height: 360, transparent: false }]]);
  render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><VideoTimelineDialog projectId='01000000-0000-4000-8000-000000000001' open onOpenChange={vi.fn()} draft={draftOf(width, height)} onChange={vi.fn()}
    inputNames={new Map([[CURRENT_INPUT, 'Current'], [PICKED_INPUT, 'Picked']])} disabled={false} onRun={vi.fn()} inputGrids={new Map([[CURRENT_INPUT, grid], [PICKED_INPUT, grid]])} inputFormats={formats} /></TooltipProvider></QueryClientProvider>);
}

beforeEach(() => { preview.formats = []; });

describe('the transitions preview frame is the export output frame (§13.5; frames-split §7.17)', () => {
  it('shows an opaque 853×480 first clip on the 852×480 frame the export writes', () => {
    open(853, 480, false);
    expect(preview.formats.at(-1)).toEqual({ width: 852, height: 480, transparent: false });
    expect(screen.getByText(/852 × 480/)).toBeInTheDocument();
    expect(screen.queryByText(/853 × 480/)).toBeNull();
  });

  it('keeps the odd sides of a transparent output', () => {
    open(853, 481, true);
    expect(preview.formats.at(-1)).toEqual({ width: 853, height: 481, transparent: true });
    expect(screen.getByText(/853 × 481/)).toBeInTheDocument();
  });

  it('sets the composition line and the clip\'s in and out apart (inner#2466)', () => {
    open(1920, 1080, false);
    const lines = ['1920 × 1080 · 30 fps · 7.50 s', '0.00 s → 4.00 s'];
    const dialog = screen.getByTestId('video-timeline-dialog');
    for (const line of lines) expect(dialog).toHaveTextContent(line);
    expect(setApart(dialog)).toEqual(expect.arrayContaining(lines));
  });

  it('writes its rate, lengths, limit and length box as German does (inner#2466)', () => {
    setLocale('de');
    open(1920, 1080, false);
    const dialog = screen.getByTestId('video-timeline-dialog');
    expect.soft(setApart(dialog)).toEqual(expect.arrayContaining(['1920 × 1080 · 30 fps · 7,50\u00a0s', '5,00\u00a0s', '4,00\u00a0s', '0,00\u00a0s → 4,00\u00a0s']));
    expect.soft(screen.getByTestId('video-clip-overlap')).toHaveValue('0,5');
    expect.soft(screen.getByTestId('video-clip-overlap-message')).toHaveTextContent(t('canvas.miniTool.videoUI.overlapLimit', { limit: '2,00 s' }));
  });

  it.each([
    ['zh-CN', '1920 × 1080 · 30 fps · 7.50 秒', ['5.00 秒', '4.00 秒', '0.00 秒 → 4.00 秒'], '2.00 秒'],
    ['ru', '1920 × 1080 · 30 кадр/с · 7,50\u00a0с', ['5,00\u00a0с', '4,00\u00a0с', '0,00\u00a0с → 4,00\u00a0с'], '2,00\u00a0с'],
  ])('writes its rate, its lengths and the overlap\'s limit with the units %s uses (inner#2466)', (locale, composition, lengths, limit) => {
    setLocale(locale);
    open(1920, 1080, false);
    expect.soft(setApart(screen.getByTestId('video-timeline-dialog'))).toContain(composition);
    expect.soft(setApart(screen.getByTestId('video-clip-lengths'))).toEqual(lengths);
    expect.soft(screen.getByTestId('video-clip-overlap-message').textContent).toBe(t('canvas.miniTool.videoUI.overlapLimit', { limit }));
  });

  it.each(INTERFACE_LOCALE_CODES)('names a frame rate in %s (inner#2466)', (locale) => {
    setLocale(locale);
    const units: Partial<Record<string, string>> = { ru: 'кадр/с', uk: 'кадр/с', ar: 'إطار/ث' };
    expect(t('canvas.miniTool.videoUI.framesPerSecond', { fps: '30' }).replace(/\s/g, ' ')).toBe(`30 ${units[locale] ?? 'fps'}`);
  });

  it.each([['en', '29.97 fps'], ['de', '29,97 fps']])('writes a rate that is not whole as %s does (inner#2466)', (locale, rate) => {
    setLocale(locale);
    open(1920, 1080, false, { fps: { numerator: 30000, denominator: 1001 }, frameCount: 150 });
    expect(screen.getByText(/1920 × 1080/)).toHaveTextContent(`1920 × 1080 · ${rate} · `);
  });
});
