// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A container video tool's Run and its inputs' presentations (inner#2261): Run is dimmed and says why while the video is
 * being prepared, once its preparation failed (with a Retry in the panel's note of it), when its transparent playback was too large to
 * pack, and when a transparent HDR result would pass the single-video cap; a usable video runs, naming its selected
 * presentation version, and a video with no presentation for another reason runs as opaque.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReactFlow } from '@xyflow/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  read: { state: 'usable', failure: null as string | null, transparent: false, frameCount: 300, videoFrames: undefined as number | undefined },
  repair: vi.fn(),
  limits: { bitsPerPixel: 8, maxBytes: 2_147_483_648 } as { bitsPerPixel: number; maxBytes: number } | null,
}));

vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@web/spaces/canvas/mini-tool/video/use-input-presentations', async () => {
  const { originalVideoTiming } = await import('@breatic/shared/mini-tools');
  return { useInputPresentations: (_projectId: string, urls: readonly string[]) => ({
    states: new Map(urls.map((url) => [url, h.read.state])),
    failures: new Map(h.read.failure === null ? [] : urls.map((url) => [url, h.read.failure])),
    refs: new Map(urls.map((url) => [url, { toolInputId: 'a'.repeat(64), planSha256: 'b'.repeat(64) }])),
    formats: new Map(urls.map((url) => [url, { width: 1920, height: 1080, transparent: h.read.transparent }])),
    grids: new Map(urls.map((url) => [url, { fps: { numerator: 30, denominator: 1 }, frameCount: h.read.frameCount }])),
    timings: new Map(urls.map((url) => [url, originalVideoTiming({ fps: { numerator: 30, denominator: 1 }, frameCount: h.read.frameCount, realFrameCount: h.read.frameCount, leadFrames: 0 }, h.read.videoFrames)])),
  }) };
});
vi.mock('@web/spaces/canvas/video-presentation/video-presentation-recovery', () => ({
  useVideoPresentationRepair: () => ({ repair: h.repair, repairing: new Set<string>() }),
}));
vi.mock('@web/data/api/canvas', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCachedProresAlphaLimits: () => h.limits,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { toast } from '@web/lib/toast';
import { MiniToolPanelContainer } from '@web/spaces/canvas/mini-tool/MiniToolPanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';

const VIDEO: CanvasNodeView[] = [{ id: 'src', type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: 'a.webm', duration: 10 } }];

/**
 * The panel open on one tool over the video node.
 * @param tool - The tool.
 * @param params - Its params.
 * @param onRun - Run.
 * @returns The tree.
 */
function panel(tool: string, params: Record<string, unknown>, onRun: () => Promise<void>): React.JSX.Element {
  canvasSessions.of('').getState().openMiniTool('src', tool, { sourceContent: 'a.webm', params });
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <ReactFlow nodes={[{ id: 'src', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
          <MiniToolPanelContainer nodes={VIDEO} getLastWriteWasLocal={() => false} onRun={onRun} />
        </ReactFlow>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.read = { state: 'usable', failure: null, transparent: false, frameCount: 300, videoFrames: undefined };
  h.limits = { bitsPerPixel: 8, maxBytes: 2_147_483_648 };
  canvasSessions.of('').getState().closeActivePanel();
});

describe('a container video tool waits on its video', () => {
  it('runs a usable video, naming its selected presentation version', () => {
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.cut', { range: null }, onRun));
    expect(screen.queryByTestId('mini-tool-presentation-notice')).toBeNull();
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).toHaveBeenCalledWith('src', expect.objectContaining({ id: 'video.cut' }),
      expect.objectContaining({ source: expect.objectContaining({ presentationRef: { toolInputId: 'a'.repeat(64), planSha256: 'b'.repeat(64) } }) }), undefined, undefined);
  });

  it('runs a video with no presentation for another reason, as opaque', () => {
    h.read = { ...h.read, state: 'unsupported', failure: 'too_long' };
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.cut', { range: null }, onRun));
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).toHaveBeenCalled();
  });

  it('holds Run while the video is prepared, and says so in the panel', () => {
    h.read = { ...h.read, state: 'waiting-presentation' };
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.cut', { range: null }, onRun));
    expect(screen.getByTestId('mini-tool-presentation-notice').textContent).toBe('Preparing video…');
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).not.toHaveBeenCalled();
    expect(screen.getByTestId('mini-tool-run').getAttribute('aria-disabled')).toBe('true');
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith('Preparing video…');
  });

  it('holds Run once the preparation failed, the panel saying so beside a Retry that prepares again', () => {
    h.read = { ...h.read, state: 'retryable' };
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.speed', { rate: 2 }, onRun));
    const notice = screen.getByTestId('mini-tool-presentation-notice');
    expect(notice.textContent).toContain('Couldn\'t prepare the video');
    expect(notice.contains(screen.getByTestId('mini-tool-presentation-retry'))).toBe(true);
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith('Couldn\'t prepare the video');
    fireEvent.click(screen.getByTestId('mini-tool-presentation-retry'));
    expect(h.repair).toHaveBeenCalledWith('a.webm');
  });

  it('holds Run on a transparent video too large to pack', () => {
    h.read = { ...h.read, state: 'unsupported', failure: 'packed_over_cap' };
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.cut', { range: null }, onRun));
    expect(screen.getByTestId('mini-tool-presentation-notice').textContent).toBe('This video is unsupported by this tool');
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith('This video is unsupported by this tool');
  });
});

describe('HDR on a transparent video', () => {
  it('holds Run past the single-video cap, saying how long it may be', () => {
    h.read = { ...h.read, transparent: true, frameCount: 60 * 30 };
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.hdr', { transfer: 'pq' }, onRun));
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith('This transparent video is too long for HDR at this size: the result can be about 34 seconds at most. Cut it shorter and try again.');
  });

  it('holds Run on a short video whose own frame rate is far past its grid\'s', () => {
    // 20 s of a 240 fps original on its 30 fps grid: the cap at 240 fps is about 4 seconds.
    h.read = { ...h.read, transparent: true, frameCount: 20 * 30, videoFrames: 20 * 240 };
    const onRun = vi.fn(() => Promise.resolve());
    render(panel('video.hdr', { transfer: 'pq' }, onRun));
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith('This transparent video is too long for HDR at this size: the result can be about 4 seconds at most. Cut it shorter and try again.');
  });

  it('says one second in the singular', () => {
    // 1920×1080 at 30 fps, 8 bits a pixel: 93,312,000 bytes hold 1.5 s.
    h.read = { ...h.read, transparent: true, frameCount: 60 * 30 };
    h.limits = { bitsPerPixel: 8, maxBytes: 93_312_000 };
    render(panel('video.hdr', { transfer: 'pq' }, vi.fn(() => Promise.resolve())));
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith('This transparent video is too long for HDR at this size: the result can be about 1 second at most. Cut it shorter and try again.');
  });

  it('runs a transparent video that fits, and an opaque one of any length', () => {
    const onRun = vi.fn(() => Promise.resolve());
    h.read = { ...h.read, transparent: true, frameCount: 10 * 30 };
    const { unmount } = render(panel('video.hdr', { transfer: 'pq' }, onRun));
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    unmount();
    h.read = { ...h.read, transparent: false, frameCount: 600 * 30 };
    render(panel('video.hdr', { transfer: 'pq' }, onRun));
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(onRun).toHaveBeenCalledTimes(2);
  });
});
