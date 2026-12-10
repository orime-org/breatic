// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A thread card's reply box while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-10-2291-annotation-sending`): the card Motion and canvas media annotations share, over the Motion store,
 * for a Commenter. A sent reply leaves the box at once and waits at the end of the thread as "sending"; landed, it
 * goes; refused or unanswered, it stays as "failed" with Retry and Discard, said once. A retry resends under the first
 * request id unless collab refused it, and the reply's notices go out once, when it lands.
 *
 * The entry is `annotation-send-entry` (`data-status` `sending` or `failed`), its buttons `annotation-send-retry` and
 * `annotation-send-discard`, as on every box the send queue serves.
 */

import { DefaultThreadStoreAuth, type ThreadData } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { webAnimationAnnotationThreads } from '@breatic/shared';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast, muteToasts: vi.fn(), _unmuteToastsForTests: vi.fn() }));
vi.mock('@web/data/use-user-profiles', () => ({ useUserProfiles: () => new Map() }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { FakeRpcProvider, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { ThreadStoreCard } from '@web/spaces/document/ThreadStoreCard';
import { webAnimationAnnotationStore } from '@web/spaces/web-animation/annotation-thread-store';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SPACE = '44444444-4444-4444-8444-444444444444';
const EXECUTION = '66666666-6666-4666-8666-666666666666';

let provider: FakeRpcProvider;

beforeEach(() => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
});

afterEach(() => {
  cleanup();
  resetAnnotationSendQueueForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
  _resetForTests();
});

/**
 * Seeds a thread somebody else opened in the Motion document, and renders its card for a Commenter.
 * @returns Nothing.
 */
async function openCard(): Promise<void> {
  const doc = getDoc(docName.webAnimationSpace(PROJECT, SPACE));
  const seed = new YjsThreadStore('u-them', webAnimationAnnotationThreads(doc), new DefaultThreadStoreAuth('u-them', 'editor'));
  const created = await seed.createThread({
    initialComment: { body: asCommentBody('Logo too small') as never },
    metadata: { webAnimationAnchor: { executionId: EXECUTION, timeSeconds: 1, point: null } },
  });
  const thread = seed.getThread(created.id) as ThreadData;
  const store = webAnimationAnnotationStore({ doc, readWho: () => ({ role: 'commenter', viewerId: 'u-me' }) });

  /**
   * The card with its unsent reply kept beside it, as the Space keeps it.
   * @returns The card.
   */
  function Card(): React.JSX.Element {
    const [draft, setDraft] = React.useState('');
    return (
      <ThreadStoreCard thread={thread} quote='0:01.0' store={store} myRole='commenter' viewerId='u-me' canWrite
        draft={draft} onDraft={(_threadId, body) => setDraft(body)} failedMessage='Annotation failed'
        noticeTarget={(threadId) => ({ surface: 'canvas-media', nodeId: 'n1', threadId })} />
    );
  }
  render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><Card /></TooltipProvider></QueryClientProvider>);
}

/** The reply box. */
const box = (): HTMLElement => screen.getByTestId('doc-comment-reply-input');

/**
 * Writes a reply and presses its send button.
 * @param text - The reply.
 */
function sendReply(text = 'Agreed, bigger'): void {
  fillMentionBox(box(), text);
  fireEvent.click(screen.getByTestId('doc-comment-reply-save'));
}

/**
 * The sending and failed entries on the card, in order.
 * @returns Their status and words.
 */
function entries(): Array<{ status: string | null; text: string }> {
  return screen.queryAllByTestId('annotation-send-entry').map((el) => ({ status: el.getAttribute('data-status'), text: el.textContent ?? '' }));
}

/**
 * Answer a request inside act.
 * @param request - The request.
 * @param reply - Collab's answer.
 */
async function answer(request: SentRequest, reply: Parameters<FakeRpcProvider['answer']>[1]): Promise<void> {
  await act(async () => {
    provider.answer(request, reply);
    await Promise.resolve();
  });
}

/** Let the 30 s wait for an answer run out. */
async function noAnswer(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
}

describe('a thread card reply while collab answers (A13)', () => {
  it('empties the box at once and shows the reply as sending at the end of the thread', async () => {
    await openCard();
    sendReply();
    await provider.waitForOnlyRequest();
    expect(mentionBoxText(box())).toBe('');
    expect(entries()).toEqual([expect.objectContaining({ status: 'sending' })]);
    expect(entries()[0]!.text).toContain('Agreed, bigger');
    const lastComment = screen.getAllByTestId('doc-comment-entry').at(-1)!;
    const sending = screen.getByTestId('annotation-send-entry');
    expect(lastComment.compareDocumentPosition(sending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sending.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps what is typed next while the first is unanswered, and after it lands', async () => {
    await openCard();
    sendReply('one');
    const first = await provider.waitForOnlyRequest();
    fillMentionBox(box(), 'two');
    expect(mentionBoxText(box())).toBe('two');
    await answer(first, { ok: true });
    expect(entries()).toEqual([]);
    expect(mentionBoxText(box())).toBe('two');
  });

  it('marks it failed in place with Retry and Discard when collab refuses it, and says why once', async () => {
    await openCard();
    sendReply();
    await answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(screen.getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(screen.getByTestId('annotation-send-discard')).toBeInTheDocument();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(mentionBoxText(box())).toBe('');
  });

  it('marks it failed when no answer comes back, and says so once', async () => {
    await openCard();
    vi.useFakeTimers();
    sendReply();
    await provider.waitForOnlyRequest();
    await noAnswer();
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1);
  });

  it('retries an unanswered reply under the same request id, and sends its notices once it lands', async () => {
    await openCard();
    vi.useFakeTimers();
    sendReply();
    const first = await provider.waitForOnlyRequest();
    await noAnswer();
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    expect(entries()).toEqual([expect.objectContaining({ status: 'sending' })]);
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
    expect(notify).not.toHaveBeenCalled();
    await answer(requests[1]!, { ok: true });
    expect(entries()).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('retries a refused reply under a new request id', async () => {
    await openCard();
    sendReply();
    const first = await provider.waitForOnlyRequest();
    await answer(first, { ok: false, error: { code: 'CONFLICT', message: 'full' } });
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).not.toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('discards a failed reply without asking, and sends nothing', async () => {
    await openCard();
    sendReply();
    await answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(entries()).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(provider.annotationRequests()).toHaveLength(1);
  });
});
