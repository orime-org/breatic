// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * First frame and Last frame in a video node's menu (inner#1697 design §8):
 * one press makes the connected image node and asks for that frame, and both
 * stay greyed until the video has a selected version to take a frame from,
 * a press before that saying what it is waiting for.
 */

import type * as React from 'react';
import type * as CanvasModule from '@web/data/yjs/canvas-space';
import type * as ApiModule from '@web/data/api/mini-tools';
import type * as VideoNodeModule from '@web/spaces/canvas/nodes/VideoNode';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@locales/en.json';
import { sanitizeModelCatalog } from '@breatic/shared';
import type { MiniToolPlannedRequest } from '@breatic/shared/mini-tools';

vi.mock('@web/data/yjs/canvas-space', async (original) => ({ ...(await original<typeof CanvasModule>()), useCanvasSpace: vi.fn() }));
vi.mock('@web/spaces/canvas/nodes/VideoNode', async (original) => ({ ...(await original<typeof VideoNodeModule>()), VideoNode: () => <div /> }));
vi.mock('@web/data/api/mini-tools', async (original) => { const actual = await original<typeof ApiModule>(); return { ...actual, miniToolsApi: { ...actual.miniToolsApi, runPlanned: vi.fn() } }; });

import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { NODE_STEP } from '@web/spaces/canvas/drop-layout';
import { miniToolsApi } from '@web/data/api/mini-tools';
import { modelsApi } from '@web/data/api/models';
import * as request from '@web/data/api/request';
import { addNode, nodeDataMap, readEdges, readNodes, useCanvasSpace } from '@web/data/yjs/canvas-space';
import { destroyDoc, docName, getDoc } from '@web/data/yjs/manager';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { presentedBinding, presentedDisplay, presentedPreparation, presentedResponse, PRESENTED, seedUsablePresentation } from '@web/test-utils/video-presentation';
import { toast } from '@web/lib/toast';
import { videoPresentationQueryKey } from '@web/spaces/canvas/video-presentation/video-presentation-query';
import { canvasSessions } from '@web/stores/canvas-session';
import { useCanvasStore } from '@web/stores/canvas';
import { useCurrentUserStore } from '@web/stores/current-user';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';

const PROJECT = '41000000-0000-4000-8000-000000000001';
const SPACE = '41000000-0000-4000-8000-000000000002';
const SOURCE = '41000000-0000-4000-8000-000000000003';
const URL = 'https://assets.example.test/canonical.webm';
const NAME = docName.canvasSpace(PROJECT, SPACE);
let client: QueryClient;

/**
 * Mount the canvas on one video node and open its menu.
 * @param over - Fields of the node's data.
 */
function openMenu(over: Record<string, unknown> = {}): void {
  addNode(PROJECT, SPACE, { id: SOURCE, type: 'video', position: { x: 30, y: 40 }, data: { content: URL, name: 'ORIGINAL', mediaWidth: 400, mediaHeight: 200, duration: 3, mimeType: 'video/webm', locked: false, createdBy: 'author', createdAt: 0, attachments: [], ...over } } as never);
  vi.mocked(useCanvasSpace).mockReturnValue({ nodes: readNodes(getDoc(NAME)), edges: [], undo: vi.fn(), redo: vi.fn(), canUndo: false, canRedo: false, getLastWriteWasLocal: () => true, deletedByPeer: () => false });
  render(<QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={{ provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null }}><CanvasSpace projectId={PROJECT} spaceId={SPACE} readOnly={false} myRole='editor' /></SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>);
  rightClick();
}

/** Open the node's menu. */
function rightClick(): void {
  act(() => { document.querySelector(`.react-flow__node[data-id="${SOURCE}"]`)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
}

const bodies = (): MiniToolPlannedRequest[] => vi.mocked(miniToolsApi.runPlanned).mock.calls.map(([body]) => body);

beforeEach(() => {
  vi.clearAllMocks();
  resetRunOnceForTests();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  useCanvasStore.getState().reset();
  useCurrentUserStore.getState().setUser({ id: 'author', name: 'Author', email: 'author@example.test', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(modelsApi, 'list').mockResolvedValue(sanitizeModelCatalog({}));
  vi.mocked(miniToolsApi.runPlanned).mockReturnValue(new Promise(() => undefined));
});
afterEach(() => { cleanup(); client.clear(); canvasSessions.clear(); destroyDoc(NAME); resetRunOnceForTests(); vi.restoreAllMocks(); });

describe('First frame and Last frame', () => {
  it('make one connected image node each, even pressed right after each other, and open no panel', async () => {
    seedUsablePresentation(client, PROJECT, URL, { display: presentedDisplay(96, 64, 75) });
    openMenu();
    fireEvent.click(screen.getByTestId('node-menu-first-frame'));
    rightClick();
    fireEvent.click(screen.getByTestId('node-menu-last-frame'));
    await waitFor(() => expect(bodies()).toHaveLength(2));
    expect(bodies().map((body) => [body.tool, body.outputs[0]!.recipe, body.presentation_ref])).toEqual([
      ['video.extract-frames', { kind: 'frame', frameIndex: 0 }, { source: { toolInputId: PRESENTED.toolInputId, planSha256: PRESENTED.planSha256 } }],
      ['video.extract-frames', { kind: 'frame', frameIndex: 74 }, { source: { toolInputId: PRESENTED.toolInputId, planSha256: PRESENTED.planSha256 } }],
    ]);
    const made = bodies().map((body) => body.outputs[0]!.nodeId);
    const doc = getDoc(NAME);
    expect(readNodes(doc).filter((node) => node.id !== SOURCE).map((node) => [node.id, node.type])).toEqual(expect.arrayContaining(made.map((id) => [id, 'image'])));
    expect(made.map((id) => nodeDataMap(doc, id)?.get('name'))).toEqual(['FIRST-FRAME-ORIGINAL', 'LAST-FRAME-ORIGINAL']);
    expect(readEdges(doc).map((edge) => [edge.source, edge.target]).sort()).toEqual(made.map((id) => [SOURCE, id]).sort());
    expect(canvasSessions.of(SPACE).getState().panelKind).toBeNull();
    // The last frame stands under the first, so neither covers the other.
    const [first, last] = made.map((id) => readNodes(doc).find((node) => node.id === id)!.position);
    expect(last).toEqual({ x: first!.x, y: first!.y + NODE_STEP.y });
  });

  it('are greyed on an empty video', () => {
    openMenu({ content: '' });
    for (const id of ['first', 'last']) expect(screen.getByTestId(`node-menu-${id}-frame`)).toHaveAttribute('data-disabled');
  });

  it.each([
    ['is still being made ready', null, en.canvas.miniTool.videoUI.preparingVideo],
    ['is too long', 'too_long', en.canvas.miniTool.videoUI.tooLongToPrepare],
  ])('are greyed and make nothing while the video %s, a press saying so', (_name, failure, words) => {
    const warned = vi.spyOn(toast, 'warning');
    client.setQueryData(videoPresentationQueryKey(PROJECT, URL), presentedResponse(presentedBinding(URL), { preparation: presentedPreparation(failure) }));
    openMenu();
    for (const id of ['first', 'last']) expect(screen.getByTestId(`node-menu-${id}-frame`)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByTestId('node-menu-last-frame'));
    expect(warned).toHaveBeenCalledExactlyOnceWith(words);
    expect(bodies()).toEqual([]);
    expect(readNodes(getDoc(NAME))).toHaveLength(1);
  });

  it('say the video cannot be read when reading how it stands failed', async () => {
    const warned = vi.spyOn(toast, 'warning');
    vi.spyOn(request, 'apiGet').mockRejectedValue(new Error('offline'));
    openMenu();
    await waitFor(() => {
      expect(client.getQueryState(videoPresentationQueryKey(PROJECT, URL))).toMatchObject({ status: 'error', fetchStatus: 'idle' });
    });
    fireEvent.click(screen.getByTestId('node-menu-first-frame'));
    expect(warned).toHaveBeenCalledExactlyOnceWith(en.canvas.miniTool.videoUI.sourceUnavailable);
  });

  it('make nothing from a locked video, saying so', async () => {
    const warned = vi.spyOn(toast, 'warning');
    seedUsablePresentation(client, PROJECT, URL);
    openMenu({ locked: true });
    fireEvent.click(screen.getByTestId('node-menu-first-frame'));
    await act(async () => { await Promise.resolve(); });
    expect(bodies()).toEqual([]);
    expect(readNodes(getDoc(NAME))).toHaveLength(1);
    expect(warned).toHaveBeenCalledOnce();
  });
});
