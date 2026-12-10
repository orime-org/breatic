// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A thread card's reply goes to collab (inner#2291 design 4.2): the card Motion and canvas media annotations share,
 * over the Motion store, sends a Commenter's reply as an `annotation:comment:add` request. What the reply shows while
 * collab answers, and when it is refused or unanswered, is `ThreadStoreCard.sending.test.tsx`'s (A13).
 */

import { DefaultThreadStoreAuth, type ThreadData } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import * as React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
import { fillMentionBox } from '@web/test-utils/mention-box';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SPACE = '44444444-4444-4444-8444-444444444444';
const EXECUTION = '66666666-6666-4666-8666-666666666666';

let provider: FakeRpcProvider;

beforeEach(() => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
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

describe('a thread card reply', () => {
  it('sends the reply as annotation:comment:add', async () => {
    await openCard();
    sendReply();
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:comment:add');
    expect(request.payload).toMatchObject({ spaceId: SPACE, target: { surface: 'motion' } });
  });
});
