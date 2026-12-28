// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1858 — the toolbar's Tidy up and the arrange menu's By connections on
 * the real document: what is written, that it is one undo step, what stays
 * where it is, and when nothing is written at all.
 */

import type * as React from 'react';
import type { Viewport } from '@xyflow/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, status: 'connecting', authFailedReason: null })),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
vi.mock('@web/data/api/users', () => ({ usersApi: { getByIds: () => Promise.resolve([]) } }));
const moved = vi.hoisted(() => ({ viewports: [] as Viewport[] }));
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    useReactFlow: () => {
      const flow = actual.useReactFlow();
      return { ...flow, setViewport: (next: Viewport) => { moved.viewports.push(next); return Promise.resolve(true); } };
    },
  };
});

import { TooltipProvider } from '@web/components/ui/tooltip';
import { modelsApi } from '@web/data/api/models';
import { addEdge, addNode, getCanvasUndoManager, readNodes } from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { toast } from '@web/lib/toast';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { useCanvasStore, useUIStore } from '@web/stores';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { useCurrentUserStore } from '@web/stores/current-user';
import { sanitizeModelCatalog } from '@breatic/shared';

const NAME = docName.canvasSpace('p', 's');

/**
 * Adds a node to the document.
 * @param id - Its id.
 * @param x - Left.
 * @param y - Top.
 * @param over - Type, Group, and data fields.
 * @param over.type - Its type, image when absent.
 * @param over.parentId - Its Group.
 * @param over.data - Data fields.
 */
function seed(id: string, x: number, y: number, over: { type?: string; parentId?: string; data?: object } = {}): void {
  addNode('p', 's', {
    id,
    type: over.type ?? 'image',
    position: { x, y },
    ...(over.parentId !== undefined && { parentId: over.parentId }),
    data: { name: id, createdAt: 1, createdBy: 'u-1', locked: false, attachments: [], ...over.data },
  } as unknown as Parameters<typeof addNode>[2]);
}

/**
 * Links two nodes.
 * @param source - Upstream.
 * @param target - Downstream.
 */
function link(source: string, target: string): void {
  addEdge('p', 's', { id: `${source}-${target}`, source, target, createdAt: Date.now() });
}

/**
 * Where the document has every node.
 * @returns Stored positions by id.
 */
function places(): Record<string, { x: number; y: number }> {
  return Object.fromEntries(readNodes(getDoc(NAME)).map((node) => [node.id, node.position]));
}

/**
 * The undo steps the canvas holds.
 * @returns How many.
 */
function steps(): number {
  return getCanvasUndoManager(getDoc(NAME), NAME).undoStack.length;
}

/**
 * Mounts the canvas.
 * @param readOnly - Mount it for a viewer.
 */
function mount(readOnly = false): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <div data-region='space'>
          <CanvasSpace projectId='p' spaceId='s' readOnly={readOnly} />
        </div>
      </TooltipProvider>
    </QueryClientProvider> as React.ReactElement,
  );
}

/** Presses the toolbar's Tidy up, which posts to the canvas through the store. */
function tidy(): void {
  act(() => useCanvasStore.getState().requestTidyUp());
}

/**
 * Selects these nodes on the canvas.
 * @param ids - The nodes.
 */
function select(...ids: string[]): void {
  act(() => {
    canvasGraphs.of('s').getState().setFlowNodes((prev) => prev.map((node) => ({ ...node, selected: ids.includes(node.id) })));
  });
}

beforeEach(() => {
  moved.viewports.length = 0;
  useCanvasStore.getState().reset();
  useUIStore.setState({ activeRegion: 'space' });
  useCurrentUserStore.getState().setUser({ id: 'u-1', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(modelsApi, 'list').mockResolvedValue(sanitizeModelCatalog({}));
  vi.mocked(toast.warning).mockClear();
});

afterEach(() => {
  cleanup();
  _resetForTests();
  vi.restoreAllMocks();
});

describe('Tidy up on the whole canvas', () => {
  it('lays the flow left to right, carries a note on a node, and undoes in one step', () => {
    seed('b', 0, 600);
    seed('a', 500, 0);
    seed('note', 520, 40, { type: 'annotation' });
    seed('alone', 900, 900, { type: 'annotation' });
    link('a', 'b');
    mount();
    const before = places();
    const undoable = steps();

    tidy();

    const now = places();
    expect(now['a']).toEqual({ x: 0, y: 0 });
    expect(now['b']).toEqual({ x: 360, y: 0 });
    expect(now['note']).toEqual({ x: 20, y: 40 });
    expect(now['alone']).toEqual({ x: 900, y: 900 });
    expect(steps()).toBe(undoable + 1);
    expect(moved.viewports).toHaveLength(1);
    expect(useCanvasStore.getState().pendingTidyUp).toBe(false);

    act(() => { getCanvasUndoManager(getDoc(NAME), NAME).undo(); });
    expect(places()).toEqual(before);
  });

  it('moves a Group whole: members keep their places in it, and a member\'s link orders the Group', () => {
    seed('g', 0, 0, { type: 'group', data: { width: 700, height: 300 } });
    seed('m1', 24, 24, { parentId: 'g' });
    seed('m2', 360, 60, { parentId: 'g' });
    seed('src', 1500, 800);
    link('src', 'm2');
    mount();

    tidy();

    const now = places();
    expect(now['src'].x + 288 + 72).toBe(now['g'].x);
    expect(now['m1']).toEqual({ x: 24, y: 24 });
    expect(now['m2']).toEqual({ x: 360, y: 60 });
    const group = readNodes(getDoc(NAME)).find((node) => node.id === 'g');
    expect(group?.data).toMatchObject({ width: 700, height: 300 });
  });

  it('leaves a locked node where it is, says so, and lays its flow around it', () => {
    seed('a', 900, 900);
    seed('lock', 1000, 0, { data: { locked: true } });
    seed('b', 0, 0);
    link('a', 'lock');
    link('lock', 'b');
    mount();

    tidy();

    expect(places()).toEqual({ lock: { x: 1000, y: 0 }, a: { x: 1000 - 360, y: 0 }, b: { x: 1000 + 360, y: 0 } });
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('writes nothing and adds no undo step on a canvas already tidy, and still brings it all into view', () => {
    seed('a', 0, 0);
    seed('b', 400, 300);
    link('a', 'b');
    mount();
    tidy();
    const before = places();
    const undoable = steps();

    tidy();

    expect(places()).toEqual(before);
    expect(steps()).toBe(undoable);
    expect(moved.viewports).toHaveLength(2);
  });

  it('does nothing for a viewer, whose request is dropped', () => {
    seed('a', 0, 0);
    seed('b', 0, 300);
    link('a', 'b');
    mount(true);
    const before = places();

    tidy();

    expect(places()).toEqual(before);
    expect(useCanvasStore.getState().pendingTidyUp).toBe(false);
  });
});

describe('whether Tidy up can run, as the toolbar reads it', () => {
  it('needs two top-level nodes that are neither notes nor locked', async () => {
    seed('a', 0, 0);
    seed('lock', 400, 0, { data: { locked: true } });
    seed('note', 0, 400, { type: 'annotation' });
    mount();
    expect(useCanvasStore.getState().canTidyUp).toBe(false);

    act(() => seed('b', 800, 0));

    await waitFor(() => expect(useCanvasStore.getState().canTidyUp).toBe(true));
  });

  it('is off for a viewer', () => {
    seed('a', 0, 0);
    seed('b', 400, 0);
    mount(true);

    expect(useCanvasStore.getState().canTidyUp).toBe(false);
  });
});

describe('Arrange, by connections', () => {
  it('arranges only the selected nodes and leaves the camera where it is', async () => {
    seed('a', 500, 100);
    seed('b', 100, 500);
    seed('other', 2000, 2000);
    link('a', 'b');
    link('b', 'other');
    mount();
    select('a', 'b');

    await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
    await userEvent.click(await screen.findByTestId('group-toolbar-arrange-flow'));

    expect(places()).toEqual({ a: { x: 100, y: 100 }, b: { x: 460, y: 100 }, other: { x: 2000, y: 2000 } });
    expect(moved.viewports).toHaveLength(0);
  });

  it('arranges inside a Group picked on its own, fits its frame, and carries a member\'s note', async () => {
    seed('g', 1000, 1000, { type: 'group', data: { width: 900, height: 900 } });
    seed('b', 24, 24, { parentId: 'g' });
    seed('a', 24, 400, { parentId: 'g' });
    seed('note', 1000 + 24 + 10, 1000 + 400 + 10, { type: 'annotation' });
    link('a', 'b');
    mount();
    select('g');

    await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
    await userEvent.click(await screen.findByTestId('group-toolbar-arrange-flow'));

    const now = places();
    expect(now['g']).toEqual({ x: 1000, y: 1000 });
    expect(now['a']).toEqual({ x: 24, y: 24 });
    expect(now['b']).toEqual({ x: 24 + 360, y: 24 });
    expect(now['note']).toEqual({ x: 1034, y: 1034 });
    const group = readNodes(getDoc(NAME)).find((node) => node.id === 'g');
    expect(group?.data).toMatchObject({ width: 24 + 288 + 72 + 288 + 24, height: 24 + 192 + 24 });
  });
});
