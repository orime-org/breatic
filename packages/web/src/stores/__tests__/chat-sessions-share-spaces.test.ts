// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A read of Spaces the turn waits at (inner#1552) is answered by the page
 * itself (inner#2258, `space-read-watcher.test.ts`); a message the user
 * writes meanwhile closes it, and the conversation on screen draws the read
 * as closed by that message.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { bodyOrTransfer } = vi.hoisted(() => ({
  bodyOrTransfer: vi.fn(async (_projectId: string, body: unknown) => body),
}));
vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: (projectId: string, body: unknown) => bodyOrTransfer(projectId, body),
}));

import type { ChatSendAnswer, ChatSyncAnswer } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import type { ConversationRead, StoredUiMessage } from '@web/data/api/chat';
import { chatSessionFor, evictAllChatSessions } from '@web/stores/chat-sessions';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { watchChatMishaps, type ChatMishap } from '@web/stores/chat-mishaps';
import { settle, storesWhatIsDrawn, stubRunWire, type RunWire } from '@web/test-utils/chat-run-wire';

const IDLE: ChatSyncAnswer = { pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 };
const INPUT = { reason: 'To answer about the cast.', spaces: [{ id: 'c1' }] };

/**
 * The paused conversation as the server stores it.
 * @param request - The request call as it stands.
 * @returns The messages, oldest first.
 */
function paused(request: Record<string, unknown> = { state: 'input-available' }): StoredUiMessage[] {
  return [
    { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'what do the characters wear?' }], metadata: { turnIndex: 1, ts: '' } },
    {
      id: 'a-1',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Let me look first.' },
        { type: 'tool-request_space_content', toolCallId: 'req-1', input: INPUT, ...request },
        { type: 'data-ask-awaiting', data: { toolCallId: 'req-1' } },
      ] as StoredUiMessage['parts'],
      metadata: { turnIndex: 1, ts: '' },
    },
  ];
}

/**
 * The newest page of history.
 * @param messages - What it holds.
 * @returns The answer.
 */
function page(messages: StoredUiMessage[]): ConversationRead {
  return { conversation: { id: 'c-1' } as never, messages, hasMore: false };
}

/** What the server answers when the answer resumed a run. */
const STARTED: ChatSendAnswer = { status: 'start', pending: [], running: true };

let wire: RunWire;
let told: ChatMishap[];
let unwatch: () => void;

/**
 * The paused conversation's session.
 * @returns It.
 */
function pausedChat(): ReturnType<typeof chatSessionFor> {
  return chatSessionFor({ projectId: 'p-1', conversationId: 'c-1', history: paused(), onTitled: () => undefined });
}

/**
 * The request part in the session's messages.
 * @param chat - The session.
 * @returns The part.
 */
function requestPart(chat: ReturnType<typeof chatSessionFor>): Record<string, unknown> | undefined {
  return chat.messages.flatMap((m) => m.parts).find((p) => (p as { toolCallId?: string }).toolCallId === 'req-1') as
    | Record<string, unknown>
    | undefined;
}

beforeEach(async () => {
  wire = stubRunWire();
  bodyOrTransfer.mockClear();
  vi.spyOn(chatApi, 'streamConfig').mockResolvedValue({
    heartbeatIntervalMs: 600_000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, spaceReadMaxChars: 100_000,
    spaceListMaxItems: 200, selectedNodesMaxItems: 100, spaceReadTimeoutMs: 20_000, runningPollIntervalMs: 5000, syncIntervalMs: 3000,
  });
  vi.spyOn(chatApi, 'readConversation').mockResolvedValue(page(paused()));
  vi.spyOn(chatApi, 'sync').mockResolvedValue(IDLE);
  vi.spyOn(chatApi, 'sendMessage').mockResolvedValue(STARTED);
  told = [];
  unwatch = watchChatMishaps((m) => told.push(m));
  chatLive.show('p-1', 'c-1');
  await settle();
});

afterEach(() => {
  unwatch();
  resetChatLiveForTests();
  evictAllChatSessions();
  vi.restoreAllMocks();
});

describe('writing a message instead of answering', () => {
  it('shows the request card it closed as replied to', async () => {
    const chat = pausedChat();
    vi.mocked(chatApi.readConversation).mockResolvedValue(
      page([
        ...paused(),
        { id: 'u-2', role: 'user', parts: [{ type: 'text', text: 'never mind, something else' }], metadata: { turnIndex: 2, ts: '' } },
      ]),
    );

    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'never mind, something else', chips: [], spaces: {} });
    await settle();
    const s = wire.last()!;
    storesWhatIsDrawn(() => chat.messages, 'c-1');
    s.push({ type: 'data-ask-replied', data: { toolCallId: 'req-1' } });
    s.push({ type: 'start', messageId: 'named-by-the-server' });
    s.push({ type: 'text-start', id: 't' });
    s.push({ type: 'text-delta', id: 't', delta: 'Sure.' });
    s.push({ type: 'text-end', id: 't' });
    s.push({ type: 'finish' });
    s.close();
    await settle();

    expect(requestPart(chat)).toMatchObject({ state: 'output-available', output: { repliedInChat: true } });
  });
});
