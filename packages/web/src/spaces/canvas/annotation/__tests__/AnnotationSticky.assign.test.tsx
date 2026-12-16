// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The "Assign to Agent" entry on a canvas sticky (inner#2413 design 1.4, 3.7): an icon button in the head of the
 * sticky's body entry (author and time), left of its "…" menu, for every Editor and the Owner whether or not they
 * wrote the note; not on the replies. A Commenter or a Viewer never sees it, nor does anyone on a locked sticky.
 *
 * Assumed: the entry's trigger carries `data-testid='annotation-assign'` and is named "Assign to Agent".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { ProjectRole } from '@breatic/shared';

import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { AnnotationSticky } from '@web/spaces/canvas/annotation/AnnotationSticky';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { AnnotationNamesContext } from '@web/spaces/canvas/annotation/names';
import { CanvasActionsContext } from '@web/spaces/canvas/canvas-actions';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { AssignPage, assignToScout, seedAgents } from '@web/test-utils/assign-page';
import { annotationSendGroup, postAnnotation, resetAnnotationSendQueueForTests, stickyReplies } from '@web/stores/annotation-send-queue';
import { docName } from '@web/data/yjs/manager';
import { useCanvasStore } from '@web/stores/canvas';
import { useCurrentUserStore } from '@web/stores/current-user';
import { canvasSessions } from '@web/stores/canvas-session';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@web/data/yjs/annotation-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/annotation-rpc-client')>()),
  trySendAnnotationWrite: send,
  sendAnnotationWrite: send,
}));

const { assign } = vi.hoisted(() => ({ assign: vi.fn() }));
vi.mock('@web/features/annotation-assign/assign-to-agent', () => ({ assignToAgent: assign }));

const ME = 'u-me';
const THEM = 'u-them';
const NAMES = new Map([
  [ME, { id: ME, name: 'Mika', email: '' }],
  [THEM, { id: THEM, name: 'Rafa', email: '' }],
]);

/**
 * A sticky with one reply.
 * @param createdBy - Who wrote the note.
 * @returns The node view.
 */
const sticky = (createdBy = THEM): AnnotationNodeView => ({
  content: 'a cooler shot here',
  createdBy,
  createdAt: 1_757_000_000_000,
  replies: [{ id: 'r1', content: 'agreed', createdBy: ME, createdAt: 1_757_000_060_000 }],
});

/**
 * A sticky as the canvas holds it for a role.
 * @param role - The viewer's role.
 * @param locked - Whether the node is locked.
 * @param data - The sticky.
 * @returns The page.
 */
function page(role: ProjectRole, locked: boolean, data: AnnotationNodeView): React.JSX.Element {
  return (
    <TooltipProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CanvasContext.Provider value={{ projectId: 'p1', spaceId: 's1', readOnly: role === 'viewer', myRole: role, caretProvider: null }}>
          <CanvasActionsContext.Provider
            value={{
              renameNode: () => undefined,
              deleteEdge: () => undefined,
              deleteNode: () => undefined,
              activateNodeUpload: () => undefined,
              commitGroupResize: () => undefined,
              reportGroupResize: () => undefined,
              beginGroupResize: () => undefined,
            }}
          >
            <AnnotationNamesContext.Provider value={NAMES}>
              <AssignPage><AnnotationSticky data={data} nodeId='n1' locked={locked} /></AssignPage>
            </AnnotationNamesContext.Provider>
          </CanvasActionsContext.Provider>
        </CanvasContext.Provider>
      </QueryClientProvider>
    </TooltipProvider>
  );
}

/**
 * Mount a sticky for a role.
 * @param role - The viewer's role.
 * @param locked - Whether the node is locked.
 * @param data - The sticky.
 * @returns The render result.
 */
function mount(role: ProjectRole, locked = false, data: AnnotationNodeView = sticky()): ReturnType<typeof render> {
  return render(page(role, locked, data));
}

beforeEach(() => {
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  send.mockResolvedValue(undefined);
  useCurrentUserStore.setState({ user: { id: ME, name: 'Mika', email: 'mika@example.com', personalStudio: null, membershipTier: 'base' } });
});

afterEach(() => {
  useCurrentUserStore.setState({ user: null });
});

describe('AnnotationSticky — Assign to Agent', () => {
  for (const role of ['editor', 'owner'] as const) {
    it(`is on the body's head for an ${role}, once, and not on the replies`, () => {
      mount(role);
      const entries = screen.getAllByTestId('annotation-assign');
      expect(entries).toHaveLength(1);
      expect(entries[0]).toHaveAccessibleName('Assign to Agent');
    });
  }

  it('is there on a note someone else wrote, where the "…" menu is not', () => {
    mount('editor', false, sticky(THEM));
    expect(screen.getByTestId('annotation-assign')).toBeInTheDocument();
  });

  it('is there on a note the editor wrote', () => {
    mount('editor', false, sticky(ME));
    expect(screen.getByTestId('annotation-assign')).toBeInTheDocument();
  });

  for (const role of ['commenter', 'viewer'] as const) {
    it(`is not there for a ${role}`, () => {
      mount(role);
      expect(screen.queryByTestId('annotation-assign')).toBeNull();
    });
  }

  it('is not there on a locked sticky, even for an Editor', () => {
    mount('editor', true);
    expect(screen.queryByTestId('annotation-assign')).toBeNull();
  });

  it('hands the picked Agent the note and its replies, each with who wrote it', async () => {
    seedAgents();
    mount('editor');
    await assignToScout();
    expect(assign).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ projectId: 'p1', conversationId: 'c1' }));
    expect(assign.mock.calls[0][0].chip.data_snapshot).toMatchObject({
      spaceId: 's1',
      target: { surface: 'canvas-sticky', nodeId: 'n1' },
      comments: [{ author: 'Rafa', text: 'a cooler shot here' }, { author: 'Mika', text: 'agreed' }],
    });
  });

  it('shows the assigned reply as one typed here: a long thread moves to its end when it lands, not for someone else\'s', async () => {
    const replies = Array.from({ length: 8 }, (_, i) => ({ id: `r${String(i)}`, content: `reply ${String(i)}`, createdBy: THEM, createdAt: 1_757_000_060_000 + i }));
    const note = (extra: string[]): AnnotationNodeView => ({ ...sticky(), replies: [...replies, ...extra.map((id) => ({ id, content: id, createdBy: ME, createdAt: 1_757_000_090_000 }))] });
    const { rerender } = mount('editor', false, note([]));
    const viewport = screen.getByTestId('annotation-sticky-replies').querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
    Object.defineProperty(viewport, 'scrollHeight', { value: 640 });
    rerender(page('editor', false, note(['theirs'])));
    expect(viewport.scrollTop).toBe(0);
    send.mockReturnValueOnce(new Promise(() => undefined));
    act(() => void postAnnotation({
      docName: docName.canvasSpace('p1', 's1'),
      group: annotationSendGroup(docName.canvasSpace('p1', 's1'), stickyReplies('n1')),
      write: { type: 'annotation:sticky:reply', payload: { nodeId: 'n1', body: 'assigned', assignment: { messageId: 'm1', kind: 'assigned' } } },
      text: 'assigned',
      failedMessage: 'failed',
    }));
    rerender(page('editor', false, note(['theirs', 'assigned'])));
    expect(viewport.scrollTop).toBe(640);
    resetAnnotationSendQueueForTests();
  });
});
