// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A thread card's reply when collab does not take it (inner#2291 design 4.3 and demo 2.1): a refusal is a warning
 * that says why, a request that gets no answer says it was not sent, and in both the reply stays in its box. The card
 * is the one Motion and canvas media annotations share, over the Motion store, whose writes go to collab; the reply
 * box is open to a Commenter.
 */

import { DefaultThreadStoreAuth, type ThreadData } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import { TooltipProvider } from '@web/components/ui/tooltip';
import { FakeRpcProvider } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { ThreadStoreCard } from '@web/spaces/document/ThreadStoreCard';
import { webAnimationAnnotationStore } from '@web/spaces/web-animation/annotation-thread-store';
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
        draft={draft} onDraft={(_threadId, body) => setDraft(body)} failedMessage='Annotation failed' />
    );
  }
  render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><Card /></TooltipProvider></QueryClientProvider>);
}

/** Writes a reply and presses its send button. */
function sendReply(): void {
  fillMentionBox(screen.getByTestId('doc-comment-reply-input'), 'Agreed, bigger');
  fireEvent.click(screen.getByTestId('doc-comment-reply-save'));
}

describe('a reply collab does not take', () => {
  it('sends the reply as annotation:comment:add', async () => {
    await openCard();
    sendReply();
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:comment:add');
    expect(request.payload).toMatchObject({ spaceId: SPACE, target: { surface: 'motion' } });
  });

  it('says why in a warning when collab refuses it, and keeps the reply', async () => {
    await openCard();
    sendReply();
    const request = await provider.waitForOnlyRequest();
    act(() => {
      provider.answer(request, { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    });
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(toast.error).not.toHaveBeenCalled();
    expect(mentionBoxText(screen.getByTestId('doc-comment-reply-input'))).toBe('Agreed, bigger');
  });

  it('says it was not sent when no answer comes back, and keeps the reply', async () => {
    await openCard();
    vi.useFakeTimers();
    sendReply();
    await provider.waitForOnlyRequest();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1);
    expect(mentionBoxText(screen.getByTestId('doc-comment-reply-input'))).toBe('Agreed, bigger');
  });
});
