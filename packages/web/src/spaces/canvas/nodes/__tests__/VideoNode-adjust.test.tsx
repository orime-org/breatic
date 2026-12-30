// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** inner#1615 design 4.1: a video node paints the open adjust over its player, under the controls, once it is ready. */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultAdjustValue } from '@breatic/shared';

import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { VideoNode } from '@web/spaces/canvas/nodes/VideoNode';
import type { VideoPresentationSource, VideoRendererCallbacks } from '@web/spaces/canvas/video-presentation/types';
import { videoPresentationQuery } from '@web/spaces/canvas/video-presentation/video-presentation-query';
import { canvasSessions } from '@web/stores/canvas-session';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { presentedBinding, presentedBundle, presentedResponse } from '@web/test-utils/video-presentation';
import type * as RequestModule from '@web/data/api/request';
import type * as RendererModule from '@web/spaces/canvas/video-presentation/create-video-renderer';

const renderer = vi.hoisted(() => ({ ready: null as (() => void) | null }));
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof RequestModule>()),
  apiGet: vi.fn(() => new Promise<never>(() => undefined)),
}));
vi.mock('@web/spaces/canvas/video-presentation/create-video-renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof RendererModule>()),
  createVideoRenderer: vi.fn((host: HTMLElement, _source: VideoPresentationSource, callbacks: VideoRendererCallbacks) => {
    const element = document.createElement('video');
    element.requestVideoFrameCallback = () => 1;
    host.append(element);
    renderer.ready = () => callbacks.ready(element, element);
    return { dispose: () => element.remove() };
  }),
}));

const PROJECT = '60000000-0000-4000-8000-000000000013';
const ORIGINAL = 'https://assets.example.test/node/source.mov';
let client: QueryClient;

beforeEach(() => {
  canvasSessions.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});
afterEach(() => { client.clear(); vi.restoreAllMocks(); });

describe('the video adjust on its node', () => {
  it('lies over the player under its controls, once the player is ready', async () => {
    client.setQueryData(videoPresentationQuery({ projectId: PROJECT, canonicalURL: ORIGINAL, active: true }).queryKey, presentedResponse(presentedBinding(ORIGINAL), { presentation: presentedBundle(ORIGINAL) }));
    act(() => canvasSessions.of('space-1').getState().openMiniTool('n1', 'video.adjust', { sourceContent: ORIGINAL, params: { value: defaultAdjustValue } }));
    renderWithTooltips(<QueryClientProvider client={client}><ReactFlowProvider><CanvasContext.Provider value={{ projectId: PROJECT, spaceId: 'space-1', readOnly: false, myRole: 'owner', caretProvider: null }}>
      <NodeIdContext.Provider value='n1'><VideoNode data={{ handling: false, content: ORIGINAL } as React.ComponentProps<typeof VideoNode>['data']} /></NodeIdContext.Provider>
    </CanvasContext.Provider></ReactFlowProvider></QueryClientProvider>);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
    await act(async () => { renderer.ready?.(); await Promise.resolve(); });
    expect(screen.getByTestId('video-tool-overlay-host').contains(screen.getByTestId('video-adjust-preview'))).toBe(true);
  });
});
