// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Placing a note on the canvas under the Commenter role (inner#2291 design 4.2, 4.6 and 7).
 *
 * A Commenter's canvas is read-only (the Project page hands every Space body `readOnly` for that role), yet the
 * armed annotation tool still opens its box for them: the drop follows "can comment", not the content's read-only.
 * The note itself is created by collab for every role: the page sends `annotation:sticky:create` with the place and
 * the words only (collab fills the id, the author and everything else), over the canvas Space's own connection, and
 * writes nothing to the local document. The mention notice goes out with the node id collab answers with, and only
 * after it answered yes. Moving or selection-deleting a note stays canvas editing, Owner and Editor only.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';

import { t, type ProjectRole } from '@breatic/shared';

import { FakeRpcProvider } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';

vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/canvas-space')>();
  return { ...actual, useCanvasSpace: vi.fn() };
});

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: () => ({
    provider: connection.provider,
    synced: true,
    hasEverSynced: true,
    status: 'connected',
    writeAccess: 'granted',
    authFailedReason: null,
  }),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
// The registry the tab's connection is kept in, answering the canvas document with the stand-in.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock('@web/data/api/users', () => ({ usersApi: { getByIds: () => Promise.resolve([]) } }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));

import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { toast } from '@web/lib/toast';
import { useCanvasStore, useUIStore } from '@web/stores';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { canvasSessions } from '@web/stores/canvas-session';
import { useCurrentUserStore } from '@web/stores/current-user';
import { fillMentionBox } from '@web/test-utils/mention-box';

const mockUseCanvasSpace = vi.mocked(canvasSpace.useCanvasSpace);
const ME = 'u-1';

/**
 * The canvas hook's answer, with the nodes given.
 * @param nodes - The nodes on the board.
 * @returns The hook's return value.
 */
function space(nodes: ReturnType<typeof canvasSpace.useCanvasSpace>['nodes'] = []): ReturnType<typeof canvasSpace.useCanvasSpace> {
  return {
    nodes,
    edges: [],
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    getLastWriteWasLocal: () => true,
    deletedByPeer: () => false,
  };
}

/** A note I wrote, on the board. */
const MY_NOTE = {
  id: 'note',
  type: 'annotation' as const,
  position: { x: 0, y: 0 },
  data: { content: 'a cooler shot here', createdBy: ME, createdAt: 1, replies: [] },
};

let provider: FakeRpcProvider;

/**
 * Mount the canvas as the Project page does for a role: read-only content for anyone below Editor.
 * @param role - The user's role.
 * @returns The render result.
 */
function mount(role: ProjectRole): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div data-region='space'>
        <CanvasSpace projectId='p' spaceId='s' readOnly={!(role === 'owner' || role === 'editor')} myRole={role} />
      </div>
    </QueryClientProvider>,
  );
}

/**
 * A click on the board, the gesture the armed tool spends.
 * @param target - The element clicked.
 * @param at - Where, in client coordinates.
 */
function clickAt(target: Element, at: { x: number; y: number }): void {
  const init = { bubbles: true, cancelable: true, button: 0, clientX: at.x, clientY: at.y };
  const down = new MouseEvent('pointerdown', init);
  Object.defineProperty(down, 'isPrimary', { value: true });
  Object.defineProperty(down, 'pointerId', { value: 1 });
  const up = new MouseEvent('pointerup', init);
  Object.defineProperty(up, 'isPrimary', { value: true });
  Object.defineProperty(up, 'pointerId', { value: 1 });
  act(() => {
    target.dispatchEvent(down);
    target.dispatchEvent(up);
    target.dispatchEvent(new MouseEvent('click', init));
  });
}

/**
 * Arm the annotation tool and click the board.
 * @param at - Where.
 */
function armAndClick(at = { x: 137, y: 241 }): void {
  act(() => {
    canvasSessions.of('s').getState().startAnnotationPlacement();
  });
  const layer = document.querySelector('[data-testid="annotation-drop-layer"]');
  if (layer === null) throw new Error('the drop layer is not mounted');
  clickAt(layer, at);
}

/**
 * Write a note in the open box and press Enter.
 * @param text - The note.
 */
function writeNote(text: string): void {
  const box = screen.getByTestId('annotation-composer-input');
  fillMentionBox(box, text);
  fireEvent.keyDown(box, { key: 'Enter' });
}

beforeEach(() => {
  vi.restoreAllMocks();
  provider = new FakeRpcProvider();
  connection.provider = provider;
  mockUseCanvasSpace.mockReset();
  mockUseCanvasSpace.mockReturnValue(space());
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  useUIStore.setState({ activeRegion: 'space' });
  useCurrentUserStore.getState().setUser({ id: ME, name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
});

afterEach(() => {
  notify.mockReset();
});

describe('the armed annotation tool on a Commenter\'s read-only canvas (design 7)', () => {
  it('opens the note box for a Commenter', () => {
    mount('commenter');
    armAndClick();
    expect(screen.getByTestId('annotation-composer-input')).toBeInTheDocument();
  });

  it('opens nothing for a Viewer, as today', () => {
    mount('viewer');
    armAndClick();
    expect(screen.queryByTestId('annotation-composer')).toBeNull();
    expect(canvasSessions.of('s').getState().placingAnnotation).toBe(false);
  });
});

describe.each(['editor', 'commenter'] as const)('a %s creating a note goes through collab (design 4.2, 4.6)', (role) => {
  it('sends annotation:sticky:create with its name, the place and the words, and writes no node locally', async () => {
    const addNode = vi.spyOn(canvasSpace, 'addNode');
    mount(role);
    armAndClick({ x: 137, y: 241 });
    writeNote('a cooler shot here');
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:create');
    expect(typeof request.id).toBe('string');
    // No id, no author, no group: collab fills those from the connection (design 4.4).
    expect(request.payload).toEqual({ spaceId: 's', name: t('canvas.defaultName.note'), position: { x: 137, y: 241 }, body: 'a cooler shot here' });
    expect(addNode).not.toHaveBeenCalled();
  });

  it('sends the mention notice with the node id collab answers with, only after it answered', async () => {
    mount(role);
    armAndClick();
    writeNote('a cooler shot here');
    const request = await provider.waitForOnlyRequest();
    expect(notify).not.toHaveBeenCalled();
    act(() => {
      provider.answer(request, { ok: true, result: { nodeId: 'n-from-collab' } });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith(
      { action: 'post', body: 'a cooler shot here' },
      { surface: 'canvas-sticky', nodeId: 'n-from-collab' },
      'a cooler shot here',
    );
  });

  it('sends no notice and says why when collab refuses the note', async () => {
    const warning = vi.spyOn(toast, 'warning');
    mount(role);
    armAndClick();
    writeNote('a cooler shot here');
    const request = await provider.waitForOnlyRequest();
    act(() => {
      provider.answer(request, { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    });
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1));
    expect(notify).not.toHaveBeenCalled();
    // What becomes of its words is `CanvasSpace.annotation-sending.test.tsx`'s (A13).
    expect(screen.queryByTestId('annotation-composer')).toBeNull();
  });
});

// Structural operations on a note are canvas editing (design 4.2, last paragraph): they stay with Owner and Editor,
// written locally into the canvas undo history. These hold today because a Commenter's canvas is read-only; they are
// here so opening the annotation entries to "can comment" does not open these with them.
describe('a Commenter cannot move or selection-delete a note', () => {
  it('draws the Commenter\'s own note as not draggable', () => {
    mockUseCanvasSpace.mockReturnValue(space([MY_NOTE]));
    mount('commenter');
    const node = document.querySelector('.react-flow__node');
    expect(node).not.toBeNull();
    expect(node?.className).not.toContain('draggable');
  });

  it('removes nothing when the Commenter selects their own note and presses Delete', async () => {
    mockUseCanvasSpace.mockReturnValue(space([MY_NOTE]));
    const removeElements = vi.spyOn(canvasSpace, 'removeElements');
    mount('commenter');
    act(() => {
      canvasGraphs.of('s').getState().setFlowNodes((prev) => prev.map((n) => ({ ...n, selected: true })));
    });
    act(() => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(removeElements).not.toHaveBeenCalled();
    expect(provider.annotationRequests()).toEqual([]);
  });

  it('still lets an Editor selection-delete their own note locally, as canvas editing', async () => {
    mockUseCanvasSpace.mockReturnValue(space([MY_NOTE]));
    const removeElements = vi.spyOn(canvasSpace, 'removeElements');
    mount('editor');
    act(() => {
      canvasGraphs.of('s').getState().setFlowNodes((prev) => prev.map((n) => ({ ...n, selected: true })));
    });
    act(() => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    });
    await waitFor(() => expect(removeElements).toHaveBeenCalledWith('p', 's', ['note'], []));
    expect(provider.annotationRequests()).toEqual([]);
  });
});
