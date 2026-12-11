// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, the canvas: a create menu open when the right to edit is lost is put away before a type is
 * picked from it, and no node is written.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';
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

import { t, type CanvasNodeFields } from '@breatic/shared';
import type { OnConnectEnd } from '@xyflow/react';
import { _resetCollabSocketForTests } from '@web/data/yjs/collab-socket';
import { addNode, readEdges, readNodes, _resetCanvasUndoCacheForTests } from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { useUIStore } from '@web/stores';

const PID = 'p';
const SID = 's';

/**
 * Mount the real canvas on one image node, in a region whose content the user may edit.
 * @returns The canvas document and a setter for whether the user may edit.
 */
function mount(): { doc: Y.Doc; setMayEdit: (mayEdit: boolean) => void } {
  const doc = getDoc(docName.canvasSpace(PID, SID));
  addNode(PID, SID, {
    id: 'i1',
    type: 'image',
    position: { x: 0, y: 0 },
    data: { name: 'i1', createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://cdn.example.test/i1.png' },
  } as CanvasNodeFields);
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
