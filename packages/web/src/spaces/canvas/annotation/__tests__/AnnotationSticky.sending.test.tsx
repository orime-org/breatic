// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A sticky's reply box while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-10-2291-annotation-sending`): a sent reply leaves the box at once, so the next one can be written straight
 * away, and waits at the end of the thread as "sending" until collab answers. Landed, it goes (the document holds the
 * real one); refused or unanswered, it stays where it was as "failed" with Retry and Discard, and the failure is said
 * once. A retry never writes the reply twice: it resends under the first request id unless collab refused it. The
 * reply's notices go out once, when it lands.
 *
 * The sending and failed entry is `annotation-send-entry` (`data-status` `sending` or `failed`) with its buttons
 * `annotation-send-retry` and `annotation-send-discard`, the same on every box the queue serves.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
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
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));

const ME = 'u-me';
const THEM = 'u-them';
const NAMES = new Map([
  [ME, { id: ME, name: 'Mika', email: '' }],
  [THEM, { id: THEM, name: 'Rafa', email: '' }],
]);

/** Somebody else's sticky with one reply of theirs. */
const STICKY: AnnotationNodeView = {
  content: 'a cooler shot here',
  createdBy: THEM,
  createdAt: 1_757_000_000_000,
  replies: [{ id: 'r1', content: 'or warmer', createdBy: THEM, createdAt: 1_757_000_000_100 }],
};

let provider: FakeRpcProvider;

/**
 * Mount the sticky as the canvas does, for a Commenter whose canvas body is read-only.
 * @param role - The user's role.
 */
function mount(role: ProjectRole = 'commenter'): void {
  const state: SocketState = {
    provider: provider as never,
    synced: true,
    hasEverSynced: true,
    status: 'connected',
    writeAccess: role === 'owner' || role === 'editor' ? 'granted' : 'denied',
    authFailedReason: null,
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SpaceConnectionContext.Provider value={state}>
        <CanvasContext.Provider value={{ projectId: 'p1', spaceId: 's1', readOnly: !(role === 'owner' || role === 'editor'), myRole: role, caretProvider: provider as never }}>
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
              <AnnotationSticky data={STICKY} nodeId='n1' locked={false} />
            </AnnotationNamesContext.Provider>
          </CanvasActionsContext.Provider>
        </CanvasContext.Provider>
      </SpaceConnectionContext.Provider>
    </QueryClientProvider>,
  );
}

/** The reply box. */
const box = (): HTMLElement => screen.getByTestId('annotation-sticky-reply-input');

/**
 * Write a reply and press Enter.
 * @param text - The reply.
 */
function reply(text: string): void {
  fireEvent.focus(box());
  fillMentionBox(box(), text);
  fireEvent.keyDown(box(), { key: 'Enter' });
}

/**
 * The sending and failed entries on the sticky, in order.
 * @returns Their status and words.
 */
function entries(): Array<{ status: string | null; text: string }> {
  return screen.queryAllByTestId('annotation-send-entry').map((el) => ({ status: el.getAttribute('data-status'), text: el.textContent ?? '' }));
}

/**
 * Answer a request inside act.
 * @param request - The request.
 * @param answer - Collab's answer.
 */
async function answer(request: SentRequest, answer: Parameters<FakeRpcProvider['answer']>[1]): Promise<void> {
  await act(async () => {
    provider.answer(request, answer);
    await Promise.resolve();
  });
}

/** Let the 30 s wait for an answer run out. */
async function noAnswer(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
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

describe('a sticky reply while collab answers (A13)', () => {
  it('empties the box at once and shows the reply as sending at the end of the thread', async () => {
    mount();
    reply('slower please');
    await provider.waitForOnlyRequest();
    expect(mentionBoxText(box())).toBe('');
    expect(entries()).toHaveLength(1);
    expect(entries()[0]!.status).toBe('sending');
    expect(entries()[0]!.text).toContain('slower please');
    const last = screen.getByText('or warmer');
    const sending = screen.getByTestId('annotation-send-entry');
    expect(last.compareDocumentPosition(sending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sending.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps what is typed next while the first is unanswered, and after it lands', async () => {
    mount();
    reply('one');
    const first = await provider.waitForOnlyRequest();
    fireEvent.focus(box());
    fillMentionBox(box(), 'two');
    expect(mentionBoxText(box())).toBe('two');
    await answer(first, { ok: true });
    expect(entries()).toEqual([]);
    expect(mentionBoxText(box())).toBe('two');
  });

  it('marks it failed in place with Retry and Discard when collab refuses it, and says why once', async () => {
    mount();
    reply('slower please');
    await answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } });
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(screen.getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(screen.getByTestId('annotation-send-discard')).toBeInTheDocument();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(mentionBoxText(box())).toBe('');
  });

  it('marks it failed when no answer comes back, and says so once', async () => {
    vi.useFakeTimers();
    mount();
    reply('slower please');
    await provider.waitForOnlyRequest();
    await noAnswer();
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1);
  });

  it('retries an unanswered reply under the same request id, and sends its notices once it lands', async () => {
    vi.useFakeTimers();
    mount();
    reply('slower please');
    const first = await provider.waitForOnlyRequest();
    await noAnswer();
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    expect(entries()).toEqual([expect.objectContaining({ status: 'sending' })]);
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
    await answer(requests[1]!, { ok: true });
    expect(entries()).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![2]).toBe('slower please');
  });

  it('retries a refused reply under a new request id', async () => {
    mount();
    reply('slower please');
    const first = await provider.waitForOnlyRequest();
    await answer(first, { ok: false, error: { code: 'CONFLICT', message: 'full' } });
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).not.toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('discards a failed reply without asking, and sends nothing', async () => {
    mount();
    reply('slower please');
    await answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } });
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(entries()).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(provider.annotationRequests()).toHaveLength(1);
  });
});
