// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page answers the Agent's reads by itself (inner#2258, design
 * 5.2).
 *
 * A project-level watcher, which lives as long as the Project page and not
 * the Agent column, follows the run stream of each conversation this page
 * sent to or answered. When a stream ends and the history holds a
 * `request_space_content` call still waiting, it reads the Spaces asked for
 * and sends them back as `shared_spaces`, with no card. A 409 because the
 * turn is still busy, or because another page already answered, is said to
 * nobody; a busy turn is answered again when its next stream ends. When the
 * page opens it asks `GET /chat/running` once which conversations wait at a
 * read and answers each. Nothing here reads the server on a timer.
 *
 * The run streams are the stand-in of `test-utils/chat-run-wire.ts`; the
 * rest of the server is `chatApi`, doubled per case, except the running
 * list, which is doubled at the request layer so that whichever client call
 * reads it is the one seen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { bodyOrTransfer, running } = vi.hoisted(() => ({
  bodyOrTransfer: vi.fn(async (_projectId: string, body: unknown) => body),
  running: { conversation_ids: [] as string[], awaiting_conversation_ids: [] as string[] },
}));
vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: (projectId: string, body: unknown) => bodyOrTransfer(projectId, body),
}));
vi.mock('@web/data/api/request', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    apiGet: vi.fn(async (url: string, ...rest: unknown[]) => {
      if (url === '/chat/running') return { ...running };
      return (actual.apiGet as (...a: unknown[]) => unknown)(url, ...rest);
    }),
  };
});

import type { ChatSendAnswer, ChatSyncAnswer, SharedSpace } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import type { ConversationRead, StoredUiMessage } from '@web/data/api/chat';
import { apiGet } from '@web/data/api/request';
import { ApiException } from '@web/data/api/types';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { evictAllChatSessions } from '@web/stores/chat-sessions';
import { watchChatMishaps, type ChatMishap } from '@web/stores/chat-mishaps';
import { resetSpaceReadWatcherForTests, spaceReadWatcher } from '@web/stores/space-read-watcher';
import { BEAT, settle, stubRunWire, type RunWire } from '@web/test-utils/chat-run-wire';

const INPUT = { reason: 'To read the cast before answering.', spaces: [{ id: 'c1' }] };
const IDLE: ChatSyncAnswer = { pending: [], running: false, awaiting: false, next_sync_ms: 3000 };
const STARTED: ChatSendAnswer = { status: 'start', pending: [], running: true };
const READ: SharedSpace[] = [
  {
    id: 'c1',
    name: 'Cast',
    kind: 'canvas',
    state: 'read',
    content: '{"nodes":[],"edges":[]}',
    total_chars: 23,
    detail: { selected_total: 0, selected_attached: 0, selected_whole: 0, slim: false, texts_cut: 0, names_only: 0, edges_not_listed: 0, nodes_not_listed: 0, groups_not_listed: 0 },
  },
];
const CONTEXT = {
  spaces: [{ id: 'c1', name: 'Cast', kind: 'canvas' as const }, { id: 'd1', name: 'Script', kind: 'document' as const }],
  spaces_total: 2,
  current_space_id: 'd1',
};

/**
 * A conversation's history, the reply stopped at a read or done.
 * @param conversationId - Whose; it names the call so answers can be told apart.
 * @param waiting - Whether the read is still waiting.
 * @returns The messages, oldest first.
 */
function history(conversationId: string, waiting = true): StoredUiMessage[] {
  const call = `req-${conversationId}`;
  return [
    { id: `u-${conversationId}`, role: 'user', parts: [{ type: 'text', text: 'who is in the cast?' }], metadata: { turnIndex: 1, ts: '' } },
    {
      id: `a-${conversationId}`,
      role: 'assistant',
      parts: (waiting
        ? [
          { type: 'tool-request_space_content', toolCallId: call, input: INPUT, state: 'input-available' },
          { type: 'data-ask-awaiting', data: { toolCallId: call } },
        ]
        : [{ type: 'text', text: 'Ada and Ben.' }]) as StoredUiMessage['parts'],
      metadata: { turnIndex: 1, ts: '' },
    },
  ];
}

/**
 * The newest page of a conversation's history.
 * @param messages - What it holds.
 * @returns The answer.
 */
function page(messages: StoredUiMessage[]): ConversationRead {
  return { conversation: { id: 'c-1' } as never, messages, hasMore: false };
}

/**
 * A refusal as axios hands it over.
 * @param status - The HTTP status.
 * @param details - The server's `error` body.
 * @returns The exception.
 */
function refused(status: number, details: Record<string, unknown> = {}): ApiException {
  return new ApiException({ status, message: 'Refused.', fromServer: true, details });
}

/**
 * The bodies sent, in order.
 * @returns Each body.
 */
function bodies(): Array<Record<string, unknown>> {
  return vi.mocked(chatApi.sendMessage).mock.calls.map((c) => c[0] as Record<string, unknown>);
}

/**
 * The bodies that answered a read, in order.
 * @returns Each body.
 */
function answers(): Array<Record<string, unknown>> {
  return bodies().filter((b) => b.shared_spaces !== undefined);
}

/**
 * Wait for the watcher to open a stream for a conversation, and end it the way the server does.
 * @param conversationId - The conversation.
 * @param nth - Which of its streams, counting from 1.
 */
async function endStream(conversationId: string, nth = 1): Promise<void> {
  await vi.waitFor(() => expect(wire.streams().filter((s) => s.conversationId === conversationId).length).toBeGreaterThanOrEqual(nth));
  const stream = wire.streams().filter((s) => s.conversationId === conversationId)[nth - 1]!;
  stream.push(BEAT);
  stream.close();
  await settle();
}

const reader = vi.fn(async (_conversationId: string, _input: unknown, _signal: AbortSignal): Promise<SharedSpace[]> => READ);

let wire: RunWire;
let told: ChatMishap[];
let unwatch: () => void;

beforeEach(() => {
  wire = stubRunWire();
  bodyOrTransfer.mockClear();
  reader.mockClear();
  running.conversation_ids = [];
  running.awaiting_conversation_ids = [];
  vi.mocked(apiGet).mockClear();
  vi.spyOn(chatApi, 'streamConfig').mockResolvedValue({
    heartbeatIntervalMs: 600_000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100,
    spaceListMaxItems: 200, spaceReadTimeoutMs: 20_000, runningPollIntervalMs: 5000, syncIntervalMs: 3000,
  });
  vi.spyOn(chatApi, 'readConversation').mockImplementation(async (id: string) => page(history(id)));
  vi.spyOn(chatApi, 'sync').mockResolvedValue(IDLE);
  vi.spyOn(chatApi, 'sendMessage').mockResolvedValue(STARTED);
  told = [];
  unwatch = watchChatMishaps((m) => told.push(m));
});

afterEach(() => {
  unwatch();
  resetSpaceReadWatcherForTests();
  resetChatLiveForTests();
  evictAllChatSessions();
  vi.restoreAllMocks();
});

/**
 * Open the watcher for the project, as the Project page does when it mounts.
 */
function openPage(): void {
  spaceReadWatcher.open('p-1', { read: reader, spaces: () => CONTEXT });
}

describe('a conversation this page sent to', () => {
  it('is answered when its stream ends at a read, with what was read and no card, while no Agent column shows it', async () => {
    openPage();
    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'who is in the cast?', chips: [], spaces: CONTEXT });

    await endStream('c-1');

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(reader).toHaveBeenCalledWith('c-1', INPUT, expect.any(AbortSignal));
    expect(answers()[0]).toMatchObject({
      message: '',
      project_id: 'p-1',
      conversation_id: 'c-1',
      shared_spaces: { toolCallId: 'req-c-1', decision: 'shared', spaces: READ },
      ...CONTEXT,
    });
    expect(told).toEqual([]);
  });

  it('is left alone when its stream ends with no read waiting', async () => {
    vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => page(history(id, false)));
    openPage();
    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'who is in the cast?', chips: [], spaces: CONTEXT });

    await endStream('c-1');
    await settle(10);

    expect(vi.mocked(chatApi.readConversation)).toHaveBeenCalledWith('c-1');
    expect(answers()).toEqual([]);
    expect(reader).not.toHaveBeenCalled();
  });
});

describe('an answer the server turns away', () => {
  it('says nothing while the turn is still busy, and answers again when its next stream ends', async () => {
    vi.mocked(chatApi.sendMessage)
      .mockResolvedValueOnce(STARTED)
      .mockRejectedValueOnce(refused(409, { code: 409, reason: 'turn_busy' }))
      .mockResolvedValue(STARTED);
    openPage();
    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'who is in the cast?', chips: [], spaces: CONTEXT });

    await endStream('c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(told).toEqual([]);

    await endStream('c-1', 2);

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers()[1]).toMatchObject({ conversation_id: 'c-1', shared_spaces: { toolCallId: 'req-c-1', decision: 'shared' } });
    expect(told).toEqual([]);
  });

  it('says nothing when another page already answered, whatever the call now stands at', async () => {
    vi.mocked(chatApi.sendMessage)
      .mockResolvedValueOnce(STARTED)
      .mockRejectedValueOnce(refused(409, { code: 409, call: { status: 'error' } }));
    openPage();
    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'who is in the cast?', chips: [], spaces: CONTEXT });

    await endStream('c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(10);

    expect(told).toEqual([]);
  });
});

describe('a follow with no stream to read', () => {
  it('sends the answer once when the turn stays busy and no run is there to wait for', async () => {
    for (let i = 0; i < 40; i += 1) wire.noRunNext();
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(409, { code: 409, reason: 'turn_busy' }));
    openPage();

    spaceReadWatcher.follow('c-1');
    await settle(40);

    expect(answers()).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it('reads again when it is asked to follow while its last look found no run', async () => {
    const inner = globalThis.fetch;
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let fetched = 0;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      fetched += 1;
      if (fetched === 2) await held;
      return inner(...args);
    });
    vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => page(history(id, false)));
    openPage();
    spaceReadWatcher.follow('c-1');
    await vi.waitFor(() => expect(wire.streams()).toHaveLength(1));
    wire.noRunNext();
    await endStream('c-1');
    await vi.waitFor(() => expect(fetched).toBe(2));

    // A run opens and pauses at a read while the look that finds none is on its way.
    vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => page(history(id)));
    spaceReadWatcher.follow('c-1');
    release();

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-1', shared_spaces: { toolCallId: 'req-c-1' } });
  });
});

describe('leaving the page', () => {
  it('says nothing of the streams a navigation cuts off', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    openPage();
    spaceReadWatcher.follow('c-1');
    await vi.waitFor(() => expect(wire.streams()).toHaveLength(1));

    window.dispatchEvent(new Event('pagehide'));
    wire.streams()[0]!.breakOff();
    await settle(10);

    expect(logged.mock.calls.filter(([what]) => String(what).includes('not being followed'))).toEqual([]);
  });
});

describe('a run the page learns of other than by sending', () => {
  it('is followed once a questionnaire answered here resumes it, and a read it then pauses at is answered', async () => {
    openPage();
    await chatLive.answerCard({
      projectId: 'p-1',
      conversationId: 'c-1',
      toolCallId: 'ask-1',
      card: { answer: { toolCallId: 'ask-1', answers: [] } as never },
      spaces: CONTEXT,
    });

    await endStream('c-1');

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-1', shared_spaces: { toolCallId: 'req-c-1' } });
    expect(told).toEqual([]);
  });

  it('is followed when it was running as the page opened, and a read it then pauses at is answered', async () => {
    running.conversation_ids = ['c-9'];

    openPage();
    await endStream('c-9');

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-9', shared_spaces: { toolCallId: 'req-c-9' } });
  });

  it('is followed when a sync of the conversation on screen says it waits and is not running', async () => {
    vi.mocked(chatApi.sync).mockResolvedValue({ ...IDLE, awaiting: true });
    wire.noRunNext();
    openPage();

    chatLive.show('p-1', 'c-3');

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-3', shared_spaces: { toolCallId: 'req-c-3' } });
  });
});

describe('opening the Project page', () => {
  it('asks once which conversations wait at a read, and answers each of them', async () => {
    running.awaiting_conversation_ids = ['c-7', 'c-8'];
    wire.noRunNext();
    wire.noRunNext();

    openPage();

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => [b.conversation_id, (b.shared_spaces as { toolCallId: string }).toolCallId]).sort()).toEqual([
      ['c-7', 'req-c-7'],
      ['c-8', 'req-c-8'],
    ]);
    await settle(20);
    expect(vi.mocked(apiGet).mock.calls.filter(([url]) => url === '/chat/running')).toHaveLength(1);
    expect(told).toEqual([]);
  });
});
