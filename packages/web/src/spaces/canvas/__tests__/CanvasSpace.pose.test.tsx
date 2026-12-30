// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The canvas around the pose panel (inner#1827 design 5.1, 5.4, 5.5): what opens it, what Create writes, and which
 * of the canvas's keys are the panel's while it is open.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLocale, type CanvasNodeFields, type PoseScene } from '@breatic/shared';

vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, hasEverSynced: false, status: 'connecting', writeAccess: 'unknown', authFailedReason: null })),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock('@web/data/upload/hash', () => ({ hashFile: vi.fn(() => Promise.resolve('a'.repeat(64))) }));
vi.mock('@web/spaces/canvas/pose/pose-shapes', async (importOriginal) => ({ ...(await importOriginal<typeof import('@web/spaces/canvas/pose/pose-shapes')>()), posePng: vi.fn() }));

import { assetsApi } from '@web/data/api';
import { addNode, nodeDataMap, readNodes, setNodeName, _resetCanvasUndoCacheForTests } from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { toast } from '@web/lib/toast';
import { freshScene } from '@web/spaces/canvas/pose/pose-figure';
import { posePng } from '@web/spaces/canvas/pose/pose-shapes';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { useCanvasStore, useUIStore } from '@web/stores';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { canvasSessions, type CanvasSessionState } from '@web/stores/canvas-session';

const PID = 'p';
const SID = 's';
const board = (): ReturnType<typeof getDoc> => getDoc(docName.canvasSpace(PID, SID));
const session = (): CanvasSessionState => canvasSessions.of(SID).getState();
const stored = (id: string): Record<string, unknown> => nodeDataMap(board(), id)!.toJSON();
const element = (id: string): Element => document.querySelector(`.react-flow__node[data-id="${id}"]`)!;
const STORED: PoseScene = { ...freshScene(), w: 512 };

/**
 * Mount the canvas on a photo, a pose image and a sound.
 * @param readOnly - Whether the user may only look.
 */
function mount(readOnly = false): void {
  for (const [id, type, x] of [['photo', 'image', 0], ['pose', 'image', 600], ['sound', 'audio', 1200]] as const) {
    addNode(PID, SID, {
      id, type, position: { x, y: 0 },
      data: { name: id, createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://cdn.example.test/a', ...(id === 'pose' && { pose: STORED }) },
    } as CanvasNodeFields);
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CanvasSpace projectId={PID} spaceId={SID} readOnly={readOnly} />
    </QueryClientProvider>,
  );
}

/**
 * Open the pose panel from a node's menu.
 * @param id - The node.
 */
function openFrom(id: string): void {
  fireEvent.contextMenu(element(id));
  fireEvent.click(screen.getByTestId('node-menu-pose'));
}

/** Press Create and let the picture and the upload's first steps run. */
async function create(): Promise<void> {
  fireEvent.click(screen.getByTestId('pose-create'));
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
}

beforeEach(() => {
  setLocale('en');
  useUIStore.setState({ activeRegion: 'space' });
  useCanvasStore.getState().reset();
  vi.spyOn(toast, 'warning');
  vi.spyOn(toast, 'error');
  vi.mocked(posePng).mockReset().mockResolvedValue(new File(['png'], 'pose-1024x1024.png', { type: 'image/png' }));
  vi.spyOn(assetsApi, 'fetchUploadConfig').mockResolvedValue({
    maxUploadBytes: 2147483648, clientMaxAttempts: 1, clientRetryBaseDelayMs: 1, uploadIdleTimeoutMs: 60000, assetUrlPrefix: 'https://cdn/',
  });
  vi.spyOn(assetsApi, 'requestUploadTicket').mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  act(() => session().forceClosePanel());
  _resetCanvasUndoCacheForTests();
  _resetForTests();
  canvasSessions.clear();
  canvasGraphs.clear();
  vi.restoreAllMocks();
});

describe('opening', () => {
  it('starts from the default figure on a photo and from its own figures on a pose image', () => {
    mount();
    openFrom('photo');
    expect([session().panelHostId, session().panelKind]).toEqual(['photo', 'pose']);
    expect(session().pose?.scene).toEqual(freshScene());
    openFrom('pose');
    expect(session().pose?.scene).toEqual(STORED);
  });

  it('is offered on image nodes only', () => {
    mount();
    fireEvent.contextMenu(element('sound'));
    expect(screen.queryByTestId('node-menu-pose')).toBeNull();
  });

  it('is not offered to a user who may only look', () => {
    mount(true);
    fireEvent.contextMenu(element('photo'));
    expect(screen.queryByTestId('node-menu-pose')).toBeNull();
  });

  it('opens on a locked node, which only refuses the write', () => {
    mount();
    act(() => setNodeLocked('photo'));
    openFrom('photo');
    expect(session().panelKind).toBe('pose');
  });
});

/**
 * Lock a node as a collaborator does.
 * @param id - The node.
 */
function setNodeLocked(id: string): void {
  nodeDataMap(board(), id)!.set('locked', true);
}

describe('Create', () => {
  it('uploads the picture into its node with the figures, and closes', async () => {
    mount();
    openFrom('photo');
    fireEvent.click(screen.getByTestId('pose-preset-sit'));
    const { scene } = session().pose!;
    await create();
    expect(posePng).toHaveBeenCalledWith(scene);
    expect(session().panelKind).toBeNull();
    expect(assetsApi.requestUploadTicket).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(assetsApi.requestUploadTicket).mock.calls[0])).toContain(JSON.stringify(scene));
    expect(stored('photo').content).toBe('https://cdn.example.test/a');
  });

  it('writes nothing into a node locked since, and keeps the panel and the figures', async () => {
    mount();
    openFrom('photo');
    fireEvent.click(screen.getByTestId('pose-preset-sit'));
    const { scene } = session().pose!;
    act(() => setNodeLocked('photo'));
    await create();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(posePng).not.toHaveBeenCalled();
    expect(assetsApi.requestUploadTicket).not.toHaveBeenCalled();
    expect(session().pose?.scene).toEqual(scene);
  });

  it('keeps the panel when the node is locked while the picture is being drawn', async () => {
    mount();
    openFrom('photo');
    vi.mocked(posePng).mockImplementation(async () => {
      setNodeLocked('photo');
      return new File(['png'], 'pose.png', { type: 'image/png' });
    });
    await create();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(assetsApi.requestUploadTicket).not.toHaveBeenCalled();
    expect(session().panelKind).toBe('pose');
  });

  it('says so when the picture cannot be drawn, and keeps the panel', async () => {
    vi.mocked(posePng).mockRejectedValue(new Error('no canvas'));
    mount();
    openFrom('photo');
    await create();
    expect(toast.error).toHaveBeenCalledWith('Couldn\'t create the image. Please try again.');
    expect(session().panelKind).toBe('pose');
    expect(assetsApi.requestUploadTicket).not.toHaveBeenCalled();
  });
});

describe('the canvas keys while it is open', () => {
  it('undo and redo act on the figures and never on the canvas', () => {
    mount();
    act(() => setNodeName(PID, SID, 'sound', 'renamed'));
    openFrom('photo');
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(stored('sound').name).toBe('renamed');
    fireEvent.click(screen.getByTestId('pose-preset-sit'));
    expect(useCanvasStore.getState()).toMatchObject({ canUndo: true, canRedo: false });
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(session().pose?.scene.figures[0]?.preset).toBe('stand');
    expect(useCanvasStore.getState()).toMatchObject({ canUndo: false, canRedo: true });
    expect(stored('sound').name).toBe('renamed');
  });

  it('Delete and duplicate leave the node alone', () => {
    mount();
    openFrom('photo');
    fireEvent.keyDown(document.body, { key: 'd', metaKey: true });
    expect(session().pose?.scene.figures).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(session().pose?.scene.figures).toHaveLength(1);
    expect(readNodes(board())).toHaveLength(3);
  });
});
