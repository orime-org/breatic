// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The audio cut's playhead comes from the open audio node's player (inner#2263 design §5.2, §6.1 audio binding): the
 * container takes `audioBindings`, a map from node id to `{ presentedTime, onSeek }`, and hands the open node's entry to
 * the panel's time strip, so the strip shows the playhead and a press on it seeks that player.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlow } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/spaces/canvas/mini-tool/use-audio-peaks', () => ({ useAudioPeaks: () => ({ kind: 'missing' }) }));

import { TooltipProvider } from '@web/components/ui/tooltip';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { MiniToolPanelContainer } from '@web/spaces/canvas/mini-tool/MiniToolPanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';

const NODES: CanvasNodeView[] = [{ id: 'aud', type: 'audio', position: { x: 0, y: 0 }, data: { handling: false, content: 'https://cdn/a.m4a', duration: 6, sizeBytes: 1_000 } }];

beforeEach(() => {
  canvasSessions.of('').getState().closeActivePanel();
  canvasSessions.of('').getState().openMiniTool('aud', 'audio.cut', { sourceContent: 'https://cdn/a.m4a', params: { range: { start: 1, end: 3 } } });
});
afterEach(() => { cleanup(); canvasSessions.clear(); });

describe('the audio cut reads its playhead from the audio node', () => {
  it('shows the player time on the strip and seeks the player on a press', () => {
    const onSeek = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <ReactFlow nodes={[{ id: 'aud', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
            <MiniToolPanelContainer nodes={NODES} getLastWriteWasLocal={() => false} onRun={vi.fn(async () => undefined)}
              audioBindings={new Map([['aud', { presentedTime: 2, onSeek }]])} />
          </ReactFlow>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('video-playback-head').style.left).toBe(`${(2 / 6) * 100}%`);
    const track = screen.getByTestId('video-playback-track');
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 120, bottom: 48, width: 120, height: 48, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(track, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 100, pointerId: 1 });
    expect(onSeek).toHaveBeenCalledWith(5);
  });
});
