// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The clock of the transitions Dialog's preview, on a page that runs right to left (inner#2466). */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { setLocale } from '@breatic/shared';
import type { VideoToolTimelineClip } from '@breatic/shared/mini-tools';

// The server's playback versions are not under test; without them each clip plays its own file.
vi.mock('@web/spaces/timeline/use-timeline-presentations', () => ({
  useTimelinePresentations: () => ({ presentations: new Map() }),
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { transitionTimelineDocument, VideoTimelinePreview } from '@web/spaces/canvas/mini-tool/video/VideoTimelinePreview';
import { setApart } from '@web/test-utils/own-direction';

const A = '60000000-0000-4000-8000-000000000001'; const B = '60000000-0000-4000-8000-000000000002';
const FPS = { numerator: 30, denominator: 1 };
const FORMAT = { width: 960, height: 540, transparent: false };

/**
 * Mount the preview of two 1.6 s clips at frame 30.
 * @returns The transport row it draws its clock in.
 */
function mountClock(): HTMLElement {
  const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
  const clips: VideoToolTimelineClip[] = [A, B].map((inputId, at) => ({ clipId: `50000000-0000-4000-8000-00000000000${at + 1}`, inputId, in: 0, out: 48, transition: { kind: 'cut', duration: 0 } }));
  const value = transitionTimelineDocument(clips, [A, B].map((inputId) => ({ inputId, url: `https://media.example.test/${inputId}.mp4`, mediaInfo })),
    new Map([A, B].map((id) => [id, { fps: FPS, frameCount: 150 }])), new Map([A, B].map((id) => [id, mediaInfo])), new Map([[A, 'Current'], [B, 'Picked']]), FORMAT)!;
  const transport = document.body.appendChild(document.createElement('div'));
  render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><VideoTimelinePreview projectId='70000000-0000-4000-8000-000000000001' value={value} rates={new Map([[A, FPS], [B, FPS]])}
    format={FORMAT} frame={30} onFrame={vi.fn()} seekRef={{ current: null }} transport={transport} /></TooltipProvider></QueryClientProvider>);
  return transport;
}

it('keeps the total length together with its unit', () => {
  const transport = mountClock();
  expect(transport).toHaveTextContent('1.00 / 3.20 s');
  expect(setApart(transport).at(-1)).toMatch(/3\.20 s$/);
});

it.each([['zh-CN', '1.00 / 3.20 秒'], ['ru', '1,00 / 3,20\u00a0с']])('writes the clock with the unit %s uses (inner#2466)', (locale, clock) => {
  setLocale(locale);
  expect(setApart(mountClock()).at(-1)).toBe(clock);
});

it('writes the clock as German does (inner#2466)', () => {
  setLocale('de');
  expect(mountClock()).toHaveTextContent('1,00 / 3,20 s');
});
