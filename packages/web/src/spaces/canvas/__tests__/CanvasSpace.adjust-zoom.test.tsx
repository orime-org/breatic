// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening an adjust brings the camera close (inner#1303 §6.1, inner#1615): to the picture's own pixels or the width a
 * video's node records, whether or not the video's player has loaded; another tool leaves the camera alone.
 */

import type * as React from 'react';
import type * as MenuModule from '@web/spaces/canvas/NodeContextMenu';
import type * as VideoNodeModule from '@web/spaces/canvas/nodes/VideoNode';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeModelCatalog } from '@breatic/shared';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { MEDIA_FRAME_PX } from '@web/spaces/canvas/group-geometry';
import { addNode } from '@web/data/yjs/canvas-space';
import { docName, destroyDoc, getDoc } from '@web/data/yjs/manager';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import { modelsApi } from '@web/data/api/models';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { canvasSessions } from '@web/stores/canvas-session';
import { useCanvasStore } from '@web/stores/canvas';
import { useCurrentUserStore } from '@web/stores/current-user';

const PROJECT = '31000000-0000-4000-8000-000000000001';
const SPACE = '31000000-0000-4000-8000-000000000002';
const NODE = '31000000-0000-4000-8000-000000000003';
const NODE_WIDTH = 288;
const MEDIA_WIDTH = NODE_WIDTH - MEDIA_FRAME_PX;

// The menu's submenus open on a real pointer only; what a press in them does is the canvas's own.
const pick = vi.hoisted(() => ({ tool: (_toolId: string): void => undefined }));
vi.mock('@web/spaces/canvas/NodeContextMenu', async (original) => ({
  ...(await original<typeof MenuModule>()),
  NodeContextMenu: ({ onTool }: { onTool: (toolId: string) => void }) => {
    pick.tool = onTool;
    return null;
  },
}));

// A video node while its player loads: nothing on it is a media element yet.
vi.mock('@web/spaces/canvas/nodes/VideoNode', async (original) => ({ ...(await original<typeof VideoNodeModule>()), VideoNode: () => <div /> }));

/** Tells what it watches its size once, as a browser does when the watch starts. */
class MeasuringObserver {
  constructor(private readonly tell: ResizeObserverCallback) {}
  observe(target: Element): void {
    queueMicrotask(() => act(() => this.tell([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver)));
  }
  unobserve(): void {}
  disconnect(): void {}
}

/** The scale of a CSS transform, which jsdom has no matrix for. */
class ScaleMatrix {
  readonly m22: number;
  constructor(transform: string) { this.m22 = Number(/scale\(([\d.]+)\)/u.exec(transform)?.[1] ?? 1); }
}

/** Mount the canvas holding one node, and open a tool on it from its menu. */
async function openTool(type: 'image' | 'video', width: number, toolId: string): Promise<void> {
  const content = `https://assets.example.test/source.${type === 'image' ? 'png' : 'mp4'}`;
  addNode(PROJECT, SPACE, { id: NODE, type, position: { x: 0, y: 0 }, data: { content, name: 'source', mediaWidth: width, mediaHeight: width / 2, locked: false, createdBy: 'author', createdAt: 0, attachments: [] } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={{ provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null }}><CanvasSpace projectId={PROJECT} spaceId={SPACE} readOnly={false} myRole='editor' /></SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>);
  const node = await waitFor(() => {
    const shell = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${NODE}"]`);
    expect(shell?.style.visibility).toBe('visible');
    return shell!;
  });
  fireEvent.contextMenu(node);
  act(() => pick.tool(toolId));
  await waitFor(() => expect(canvasSessions.of(SPACE).getState().miniTool?.toolId).toBe(toolId));
}

/** The canvas's zoom. */
function zoom(): number {
  return Number(/scale\(([\d.]+)\)/u.exec(document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform)?.[1]);
}

beforeEach(() => {
  useCanvasStore.getState().reset();
  getDoc(docName.canvasSpace(PROJECT, SPACE));
  useCurrentUserStore.getState().setUser({ id: 'author', name: 'Author', email: 'author@example.test', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(modelsApi, 'list').mockResolvedValue(sanitizeModelCatalog({}));
  vi.stubGlobal('ResizeObserver', MeasuringObserver);
  vi.stubGlobal('DOMMatrixReadOnly', ScaleMatrix);
  const isNode = (el: Element): boolean => el.classList.contains('react-flow__node');
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return isNode(this) ? NODE_WIDTH : 4000; });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return isNode(this) ? 144 : 4000; });
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1144);
});
afterEach(() => {
  cleanup();
  canvasSessions.of(SPACE).getState().closeActivePanel();
  destroyDoc(docName.canvasSpace(PROJECT, SPACE));
  vi.restoreAllMocks();
});

describe('opening a tool on a node', () => {
  it('zooms a video adjust to the width its node records before its player has loaded', async () => {
    await openTool('video', 1144, 'video.adjust');
    await waitFor(() => expect(zoom()).toBeCloseTo(1144 / MEDIA_WIDTH, 2), { timeout: 5000 });
  });

  it('zooms a picture adjust to the picture’s own pixels', async () => {
    await openTool('image', 1144, 'image.adjust');
    await waitFor(() => expect(zoom()).toBeCloseTo(1144 / MEDIA_WIDTH, 2), { timeout: 5000 });
  });

  it('leaves the camera alone for another tool', async () => {
    await openTool('video', 1144, 'video.crop');
    const before = zoom();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(zoom()).toBe(before);
  });
});
