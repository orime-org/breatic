// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page answers the Agent's reads by itself (inner#2258, design
 * 5.2).
 *
 * A project-level watcher, which lives as long as the Project page and not
 * the Agent column, learns that a turn paused at a `request_space_content`
 * call two ways, each acted on only while the tab is in view: the
 * `chat:awaiting-read` message collab relays to this user on the project's
 * meta document, and `GET /chat/agent-status`, read when the watcher opens, when
 * the tab comes back into view or resumes, and when the page comes back from
 * the back/forward cache. Each time it reads the conversation's history,
 * reads the Spaces the waiting call asks for and sends them back as
 * `shared_spaces`, with no card. A 409 because the turn is busy or another
 * page answered first is said to nobody; any other refusal is told once and
 * not sent again. It reads no run stream and nothing on a timer.
 *
 * The server is `chatApi`, doubled per case, except the running list, which
 * is doubled at the request layer so that whichever client call reads it is
 * the one seen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { bodyOrTransfer, running } = vi.hoisted(() => ({
  bodyOrTransfer: vi.fn(async (_projectId: string, body: unknown) => body),
  running: { running_ids: [] as string[], awaiting_ids: [] as string[], unread_ids: [] as string[], awaiting_read_ids: [] as string[], offline_ids: [] as string[] },
}));
vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: (projectId: string, body: unknown) => bodyOrTransfer(projectId, body),
}));
vi.mock('@web/data/api/request', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    apiGet: vi.fn(async (url: string, ...rest: unknown[]) => {
      if (url === '/chat/agent-status') return { ...running };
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
import { resetSpaceReadWatcherForTests, spaceReadWatcher, type SpacesRead } from '@web/stores/space-read-watcher';
import { settle, stubRunWire, type RunWire } from '@web/test-utils/chat-run-wire';

const INPUT = { reason: 'To read the cast before answering.', spaces: [{ id: 'c1' }] };
const IDLE: ChatSyncAnswer = { pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 };
const STARTED: ChatSendAnswer = { status: 'start', pending: [], running: true };
const READ: SharedSpace[] = [
  {
    id: 'c1',
    name: 'Cast',
    kind: 'canvas',
    state: 'read',
    content: '{"nodes":[],"edges":[]}',
    total_chars: 23,
    detail: { selected_total: 0, selected_whole: 0, slim: false, texts_cut: 0, names_only: 0, edges_not_listed: 0, nodes_not_listed: 0, groups_not_listed: 0 },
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
 * @param call - The read's call id.
 * @returns The messages, oldest first.
 */
function history(conversationId: string, waiting = true, call = `req-${conversationId}`): StoredUiMessage[] {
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
        : [{ type: 'text', text: 'Ada and Ben.' }]),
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
 * The bodies that answered a read, in order.
 * @returns Each body.
 */
function answers(): Array<Record<string, unknown>> {
  return vi
    .mocked(chatApi.sendMessage)
    .mock.calls.map((c) => c[0] as Record<string, unknown>)
    .filter((b) => b.shared_spaces !== undefined);
}

/**
 * How often `GET /chat/agent-status` was read.
 * @returns The count.
 */
function runningReads(): number {
  return vi.mocked(apiGet).mock.calls.filter(([url]) => url === '/chat/agent-status').length;
}

/**
 * The page coming back into view.
 * @param persisted - Whether it comes back from the back/forward cache.
 */
function pageShown(persisted: boolean): void {
  const event = new Event('pageshow') as PageTransitionEvent;
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
}

const reader = vi.fn(async (_input: unknown, _signal: AbortSignal): Promise<SpacesRead> => ({ spaces: READ, context: CONTEXT }));

let wire: RunWire;
let told: ChatMishap[];
let unwatch: () => void;
let close: (() => void) | undefined;

beforeEach(() => {
  wire = stubRunWire();
  bodyOrTransfer.mockClear();
  reader.mockClear();
  running.running_ids = [];
  running.awaiting_read_ids = [];
  vi.mocked(apiGet).mockClear();
  vi.spyOn(chatApi, 'streamConfig').mockResolvedValue({
    heartbeatIntervalMs: 600_000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100,
    spaceListMaxItems: 200, spaceReadTimeoutMs: 20_000, runningPollIntervalMs: 5000, syncIntervalMs: 3000,
  });
  vi.spyOn(chatApi, 'readConversation').mockImplementation(async (id: string) => page(history(id)));
  vi.spyOn(chatApi, 'sync').mockResolvedValue(IDLE);
  vi.spyOn(chatApi, 'sendMessage').mockResolvedValue(STARTED);
  told = [];
  unwatch = watchChatMishaps((m) => told.push(m));
});

afterEach(() => {
  close?.();
  close = undefined;
  unwatch();
  resetSpaceReadWatcherForTests();
  resetChatLiveForTests();
  evictAllChatSessions();
  vi.restoreAllMocks();
});

/**
 * Open the watcher for the project, as the Project page does once its Space
 * list has synced, and let its one read of the running list land.
 */
async function openPage(): Promise<void> {
  close = spaceReadWatcher.open('p-1', { read: reader });
  await settle(10);
}

describe('the message that a turn paused at a read', () => {
  it('is answered with what was read and no card, while no Agent column shows the conversation', async () => {
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(reader).toHaveBeenCalledWith(INPUT, expect.any(AbortSignal));
    expect(answers()[0]).toMatchObject({
      message: '',
      project_id: 'p-1',
      conversation_id: 'c-1',
      shared_spaces: { toolCallId: 'req-c-1', spaces: READ },
      ...CONTEXT,
    });
    expect(told).toEqual([]);
    expect(wire.streams()).toEqual([]);
  });

  it('is left alone when the history holds no read waiting', async () => {
    vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => page(history(id, false)));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await settle(10);

    expect(vi.mocked(chatApi.readConversation)).toHaveBeenCalledWith('c-1');
    expect(answers()).toEqual([]);
    expect(reader).not.toHaveBeenCalled();
  });

  it('for another project, or before the page opened the watcher, is not acted on', async () => {
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await openPage();
    spaceReadWatcher.awaitingRead('p-2', 'c-2');
    await settle(10);

    expect(vi.mocked(chatApi.readConversation)).not.toHaveBeenCalled();
    expect(answers()).toEqual([]);
  });

  it('sends one answer for a pause announced again while its answer is on its way', async () => {
    let release!: () => void;
    reader.mockImplementationOnce(
      () =>
        new Promise<SpacesRead>((resolve) => {
          release = () => resolve({ spaces: READ, context: CONTEXT });
        }),
    );
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    spaceReadWatcher.awaitingRead('p-1', 'c-2');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-2' });
    release();

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    await settle(10);
    expect(answers().map((b) => b.conversation_id).sort()).toEqual(['c-1', 'c-2']);
  });

  it('answers a newer read the turn paused at once the answer before it is over', async () => {
    vi.mocked(chatApi.readConversation)
      .mockImplementationOnce(async () => page(history('c-1')))
      .mockImplementationOnce(async () => page(history('c-1', true, 'req-c-1b')));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(10);
    spaceReadWatcher.awaitingRead('p-1', 'c-1');

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => (b.shared_spaces as { toolCallId: string }).toolCallId)).toEqual(['req-c-1', 'req-c-1b']);
  });
});

describe('an answer the server turns away', () => {
  it('says nothing when the turn is busy, and sends nothing more on its own', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(409, { code: 409, reason: 'turn_busy' }));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(20);

    expect(answers()).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it('answers the same call when it is announced again after the turn was busy', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(refused(409, { code: 409, reason: 'turn_busy' }));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(10);
    spaceReadWatcher.awaitingRead('p-1', 'c-1');

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => (b.shared_spaces as { toolCallId: string }).toolCallId)).toEqual(['req-c-1', 'req-c-1']);
    expect(told).toEqual([]);
  });

  it('says nothing when another page already answered, whatever the call now stands at', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(409, { code: 409, call: { status: 'error' } }));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(10);

    expect(told).toEqual([]);
  });

  it('is told once for any other refusal, and is not sent again by the syncs of the conversation on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(402, { code: 402, message: 'Not enough credits.' }));
      vi.mocked(chatApi.sync).mockResolvedValue({ ...IDLE, awaiting: true });
      await openPage();
      chatLive.show('p-1', 'c-1');

      spaceReadWatcher.awaitingRead('p-1', 'c-1');
      await vi.waitFor(() => expect(told).toHaveLength(1));
      for (let i = 0; i < 4; i += 1) {
        await vi.advanceTimersByTimeAsync(3000);
        await settle(5);
      }

      expect(vi.mocked(chatApi.sync).mock.calls.length).toBeGreaterThan(2);
      expect(answers()).toHaveLength(1);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ projectId: 'p-1', conversationId: 'c-1' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('is sent and told once when the same pause is asked about again while its refused answer is on its way', async () => {
    let release!: () => void;
    reader.mockImplementationOnce(
      () =>
        new Promise<SpacesRead>((resolve) => {
          release = () => resolve({ spaces: READ, context: CONTEXT });
        }),
    );
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(402, { code: 402, message: 'Not enough credits.' }));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    release();

    await vi.waitFor(() => expect(told).toHaveLength(1));
    await settle(20);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(answers()).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it('is not sent again after the watcher closes and opens again, as when the meta connection comes back', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(402, { code: 402, message: 'Not enough credits.' }));
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(told).toHaveLength(1));

    close?.();
    await openPage();
    await settle(20);

    expect(reader).toHaveBeenCalledTimes(1);
    expect(answers()).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it('answers once it opens again a read the closing cut off before it was sent', async () => {
    reader.mockImplementationOnce(
      (_input, signal) =>
        new Promise<SpacesRead>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('closed', 'AbortError')));
        }),
    );
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(1));

    close?.();
    await settle(10);
    await openPage();

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(told).toEqual([]);
  });

  it('answers reads of two conversations whose calls share an id', async () => {
    vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => page(history(id, true, 'read-1')));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    spaceReadWatcher.awaitingRead('p-1', 'c-2');

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => b.conversation_id)).toEqual(['c-1', 'c-2']);
  });

  it('is not read or sent again when the same pause is asked about after its answer ended', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(402, { code: 402, message: 'Not enough credits.' }));
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(told).toHaveLength(1));

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    pageShown(true);
    await settle(20);

    expect(reader).toHaveBeenCalledTimes(1);
    expect(answers()).toHaveLength(1);
    expect(told).toHaveLength(1);
  });
});

/**
 * The server's refusal of a read's answer while new generation is paused
 * before a deploy, as `request.ts` builds it (inner#2522).
 * @param retryAfterSeconds - What its Retry-After names.
 * @returns The exception.
 */
function generationPaused(retryAfterSeconds = 30): ApiException {
  return new ApiException({
    status: 503,
    message: 'Not taking new generations for now.',
    fromServer: true,
    reason: 'generation_paused',
    details: { code: 503, message: 'Not taking new generations for now.', reason: 'generation_paused' },
    retryAfterSeconds,
  });
}

describe('an answer refused while a deploy is under way (inner#2522, design 3.4)', () => {
  it('forgets a read refused because new generation is paused, tells nobody and sends nothing on a timer, whatever Retry-After names', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(generationPaused(30));
    await openPage();
    vi.useFakeTimers();
    try {
      spaceReadWatcher.awaitingRead('p-1', 'c-1');
      for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(0);
      expect(answers()).toHaveLength(1);
      expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);
      expect(told).toEqual([]);

      // The Project page never asks the server again on a timer (root AGENTS.md): well past Retry-After, nothing more.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(0);
      expect(answers()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);
      expect(told).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers a read refused because new generation is paused again once resume announces it anew', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(generationPaused(30));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(10);
    spaceReadWatcher.awaitingRead('p-1', 'c-1');

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => (b.shared_spaces as { toolCallId: string }).toolCallId)).toEqual(['req-c-1', 'req-c-1']);
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);
    expect(told).toEqual([]);
  });

  it('answers a read refused because new generation is paused again once the watcher opens again', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(generationPaused(30));
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await settle(10);

    close?.();
    await openPage();

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => (b.shared_spaces as { toolCallId: string }).toolCallId)).toEqual(['req-c-1', 'req-c-1']);
    expect(told).toEqual([]);
  });

  for (const [what, err] of [
    ['a 503 because the server is shutting down', refused(503, { code: 503, message: 'Restarting.', reason: 'shutting_down' })],
    ['a network failure', new ApiException({ status: 0, message: 'Network Error', network: true })],
    ['an entry a gateway could not reach (502)', new ApiException({ status: 502, message: 'Request failed with status code 502' })],
    ['an entry a gateway timed out on (504)', new ApiException({ status: 504, message: 'Request failed with status code 504' })],
  ] as const) {
    it(`forgets the call without giving up on it after ${what}, and the next opening answers it`, async () => {
      vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(err);
      running.awaiting_read_ids = ['c-1'];
      await openPage();
      await vi.waitFor(() => expect(answers()).toHaveLength(1));
      await settle(10);
      expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);

      close?.();
      await openPage();

      await vi.waitFor(() => expect(answers()).toHaveLength(2));
      expect(answers().map((b) => (b.shared_spaces as { toolCallId: string }).toolCallId)).toEqual(['req-c-1', 'req-c-1']);
    });
  }

  it('still gives up on a read refused for any other reason, as today', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(refused(422, { code: 422, message: 'Too long.' }));
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true);

    close?.();
    await openPage();
    await settle(20);
    expect(answers()).toHaveLength(1);
  });
});

describe('a read the page gave up on', () => {
  it('is known as given up once a refusal was told, and the listeners hear of it', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValue(refused(402, { code: 402, message: 'Not enough credits.' }));
    const heard = vi.fn();
    const unhear = spaceReadWatcher.onGivenUp(heard);
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');

    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true));
    expect(heard).toHaveBeenCalled();
    expect(spaceReadWatcher.hasGivenUp('c-2', 'req-c-1')).toBe(false);
    unhear();
  });

  it('is not given up when the answer was taken, or the turn is busy or answered elsewhere', async () => {
    vi.mocked(chatApi.sendMessage)
      .mockResolvedValueOnce(STARTED)
      .mockRejectedValueOnce(refused(409, { code: 409, reason: 'turn_busy' }))
      .mockRejectedValueOnce(refused(409, { code: 409, call: { status: 'success', output: {} } }));
    await openPage();

    for (const id of ['c-1', 'c-2', 'c-3']) spaceReadWatcher.awaitingRead('p-1', id);

    await vi.waitFor(() => expect(answers()).toHaveLength(3));
    await settle(10);
    for (const id of ['c-1', 'c-2', 'c-3']) expect(spaceReadWatcher.hasGivenUp(id, `req-${id}`)).toBe(false);
  });
});

describe('how far an answer got when it failed', () => {
  it('gives up on a read whose history could not be read, and takes it up again once a later answer reads it', async () => {
    vi.mocked(chatApi.readConversation).mockRejectedValueOnce(refused(503, { code: 503, message: 'Restarting.' }));
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true);

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);
  });

  it('gives up on the reads it could not list without a toast, and takes one up again once it is announced', async () => {
    vi.mocked(apiGet).mockImplementationOnce(async () => {
      throw refused(503, { code: 503, message: 'Restarting.' });
    });
    await openPage();

    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true));
    expect(told).toEqual([]);

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);
  });

  it('forgets the unread list when the watcher closes, and when a later list reads', async () => {
    vi.mocked(apiGet).mockImplementationOnce(async () => {
      throw refused(503, { code: 503, message: 'Restarting.' });
    });
    await openPage();
    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-9', 'req-c-9')).toBe(true));

    pageShown(true);
    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-9', 'req-c-9')).toBe(false));

    vi.mocked(apiGet).mockImplementationOnce(async () => {
      throw refused(503, { code: 503, message: 'Restarting.' });
    });
    pageShown(true);
    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-9', 'req-c-9')).toBe(true));
    close?.();
    close = undefined;
    expect(spaceReadWatcher.hasGivenUp('c-9', 'req-c-9')).toBe(false);
  });

  it('forgets an unread history once a later read of it finds no read waiting', async () => {
    vi.mocked(chatApi.readConversation)
      .mockRejectedValueOnce(refused(503, { code: 503, message: 'Restarting.' }))
      .mockImplementationOnce(async () => page(history('c-1', false)));
    await openPage();
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true));

    spaceReadWatcher.awaitingRead('p-1', 'c-1');

    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false));
  });

  it('forgets an unread history once the user sends a message in the conversation', async () => {
    vi.mocked(chatApi.readConversation).mockRejectedValueOnce(refused(503, { code: 503, message: 'Restarting.' }));
    await openPage();
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true));

    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'go on', chips: [], spaces: CONTEXT });

    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1b')).toBe(false);
  });

  it('says nothing and marks nothing when the history read of a closed watcher fails, and the reopened one then answers', async () => {
    let fail!: () => void;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () =>
        new Promise<ConversationRead>((_resolve, reject) => {
          fail = () => reject(refused(503, { code: 503, message: 'Timed out.' }));
        }),
    );
    await openPage();
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await settle(5);

    close?.();
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    expect(vi.mocked(chatApi.readConversation)).toHaveBeenCalledTimes(1);
    fail();

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(told).toEqual([]);
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1b')).toBe(false);
  });

  it('keeps an unread mark when a later history read lands after the watcher closed', async () => {
    let land!: () => void;
    vi.mocked(chatApi.readConversation)
      .mockRejectedValueOnce(refused(503, { code: 503, message: 'Restarting.' }))
      .mockImplementationOnce(
        (id: string) =>
          new Promise<ConversationRead>((resolve) => {
            land = () => resolve(page(history(id)));
          }),
      );
    await openPage();
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true));
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(vi.mocked(chatApi.readConversation)).toHaveBeenCalledTimes(2));

    close?.();
    close = undefined;
    land();
    await settle(10);

    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true);
    expect(answers()).toEqual([]);
  });

  it('tells a refusal that lands after the watcher closed, gives up on it, and does not send it again on reopening', async () => {
    let refuse!: () => void;
    vi.mocked(chatApi.sendMessage).mockImplementationOnce(
      () =>
        new Promise<ChatSendAnswer>((_resolve, reject) => {
          refuse = () => reject(refused(402, { code: 402, message: 'Not enough credits.' }));
        }),
    );
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(vi.mocked(chatApi.sendMessage)).toHaveBeenCalledTimes(1));

    close?.();
    refuse();
    await settle(10);
    await openPage();
    await settle(20);

    expect(answers()).toHaveLength(1);
    expect(told).toHaveLength(1);
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true);
  });

  it('answers a read the closing cut off even when the reopened watcher looked before the cut-off was over', async () => {
    let cut!: () => void;
    reader.mockImplementationOnce(
      () =>
        new Promise<SpacesRead>((_resolve, reject) => {
          cut = () => reject(new DOMException('closed', 'AbortError'));
        }),
    );
    running.awaiting_read_ids = ['c-1'];
    await openPage();
    await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(1));

    close?.();
    await openPage();
    await settle(20);
    expect(answers()).toHaveLength(0);
    cut();

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(told).toEqual([]);
  });
});

/** History reads held until the case lets each land or fail, in the order they were made. */
interface HeldRead {
  land: () => void;
  fail: () => void;
}

/**
 * Hold every history read until the case lets it go.
 * @returns The reads, as they are made.
 */
function holdHistoryReads(): HeldRead[] {
  const held: HeldRead[] = [];
  vi.mocked(chatApi.readConversation).mockImplementation(
    (id: string) =>
      new Promise<ConversationRead>((resolve, reject) => {
        held.push({ land: () => resolve(page(history(id))), fail: () => reject(refused(503, { code: 503, message: 'Timed out.' })) });
      }),
  );
  return held;
}

describe('one answer of a conversation at a time', () => {
  it('reads the history once while announcements come in, and once more after that read is over', async () => {
    const held = holdHistoryReads();
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    running.awaiting_read_ids = ['c-1'];
    pageShown(true);
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await settle(10);
    expect(held).toHaveLength(1);

    held[0]!.land();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]!.land();
    await settle(10);

    expect(held).toHaveLength(2);
    expect(answers()).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it('says nothing of a failed history read while another announcement waits, and the rerun answers', async () => {
    const held = holdHistoryReads();
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]!.fail();
    await vi.waitFor(() => expect(held).toHaveLength(2));

    expect(told).toEqual([]);
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(false);
    held[1]!.land();
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(told).toEqual([]);
  });

  it('tells the failure once when the rerun fails its history read too', async () => {
    const held = holdHistoryReads();
    await openPage();

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]!.fail();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]!.fail();

    await vi.waitFor(() => expect(told).toHaveLength(1));
    await settle(10);
    expect(told).toHaveLength(1);
    expect(spaceReadWatcher.hasGivenUp('c-1', 'req-c-1')).toBe(true);
    expect(answers()).toEqual([]);
  });
});

describe('what the page does not answer from', () => {
  it('sending a message, answering a questionnaire or showing a paused conversation starts no answer and reads no stream for it', async () => {
    vi.mocked(chatApi.sync).mockResolvedValue({ ...IDLE, awaiting: true });
    await openPage();

    await chatLive.send({ projectId: 'p-1', conversationId: 'c-1', words: 'who is in the cast?', chips: [], spaces: CONTEXT });
    await chatLive.answerCard({
      projectId: 'p-1',
      conversationId: 'c-2',
      answer: { toolCallId: 'ask-1', answers: [] },
      spaces: CONTEXT,
    });
    chatLive.show('p-1', 'c-3');
    await settle(20);

    expect(vi.mocked(chatApi.sync).mock.calls.map(([id]) => id)).toContain('c-3');
    expect(answers()).toEqual([]);
    expect(wire.streams()).toEqual([]);
    expect(vi.mocked(chatApi.readConversation).mock.calls.map(([id]) => id)).not.toContain('c-2');
  });
});

describe('opening the Project page', () => {
  it('reads once which conversations wait at a read, and answers each of them', async () => {
    running.awaiting_read_ids = ['c-7', 'c-8'];
    running.running_ids = ['c-9'];

    await openPage();

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers().map((b) => [b.conversation_id, (b.shared_spaces as { toolCallId: string }).toolCallId]).sort()).toEqual([
      ['c-7', 'req-c-7'],
      ['c-8', 'req-c-8'],
    ]);
    await settle(20);
    expect(runningReads()).toBe(1);
    expect(told).toEqual([]);
  });
});

describe('the page coming back from the back/forward cache', () => {
  it('from the back/forward cache reads the waiting conversations once more and answers them', async () => {
    await openPage();
    expect(runningReads()).toBe(1);
    running.awaiting_read_ids = ['c-5'];

    pageShown(true);

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-5', shared_spaces: { toolCallId: 'req-c-5' } });
    expect(runningReads()).toBe(2);
  });

  it('on a plain load reads nothing more', async () => {
    await openPage();
    running.awaiting_read_ids = ['c-5'];

    pageShown(false);
    await settle(10);

    expect(runningReads()).toBe(1);
    expect(answers()).toEqual([]);
  });

  it('after the watcher closed reads nothing', async () => {
    await openPage();
    close?.();
    close = undefined;

    pageShown(true);
    await settle(10);

    expect(runningReads()).toBe(1);
  });
});

/**
 * Put the tab in or out of view, telling the page as the browser does.
 * @param hidden - Whether the tab goes out of view.
 * @param event - The event the browser fires for it.
 */
function tabTurns(hidden: boolean, event: 'visibilitychange' | 'resume' | null = 'visibilitychange'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  if (event !== null) document.dispatchEvent(new Event(event));
}

describe('a page in the background', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('leaves a paused read announced while hidden, and answers it once the tab is back in view', async () => {
    await openPage();
    tabTurns(true);
    running.awaiting_read_ids = ['c-1'];

    spaceReadWatcher.awaitingRead('p-1', 'c-1');
    await settle(10);
    expect(chatApi.readConversation).not.toHaveBeenCalled();
    expect(runningReads()).toBe(1);

    tabTurns(false);

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ conversation_id: 'c-1', shared_spaces: { toolCallId: 'req-c-1' } });
    expect(runningReads()).toBe(2);
  });

  it('opened while hidden, as when the meta connection comes back, reads no list until the tab is in view', async () => {
    tabTurns(true, null);
    running.awaiting_read_ids = ['c-2'];

    await openPage();
    expect(runningReads()).toBe(0);

    tabTurns(false);

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(runningReads()).toBe(1);
  });

  it('reads nothing when a frozen tab resumes still hidden, and reads the list when it resumes in view', async () => {
    await openPage();
    tabTurns(true);
    running.awaiting_read_ids = ['c-3'];

    tabTurns(true, 'resume');
    await settle(10);
    expect(runningReads()).toBe(1);

    tabTurns(false, 'resume');

    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(runningReads()).toBe(2);
  });

  it('reads nothing when shown from the back/forward cache while hidden', async () => {
    await openPage();
    tabTurns(true);
    running.awaiting_read_ids = ['c-4'];

    pageShown(true);
    await settle(10);

    expect(runningReads()).toBe(1);
    expect(answers()).toEqual([]);
  });

  it('reads nothing on going out of view, or on coming back after the watcher closed', async () => {
    await openPage();
    tabTurns(true);
    await settle(10);
    expect(runningReads()).toBe(1);

    close?.();
    close = undefined;
    tabTurns(false);
    tabTurns(false, 'resume');
    await settle(10);

    expect(runningReads()).toBe(1);
  });
});

describe('an answer that resumes a turn', () => {
  it('tells whoever listens as well when the request broke off after it was sent', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(refused(503, { code: 503, message: 'Restarting.' }));
    const resumed: string[] = [];
    const stop = spaceReadWatcher.onResumed((id) => resumed.push(id));
    try {
      await openPage();
      spaceReadWatcher.awaitingRead('p-1', 'c-1');
      await vi.waitFor(() => expect(resumed).toEqual(['c-1']));
    } finally {
      stop();
    }
  });

  it('tells whoever listens as well when the connection broke before our server answered, without giving up on the call', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(new ApiException({ status: 0, message: 'Network Error', network: true }));
    const resumed: string[] = [];
    const stop = spaceReadWatcher.onResumed((id) => resumed.push(id));
    try {
      await openPage();
      spaceReadWatcher.awaitingRead('p-1', 'c-1');
      await vi.waitFor(() => expect(resumed).toEqual(['c-1']));
      expect(told).toEqual([]);
    } finally {
      stop();
    }
  });

  it('tells nobody when our server refused the answer because new generation is paused', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(refused(503, { code: 503, message: 'Paused.', reason: 'generation_paused' }));
    const resumed: string[] = [];
    const stop = spaceReadWatcher.onResumed((id) => resumed.push(id));
    try {
      await openPage();
      spaceReadWatcher.awaitingRead('p-1', 'c-1');
      await vi.waitFor(() => expect(answers()).toHaveLength(1));
      await settle(10);
      expect(resumed).toEqual([]);
    } finally {
      stop();
    }
  });

  it('tells whoever listens which conversation it resumed', async () => {
    const resumed: string[] = [];
    const stop = spaceReadWatcher.onResumed((id) => resumed.push(id));
    try {
      await openPage();
      spaceReadWatcher.awaitingRead('p-1', 'c-1');
      await vi.waitFor(() => expect(resumed).toEqual(['c-1']));
    } finally {
      stop();
    }
  });
});
