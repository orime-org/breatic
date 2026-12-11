// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A sticky's content writes go to collab (inner#2291 design 4.2, 4.6 and 7): a Commenter, whose canvas body is
 * read-only, may still reply and rewrite or delete their own words, a lock still freezes the note; and every role's
 * reply, rewrite and delete on the sticky is an `annotation:sticky:*` request over the canvas Space's connection, never
 * a write to the local canvas document and never a step in the canvas undo history (A6). What a reply shows while
 * collab answers, and when it is refused or unanswered, is `AnnotationSticky.sending.test.tsx`'s (A13).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { ProjectRole } from '@breatic/shared';

import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import type { SocketState } from '@web/data/yjs/use-socket';
import { FakeRpcProvider, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { AnnotationSticky } from '@web/spaces/canvas/annotation/AnnotationSticky';
import { AnnotationNamesContext } from '@web/spaces/canvas/annotation/names';
import { CanvasActionsContext } from '@web/spaces/canvas/canvas-actions';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { useCanvasStore } from '@web/stores/canvas';
import { canvasSessions } from '@web/stores/canvas-session';
import { useCurrentUserStore } from '@web/stores/current-user';
import { fillMentionBox, mentionBoxEditor, mentionBoxText } from '@web/test-utils/mention-box';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';

const local = vi.hoisted(() => ({
  addReply: vi.fn(() => true),
  editAnnotationBody: vi.fn(() => true),
  editReply: vi.fn(() => true),
  removeReply: vi.fn(() => true),
  runCanvasUndoBatch: vi.fn((_p: string, _s: string, _o: unknown, write: () => void) => {
    write();
    return { ok: true };
  }),
}));

// The local writers, so a case can say none of them ran.
vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/canvas-space')>()),
  addReply: local.addReply,
  editAnnotationBody: local.editAnnotationBody,
  editReply: local.editReply,
  removeReply: local.removeReply,
  runCanvasUndoBatch: local.runCanvasUndoBatch,
}));

const connection = vi.hoisted(() => ({ provider: null as unknown }));
// The registry the tab's connection is kept in, answering this canvas Space's document with the stand-in.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const ME = 'u-me';
const THEM = 'u-them';
const NAMES = new Map([
  [ME, { id: ME, name: 'Mika', email: '' }],
  [THEM, { id: THEM, name: 'Rafa', email: '' }],
]);
const deleteNode = vi.fn();

/**
 * A sticky.
 * @param over - Fields to change.
 * @returns The node view.
 */
const sticky = (over: Partial<AnnotationNodeView> = {}): AnnotationNodeView => ({
  content: 'a cooler shot here',
  createdBy: ME,
  createdAt: 1_757_000_000_000,
  replies: [],
  ...over,
});

/** A sticky that has a reply of mine under somebody else's note. */
const WITH_MY_REPLY = sticky({
  createdBy: THEM,
  replies: [{ id: 'r1', content: 'agreed', createdBy: ME, createdAt: 1_757_000_000_100 }],
});

let provider: FakeRpcProvider;

/**
 * Mount a sticky the way the canvas does: inside the Space tab's connection, the canvas context and its actions.
 * A Commenter's canvas is read-only, as the Project page makes every Space body for that role.
 * @param data - The sticky.
 * @param role - The user's role.
 * @param locked - Whether the node is locked.
 * @returns The render result.
 */
function mount(data: AnnotationNodeView, role: ProjectRole = 'editor', locked = false): ReturnType<typeof render> {
  const state: SocketState = {
    provider: provider as never,
    synced: true,
    hasEverSynced: true,
    status: 'connected',
    writeAccess: role === 'owner' || role === 'editor' ? 'granted' : 'denied',
    authFailedReason: null,
  };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SpaceConnectionContext.Provider value={state}>
        <CanvasContext.Provider
          value={{
            projectId: 'p1',
            spaceId: 's1',
            readOnly: !(role === 'owner' || role === 'editor'),
            myRole: role,
            caretProvider: provider as never,
          }}
        >
          <CanvasActionsContext.Provider
            value={{
              renameNode: () => undefined,
              deleteEdge: () => undefined,
              deleteNode,
              activateNodeUpload: () => undefined,
              commitGroupResize: () => undefined,
              reportGroupResize: () => undefined,
              beginGroupResize: () => undefined,
            }}
          >
            <AnnotationNamesContext.Provider value={NAMES}>
              <AnnotationSticky data={data} nodeId='n1' locked={locked} />
            </AnnotationNamesContext.Provider>
          </CanvasActionsContext.Provider>
        </CanvasContext.Provider>
      </SpaceConnectionContext.Provider>
    </QueryClientProvider>,
  );
}

/**
 * Writes a reply and presses Enter.
 * @param text - The reply.
 */
function reply(text: string): void {
  const box = screen.getByTestId('annotation-sticky-reply-input');
  fireEvent.focus(box);
  fillMentionBox(box, text);
  fireEvent.keyDown(box, { key: 'Enter' });
}

/** Says no local writer ran and nothing entered the canvas undo history. */
function expectNoLocalWrite(): void {
  expect(local.addReply).not.toHaveBeenCalled();
  expect(local.editAnnotationBody).not.toHaveBeenCalled();
  expect(local.editReply).not.toHaveBeenCalled();
  expect(local.removeReply).not.toHaveBeenCalled();
  expect(local.runCanvasUndoBatch).not.toHaveBeenCalled();
}

beforeEach(() => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  useCurrentUserStore.setState({
    user: { id: ME, name: 'Mika', email: 'mika@example.com', personalStudio: null, membershipTier: 'base' },
  });
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
  useCurrentUserStore.setState({ user: null });
});

describe('a Commenter on a sticky (design 7: annotation entries follow "can comment")', () => {
  it('may reply, on a canvas whose content is read-only to them', () => {
    mount(sticky({ createdBy: THEM }), 'commenter');
    expect(screen.getByTestId('annotation-sticky-reply-input')).toBeInTheDocument();
  });

  it('may rewrite and delete their own note, and not somebody else\'s', async () => {
    const user = userEvent.setup();
    mount(sticky({ createdBy: ME }), 'commenter');
    await user.click(screen.getByTestId('annotation-sticky-body-menu'));
    expect(screen.getByTestId('annotation-sticky-body-edit')).toBeInTheDocument();
    expect(screen.getByTestId('annotation-sticky-body-delete')).toBeInTheDocument();
  });

  it('gets no menu on somebody else\'s note', () => {
    mount(sticky({ createdBy: THEM }), 'commenter');
    expect(screen.queryByTestId('annotation-sticky-body-menu')).toBeNull();
  });

  it('is frozen out by a lock, like everyone else', () => {
    mount(sticky({ createdBy: ME }), 'commenter', true);
    expect(screen.queryByTestId('annotation-sticky-reply-input')).toBeNull();
    expect(screen.queryByTestId('annotation-sticky-body-menu')).toBeNull();
  });

  it('leaves a viewer nothing to write with, as today', () => {
    mount(sticky({ createdBy: ME }), 'viewer');
    expect(screen.queryByTestId('annotation-sticky-reply-input')).toBeNull();
    expect(screen.queryByTestId('annotation-sticky-body-menu')).toBeNull();
  });
});

describe.each(['editor', 'commenter'] as const)('a %s\'s sticky writes go to collab (design 4.2, 4.6)', (role) => {
  it('sends a reply as annotation:sticky:reply with the node and the words, and writes nothing locally', async () => {
    mount(sticky({ createdBy: THEM }), role);
    reply('agreed, slower');
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:reply');
    expect(typeof request.id).toBe('string');
    expect(request.payload).toEqual({ spaceId: 's1', nodeId: 'n1', body: 'agreed, slower' });
    expectNoLocalWrite();
  });

  it('sends a rewrite of the note body as annotation:sticky:edit with no reply id', async () => {
    const user = userEvent.setup();
    mount(sticky({ createdBy: ME }), role);
    await user.click(screen.getByTestId('annotation-sticky-body-menu'));
    await user.click(screen.getByTestId('annotation-sticky-body-edit'));
    fillMentionBox(screen.getByTestId('annotation-sticky-body-input'), 'a cooler, slower shot');
    await user.click(screen.getByTestId('annotation-sticky-body-save'));
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:edit');
    expect(request.payload).toEqual({ spaceId: 's1', nodeId: 'n1', body: 'a cooler, slower shot' });
    expectNoLocalWrite();
  });

  it('sends a rewrite of a reply as annotation:sticky:edit naming the reply', async () => {
    const user = userEvent.setup();
    mount(WITH_MY_REPLY, role);
    await user.click(screen.getByTestId('annotation-sticky-reply-r1-menu'));
    await user.click(screen.getByTestId('annotation-sticky-reply-r1-edit'));
    fillMentionBox(screen.getByTestId('annotation-sticky-reply-r1-input'), 'agreed, much slower');
    await user.click(screen.getByTestId('annotation-sticky-reply-r1-save'));
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:edit');
    expect(request.payload).toEqual({ spaceId: 's1', nodeId: 'n1', replyId: 'r1', body: 'agreed, much slower' });
    expectNoLocalWrite();
  });

  it('sends the delete of a reply as annotation:sticky:delete naming the reply', async () => {
    const user = userEvent.setup();
    mount(WITH_MY_REPLY, role);
    await user.click(screen.getByTestId('annotation-sticky-reply-r1-menu'));
    await user.click(screen.getByTestId('annotation-sticky-reply-r1-delete'));
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:delete');
    expect(request.payload).toEqual({ spaceId: 's1', nodeId: 'n1', replyId: 'r1' });
    expectNoLocalWrite();
  });

  it('sends the delete pressed on the sticky as annotation:sticky:delete of the whole note, not a canvas delete', async () => {
    const user = userEvent.setup();
    mount(sticky({ createdBy: ME }), role);
    await user.click(screen.getByTestId('annotation-sticky-body-menu'));
    await user.click(screen.getByTestId('annotation-sticky-body-delete'));
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:delete');
    expect(request.payload).toEqual({ spaceId: 's1', nodeId: 'n1' });
    expect(deleteNode).not.toHaveBeenCalled();
    expectNoLocalWrite();
  });
});

describe('when collab takes a sticky reply', () => {
  it('clears the reply box once collab has taken the reply', async () => {
    mount(sticky({ createdBy: THEM }), 'commenter');
    reply('agreed, slower');
    const request = await provider.waitForOnlyRequest();
    act(() => {
      provider.answer(request, { ok: true });
    });
    await waitFor(() => expect(mentionBoxText(screen.getByTestId('annotation-sticky-reply-input'))).toBe(''));
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('a rewrite box while collab is writing it (inner#2291)', () => {
  /**
   * Rewrite the user's own note and press Enter, collab not having answered yet.
   * @returns The request sent.
   */
  async function rewrite(): Promise<SentRequest> {
    const user = userEvent.setup();
    mount(sticky({ createdBy: ME }));
    await user.click(screen.getByTestId('annotation-sticky-body-menu'));
    await user.click(screen.getByTestId('annotation-sticky-body-edit'));
    fillMentionBox(box(), 'a cooler, slower shot');
    fireEvent.keyDown(box(), { key: 'Enter' });
    return provider.waitForOnlyRequest();
  }

  /**
   * The rewrite box.
   * @returns Its editable element.
   */
  function box(): HTMLElement {
    return screen.getByTestId('annotation-sticky-body-input');
  }

  /**
   * Let collab answer.
   * @param request - The request.
   * @param ok - Whether it wrote it.
   */
  async function answer(request: SentRequest, ok: boolean): Promise<void> {
    await act(async () => {
      provider.answer(request, ok ? { ok: true } : { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
      await new Promise((done) => setTimeout(done, 0));
    });
  }

  it('sends one rewrite for two Enters, and closes once it is written', async () => {
    const request = await rewrite();
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.click(screen.getByTestId('annotation-sticky-body-save'));
    expect(provider.annotationRequests()).toEqual([request]);
    await answer(request, true);
    await waitFor(() => expect(screen.queryByTestId('annotation-sticky-body-input')).toBeNull());
  });

  it('shows Save loading and Cancel disabled', async () => {
    await rewrite();
    expect(screen.getByTestId('annotation-sticky-body-save')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('annotation-sticky-body-cancel')).toBeDisabled();
  });

  it.each([
    ['Escape', () => { fireEvent.keyDown(box(), { key: 'Escape' }); }],
    ['Cancel', () => { fireEvent.click(screen.getByTestId('annotation-sticky-body-cancel')); }],
    ['typing', () => {
      act(() => {
        const { view } = mentionBoxEditor(box());
        view.dispatch(view.state.tr.insertText('much '));
      });
    }],
  ])('is not moved by %s', async (_what, doIt) => {
    await rewrite();
    doIt();
    expect(mentionBoxText(box())).toBe('a cooler, slower shot');
  });

  it('can be sent again, words and all, when it was refused', async () => {
    const request = await rewrite();
    expect(screen.getByTestId('annotation-sticky-body-save')).toHaveAttribute('aria-busy', 'true');
    await answer(request, false);
    await waitFor(() => expect(screen.getByTestId('annotation-sticky-body-save')).not.toHaveAttribute('aria-busy'));
    expect(mentionBoxText(box())).toBe('a cooler, slower shot');
    expect(screen.getByTestId('annotation-sticky-body-cancel')).toBeEnabled();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(provider.annotationRequests()).toHaveLength(2);
  });

  it('leaves alone a draft started since, when its answer arrives', async () => {
    const request = await rewrite();
    const session = canvasSessions.of('s1');
    // The note was closed, which ends its draft, and a reply started.
    const newer = { draft: { mode: 'typing', use: 'reply', text: 'half a reply', opened: '' }, target: null } as const;
    act(() => {
      session.getState().setAnnotationDraft('n1', null);
      session.getState().setAnnotationDraft('n1', newer);
    });
    await answer(request, true);
    expect(session.getState().annotationDrafts.n1).toEqual(newer);
  });
});
