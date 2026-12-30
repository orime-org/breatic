// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening a panorama from its node's menu (inner#1696): the item is greyed on any picture but a 2:1 one, a view-only
 * member may look and not save, and what is saved comes from the node it was opened on.
 */

import type * as React from 'react';
import type * as CanvasModule from '@web/data/yjs/canvas-space';
import type { MiniToolRun } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeModelCatalog } from '@breatic/shared';

const saved = vi.hoisted(() => ({ calls: [] as { nodeId: string; userId: string; canEdit: () => boolean; onBuilt: MiniToolRun['onBuilt'] }[] }));
vi.mock('@web/spaces/canvas/panorama/save-panorama-views', () => ({
  savePanoramaViews: async (source: (typeof saved.calls)[number]) => { saved.calls.push(source); },
}));
vi.mock('@web/spaces/canvas/panorama/panorama-scene', () => ({
  createPanoramaScene: (_canvas: unknown, { onReady }: { onReady: () => void }) => {
    queueMicrotask(onReady);
    return { draw: vi.fn(), shoot: () => [], dispose: vi.fn() };
  },
}));
vi.mock('@web/data/yjs/canvas-space', async (original) => ({ ...(await original<typeof CanvasModule>()), useCanvasSpace: vi.fn() }));

import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { addNode, readNodes, useCanvasSpace } from '@web/data/yjs/canvas-space';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import { modelsApi } from '@web/data/api/models';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { useCanvasStore } from '@web/stores/canvas';
import { useCurrentUserStore } from '@web/stores/current-user';

const PROJECT = '41000000-0000-4000-8000-000000000001';
const SPACE = '41000000-0000-4000-8000-000000000002';
const SOURCE = '41000000-0000-4000-8000-000000000003';
let client: QueryClient;

/**
 * Mounts the canvas with one picture and right-clicks it.
 * @param size - The picture's pixel size.
 * @param readOnly - Whether the person may only read.
 * @returns Shows the canvas again to someone who may only read.
 */
function openMenu(size: { mediaWidth?: number; mediaHeight?: number }, readOnly = false): () => void {
  addNode(PROJECT, SPACE, { id: SOURCE, type: 'image', position: { x: 30, y: 40 }, data: { content: 'https://assets.example.test/room.png', name: 'Room', ...size, mimeType: 'image/png', locked: false, createdBy: 'author', createdAt: 0, attachments: [] } });
  vi.mocked(useCanvasSpace).mockReturnValue({ nodes: readNodes(getDoc(docName.canvasSpace(PROJECT, SPACE))), edges: [], undo: vi.fn(), redo: vi.fn(), canUndo: false, canRedo: false, getLastWriteWasLocal: () => true, deletedByPeer: () => false });
  const page = (reads: boolean): React.JSX.Element => <QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={{ provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null }}><CanvasSpace projectId={PROJECT} spaceId={SPACE} readOnly={reads} myRole={reads ? 'viewer' : 'editor'} /></SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>;
  const { rerender } = render(page(readOnly));
  act(() => {
    document.querySelector(`.react-flow__node[data-id="${SOURCE}"]`)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
  return () => rerender(page(true));
}

beforeEach(() => {
  saved.calls.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useCanvasStore.getState().reset();
  useCurrentUserStore.getState().setUser({ id: 'author', name: 'Author', email: 'author@example.test', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(modelsApi, 'list').mockResolvedValue(sanitizeModelCatalog({}));
});
afterEach(() => { cleanup(); client.clear(); destroyDoc(docName.canvasSpace(PROJECT, SPACE)); vi.restoreAllMocks(); });

describe('looking around a panorama from its node', () => {
  it('opens it from the menu, and saves from the node it was opened on', async () => {
    openMenu({ mediaWidth: 4096, mediaHeight: 2048 });
    fireEvent.click(screen.getByTestId('node-menu-view-panorama'));
    const save = await screen.findByTestId('panorama-save-view');
    await vi.waitFor(() => expect(save).not.toBeDisabled());
    fireEvent.click(save);
    await vi.waitFor(() => expect(saved.calls).toHaveLength(1));
    expect(saved.calls[0]).toMatchObject({ nodeId: SOURCE, userId: 'author' });
    expect(saved.calls[0].canEdit()).toBe(true);
  });

  it('selects what was saved, and saves nothing once the person may no longer edit', async () => {
    const readOnly = openMenu({ mediaWidth: 4096, mediaHeight: 2048 });
    fireEvent.click(screen.getByTestId('node-menu-view-panorama'));
    const save = await screen.findByTestId('panorama-save-view');
    await vi.waitFor(() => expect(save).not.toBeDisabled());
    fireEvent.click(save);
    await vi.waitFor(() => expect(saved.calls).toHaveLength(1));
    const chosen = (): boolean => document.querySelector(`.react-flow__node[data-id="${SOURCE}"]`)?.classList.contains('selected') ?? false;
    act(() => document.querySelector<HTMLElement>('.react-flow__pane')?.click());
    expect(chosen()).toBe(false);

    act(() => saved.calls[0].onBuilt([{ id: SOURCE, position: { x: 30, y: 40 }, width: 288, height: 162 }], undefined));
    expect(chosen()).toBe(true);
    readOnly();
    expect(saved.calls[0].canEdit()).toBe(false);
  });

  it('lets a view-only member look around without offering to save', async () => {
    openMenu({ mediaWidth: 4096, mediaHeight: 2048 }, true);
    fireEvent.click(screen.getByTestId('node-menu-view-panorama'));
    expect(await screen.findByTestId('panorama-canvas')).toBeInTheDocument();
    expect(screen.queryByTestId('panorama-save-view')).toBeNull();
    expect(screen.queryByTestId('panorama-save-around')).toBeNull();
  });

  it.each([
    ['another shape', { mediaWidth: 1920, mediaHeight: 1080 }, false],
    ['no size read yet', {}, false],
    ['another shape, to a view-only member', { mediaWidth: 1920, mediaHeight: 1080 }, true],
  ])('greys it on a picture with %s', (_name, size, readOnly) => {
    openMenu(size, readOnly);
    const item = screen.getByTestId('node-menu-view-panorama');
    expect(item).toHaveAttribute('data-disabled');
    fireEvent.click(item);
    expect(screen.queryByTestId('panorama-canvas')).toBeNull();
  });
});
