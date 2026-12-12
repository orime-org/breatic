// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, the canvas: a create menu open when the right to edit is lost is put away before a type is
 * picked from it, and no node is written; a connection still held when the right is lost writes no edge; a Group
 * resize released after the right is lost writes no new frame; an edit panel open when the right is lost is closed,
 * also when its Space was hidden and the right came back before it showed again; so is a Replace-content pick.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as React from 'react';
import type * as Y from 'yjs';

// The real ReactFlow, with the props the canvas hands it kept so a test can end a connection drag the way xyflow
// reports one; jsdom has no hit testing for a real handle drag.
const flow = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    ReactFlow: (props: Record<string, unknown>) => {
      flow.props = props;
      return createElement(actual.ReactFlow as unknown as React.ComponentType<Record<string, unknown>>, props);
    },
  };
});
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(
    (): ReturnType<typeof import('@web/data/yjs/use-socket').useSocket> => ({
      provider: null,
      synced: false,
      hasEverSynced: false,
      status: 'connecting',
      writeAccess: 'unknown',
      authFailedReason: null,
    }),
  ),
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

// The actions the canvas provides its nodes, kept per render: xyflow's resizer calls the `onResizeEnd` it was handed
// on the press, so a release after a re-render reaches the actions of the render the press happened in.
const provided = vi.hoisted(() => ({ actions: null as null | import('@web/spaces/canvas/canvas-actions').CanvasActions }));
vi.mock('@web/spaces/canvas/canvas-actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/spaces/canvas/canvas-actions')>();
  const { createElement } = await import('react');
  const Real = actual.CanvasActionsContext;
  const Provider = (props: React.ComponentProps<typeof Real.Provider>): React.ReactElement => {
    provided.actions = props.value;
    return createElement(Real.Provider, props);
  };
  return { ...actual, CanvasActionsContext: { ...Real, Provider } };
});

import { t, type CanvasNodeFields } from '@breatic/shared';
import type { Connection, OnConnect, OnConnectEnd } from '@xyflow/react';
import { _resetCollabSocketForTests } from '@web/data/yjs/collab-socket';
import { addNode, readEdges, readNodes, _resetCanvasUndoCacheForTests } from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { canvasSessions } from '@web/stores/canvas-session';
import { useUIStore } from '@web/stores';

const PID = 'p';
const SID = 's';

/**
 * Mount the real canvas on image nodes, in a region whose content the user may edit.
 * @param ids - The image nodes, i1 alone unless given.
 * @returns The canvas document and a setter for whether the user may edit.
 */
function mount(ids: readonly string[] = ['i1']): { doc: Y.Doc; setMayEdit: (mayEdit: boolean) => void } {
  const doc = getDoc(docName.canvasSpace(PID, SID));
  ids.forEach((id, i) => {
    addNode(PID, SID, {
      id,
      type: 'image',
      position: { x: i * 400, y: 0 },
      data: { name: id, createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: `https://cdn.example.test/${id}.png` },
    } as CanvasNodeFields);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (mayEdit: boolean): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <EditRightProvider value={mayEdit}>
        <CanvasSpace projectId={PID} spaceId={SID} readOnly={!mayEdit} myRole={mayEdit ? 'editor' : 'commenter'} />
      </EditRightProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree(true));
  return { doc, setMayEdit: (mayEdit) => rerender(tree(mayEdit)) };
}

/**
 * The empty pane.
 * @returns The pane.
 * @throws {Error} When the canvas has not mounted.
 */
function pane(): Element {
  const found = document.querySelector('.react-flow__pane');
  if (!found) throw new Error('the canvas is not mounted');
  return found;
}

/** Press the other button on the empty pane. */
function rightClickThePane(): void {
  fireEvent.contextMenu(pane(), { clientX: 200, clientY: 200 });
}

/** End a drag from i1's output over the empty pane. */
function dropAConnection(): void {
  vi.spyOn(document, 'elementsFromPoint').mockReturnValue([pane()]);
  act(() => {
    (flow.props?.onConnectEnd as OnConnectEnd)(new MouseEvent('mouseup', { clientX: 200, clientY: 200 }), {
      fromNode: { id: 'i1', type: 'image' },
      fromHandle: { type: 'source' },
      toNode: null,
      isValid: null,
    } as unknown as Parameters<OnConnectEnd>[1]);
  });
}

beforeEach(() => {
  flow.props = null;
  useUIStore.setState({ activeRegion: 'space' });
});
afterEach(() => {
  _resetCollabSocketForTests();
  _resetForTests();
  _resetCanvasUndoCacheForTests();
  canvasSessions.of(SID).setState({ panelHostId: null, panelKind: null, pickSession: null });
  vi.restoreAllMocks();
});

describe.each([
  ['the menu of the empty pane', rightClickThePane],
  ['the menu a dropped connection opens', dropAConnection],
])('%s when the right to edit is lost (inner#2291)', (_, openMenu) => {
  it('is put away, saying why, and picking from it writes no node', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
    const { doc, setMayEdit } = mount();
    openMenu();
    const item = await screen.findByTestId('create-node-text');
    setMayEdit(false);
    expect(screen.queryByTestId('create-node-text')).toBeNull();
    fireEvent.click(item);
    expect(readNodes(doc).map((node) => node.id)).toEqual(['i1']);
    expect(readEdges(doc)).toHaveLength(0);
    expect([...new Set(warning.mock.calls.map(([message]) => message))]).toEqual([t('project.editRightLost')]);
  });
});

describe('a connection held on a valid target when the right to edit is lost (inner#2291)', () => {
  // xyflow's pointer-up calls the canvas's current onConnect with the validity of the last pointer move, so a
  // connection held still over i2 while the right goes is released straight into onConnect.
  const connection: Connection = { source: 'i1', sourceHandle: null, target: 'i2', targetHandle: null };

  /**
   * Release the connection from i1 to i2 the way xyflow does.
   */
  function release(): void {
    act(() => {
      (flow.props?.onConnect as OnConnect)(connection);
    });
  }

  it('writes the edge while the user may still edit', () => {
    const { doc } = mount(['i1', 'i2']);
    release();
    expect(readEdges(doc).map((edge) => edge.id)).toEqual(['i1->i2']);
  });

  it('writes no edge once the user may no longer edit', () => {
    vi.spyOn(toast, 'warning').mockReturnValue('t');
    const { doc, setMayEdit } = mount(['i1', 'i2']);
    setMayEdit(false);
    release();
    expect(readEdges(doc)).toHaveLength(0);
  });
});

describe('a Group resize released after the right to edit is lost (inner#2291)', () => {
  /**
   * Mount the canvas on one Group, 400 by 300 at the origin.
   * @returns The canvas document and a setter for whether the user may edit.
   */
  function mountGroup(): { doc: Y.Doc; setMayEdit: (mayEdit: boolean) => void } {
    addNode(PID, SID, {
      id: 'g1',
      type: 'group',
      position: { x: 0, y: 0 },
      data: { name: 'g1', createdAt: 1, createdBy: 'u1', locked: false, width: 400, height: 300 },
    } as unknown as CanvasNodeFields);
    return mount([]);
  }

  /**
   * The Group's stored width.
   * @param doc - The canvas document.
   * @returns The width written on g1.
   */
  function widthOf(doc: Y.Doc): number | undefined {
    return (readNodes(doc).find((node) => node.id === 'g1')?.data as { width?: number } | undefined)?.width;
  }

  /**
   * Press on g1's resizer the way xyflow does, keeping the actions of that render.
   * @returns The actions the resizer holds for the rest of the gesture.
   * @throws {Error} When the canvas has provided no actions.
   */
  function press(): import('@web/spaces/canvas/canvas-actions').CanvasActions {
    const atPress = provided.actions;
    if (!atPress) throw new Error('the canvas has provided no actions');
    act(() => {
      atPress.beginGroupResize('g1');
    });
    return atPress;
  }

  const grown = { x: 0, y: 0, width: 600, height: 500 };

  it('writes the new frame while the user may still edit', () => {
    const { doc } = mountGroup();
    const atPress = press();
    act(() => {
      atPress.commitGroupResize('g1', grown);
    });
    expect(widthOf(doc)).toBe(600);
  });

  it('writes nothing when the release reaches the actions held since the press', () => {
    vi.spyOn(toast, 'warning').mockReturnValue('t');
    const { doc, setMayEdit } = mountGroup();
    const atPress = press();
    setMayEdit(false);
    act(() => {
      atPress.reportGroupResize();
      atPress.commitGroupResize('g1', grown);
    });
    expect(widthOf(doc)).toBe(400);
  });
});

// inner#2291 design 7.2: a loss of the right to edit is an event. A Space hidden at the time runs no effects, so it
// answers the loss once it shows again, even if the right has come back meanwhile.
describe('an edit panel open when the right to edit is lost while the canvas is hidden (inner#2291)', () => {
  /**
   * Mount the real canvas on image node i1 inside an Activity, with the generation panel open on i1.
   * @returns A setter for whether the user may edit and whether the canvas shows.
   */
  function mountHidden(): (mayEdit: boolean, mode: 'visible' | 'hidden') => void {
    addNode(PID, SID, {
      id: 'i1',
      type: 'image',
      position: { x: 0, y: 0 },
      data: { name: 'i1', createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://cdn.example.test/i1.png' },
    } as CanvasNodeFields);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (mayEdit: boolean, mode: 'visible' | 'hidden'): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <EditRightProvider value={mayEdit}>
          <React.Activity mode={mode}>
            <CanvasSpace projectId={PID} spaceId={SID} readOnly={!mayEdit} myRole={mayEdit ? 'editor' : 'commenter'} />
          </React.Activity>
        </EditRightProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(true, 'visible'));
    act(() => {
      canvasSessions.of(SID).setState({ panelHostId: 'i1', panelKind: 'generate' });
    });
    return (mayEdit, mode) => rerender(tree(mayEdit, mode));
  }

  it('is closed on showing again when the right came back while hidden', () => {
    vi.spyOn(toast, 'warning').mockReturnValue('t');
    const show = mountHidden();
    show(true, 'hidden');
    show(false, 'hidden');
    show(true, 'hidden');
    show(true, 'visible');
    expect(canvasSessions.of(SID).getState().panelKind).toBeNull();
  });

  it('control: is closed on showing again while the loss is still in force', () => {
    vi.spyOn(toast, 'warning').mockReturnValue('t');
    const show = mountHidden();
    show(true, 'hidden');
    show(false, 'hidden');
    show(false, 'visible');
    expect(canvasSessions.of(SID).getState().panelKind).toBeNull();
  });

  it('control: stays open on showing again with no loss', () => {
    const show = mountHidden();
    show(true, 'hidden');
    show(true, 'visible');
    expect(canvasSessions.of(SID).getState().panelKind).toBe('generate');
  });
});

// inner#2291 design 7.2: a Replace pick has no panel; the loss of the right to edit ends it even when the canvas was
// hidden at the time and the right came back before it showed again, so the next node click replaces nothing.
describe('a Replace-content pick armed when the right to edit is lost while the canvas is hidden (inner#2291)', () => {
  /**
   * Mount the real canvas on image nodes i1 and i2 inside an Activity, with a Replace pick armed on i1.
   * @returns A setter for whether the user may edit and whether the canvas shows.
   */
  function mountPicking(): (mayEdit: boolean, mode: 'visible' | 'hidden') => void {
    ['i1', 'i2'].forEach((id, i) => {
      addNode(PID, SID, {
        id,
        type: 'image',
        position: { x: i * 400, y: 0 },
        data: { name: id, createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: `https://cdn.example.test/${id}.png` },
      } as CanvasNodeFields);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (mayEdit: boolean, mode: 'visible' | 'hidden'): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <EditRightProvider value={mayEdit}>
          <React.Activity mode={mode}>
            <CanvasSpace projectId={PID} spaceId={SID} readOnly={!mayEdit} myRole={mayEdit ? 'editor' : 'commenter'} />
          </React.Activity>
        </EditRightProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(true, 'visible'));
    act(() => {
      canvasSessions.of(SID).getState().startReplaceContentPick('i1');
    });
    return (mayEdit, mode) => rerender(tree(mayEdit, mode));
  }

  it('is ended on showing again when the right came back while hidden', () => {
    vi.spyOn(toast, 'warning').mockReturnValue('t');
    const show = mountPicking();
    show(true, 'hidden');
    show(false, 'hidden');
    show(true, 'hidden');
    show(true, 'visible');
    expect(canvasSessions.of(SID).getState().pickSession).toBeNull();
  });

  it('control: is ended on showing again while the loss is still in force', () => {
    vi.spyOn(toast, 'warning').mockReturnValue('t');
    const show = mountPicking();
    show(true, 'hidden');
    show(false, 'hidden');
    show(false, 'visible');
    expect(canvasSessions.of(SID).getState().pickSession).toBeNull();
  });

  it('control: stays armed on showing again with no loss', () => {
    const show = mountPicking();
    show(true, 'hidden');
    show(true, 'visible');
    expect(canvasSessions.of(SID).getState().pickSession).toMatchObject({ nodeId: 'i1', purpose: 'replaceContent' });
  });
});
