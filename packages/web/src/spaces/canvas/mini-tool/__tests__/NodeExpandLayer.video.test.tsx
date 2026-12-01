// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 restore DD row "NodeExpandLayer video branch" (canvas design §4 expand row): while video expansion is open,
 * the node's own video and its controls stay visible, so the layer paints no cover over them, and it records where the
 * node shows the canonical display (`useVideoDisplayGeometry`), the packed renderer's canvas for a transparent video.
 * Image expansion keeps main's cover over the picture (`NodeExpandLayer.test.tsx`).
 *
 * The harness lays every media element out at 400x300, at the node wrapper's origin.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { modelsApi } from '@web/data/api';
import { cropCanvas, installLayout } from '@web/spaces/canvas/crop/__tests__/crop-harness';
import { canvasSessions } from '@web/stores/canvas-session';

const SRC = 'https://assets.example.test/canonical.webm';

beforeEach(() => { installLayout(); canvasSessions.clear(); vi.spyOn(modelsApi, 'list').mockReturnValue(new Promise(() => {})); });
afterEach(() => { vi.restoreAllMocks(); canvasSessions.clear(); });

/**
 * Renders one node and opens a tool with an expanded frame on it.
 * @param kind - The node's media.
 * @param toolId - The expand tool.
 */
function open(kind: 'video' | 'alpha-video' | 'img', toolId: 'video.expand' | 'image.expand'): void {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{cropCanvas([{ id: 'n1', kind, src: SRC }], null)}</QueryClientProvider>);
  // A plain video is marked as the canonical display by the player; the alpha surface marks itself.
  if (kind === 'video') screen.getByTestId('media-element').setAttribute('data-canonical-video-display', SRC);
  act(() => {
    const session = canvasSessions.of('').getState();
    session.openMiniTool('n1', toolId, { sourceContent: SRC, params: {} });
    session.setMiniToolSourceSize({ width: 1600, height: 1000 });
    session.setExpand({ frame: { x: -0.5, y: -0.5, width: 2, height: 2 }, ratio: 'free' });
  });
}

describe('NodeExpandLayer on a video node', () => {
  it.each(['video', 'alpha-video'] as const)('records the canonical %s display and paints no cover over it', async (kind) => {
    open(kind, 'video.expand');
    await vi.waitFor(() => expect(canvasSessions.of('').getState().miniTool?.expand?.view).toEqual({ at: { x: 0, y: 0 }, box: { width: 400, height: 300 }, src: SRC }));
    expect(screen.getByTestId('media-element')).toBeInTheDocument();
    expect(screen.queryByTestId('mini-tool-expand-cover')).toBeNull();
  });

  it('still covers the picture of an image node', async () => {
    open('img', 'image.expand');
    await vi.waitFor(() => expect(screen.getByTestId('mini-tool-expand-cover')).toBeInTheDocument());
  });
});
