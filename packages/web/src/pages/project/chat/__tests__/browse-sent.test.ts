// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Walking back through what was sent in a conversation (inner#1568): the
 * messages come from the conversation itself, older pages are read when the
 * loaded ones run out, and what was half-written waits where it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ChatApiModule from '@web/data/api/chat';

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: { streamPath: actual.chatApi.streamPath, streamConfig: vi.fn(), openChat: vi.fn(), messagesBefore: vi.fn() },
  };
});

import { attachmentPart, USER_MESSAGE_DATA_PART, type ChatAttachedChip } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import { browseSent, resetBrowseSentForTests } from '@web/pages/project/chat/browse-sent';
import { chatAttachments, type TrayItem } from '@web/stores/chat-attachments';
import { watchChatMishaps } from '@web/stores/chat-mishaps';
import { chatSessionFor, prependHistory } from '@web/stores/chat-sessions';
import { chatWaiting } from '@web/stores/chat-waiting';
import { useChatLive } from '@web/stores/chat-live';
import { composerHistory } from '@web/stores/composer-history';
import { conversationRuntime, _resetForTests } from '@web/stores/conversation-runtime';
import { settle } from '@web/test-utils/chat-run-wire';

const P = 'p-1';
const C = 'c-1';
const LIMITS = { maxItems: 10, maxChars: 200_000 };
const COVER: ChatAttachedChip = { id: 'a1', type: 'image', name: 'cover.png', data_snapshot: { url: 'u' } };

/**
 * A message the user sent, as the server hands it over.
 * @param words - What it says; its id too.
 * @param turn - Its turn.
 * @param chips - What it carried.
 * @returns The message.
 */
function said(words: string, turn: number, chips: ChatAttachedChip[] = []): never {
  return {
    id: `${words}-${String(turn)}`,
    role: 'user',
    parts: [...chips.map(attachmentPart), { type: 'text', text: words }],
    metadata: { turnIndex: turn },
  } as never;
}

/**
 * A reply, with any messages it took in while it ran.
 * @param turn - Its turn.
 * @param takenIn - The words of each.
 * @returns The message.
 */
function reply(turn: number, takenIn: string[] = []): never {
  return {
    id: `r-${String(turn)}`,
    role: 'assistant',
    parts: [
      { type: 'text', text: 'answer' },
      ...takenIn.map((words) => ({ type: USER_MESSAGE_DATA_PART, data: { id: `t-${words}`, words, chips: [], sentAt: '' } })),
    ],
    metadata: { turnIndex: turn },
  } as never;
}

/**
 * Open the conversation on a page of messages.
 * @param messages - The page.
 * @param hasMore - Whether older ones exist.
 */
async function open(messages: never[], hasMore = false): Promise<void> {
  vi.mocked(chatApi.openChat).mockResolvedValue({
    conversations: [{ id: C }],
    hasMoreConversations: false,
    current: { conversation: { id: C, title: null, agentModel: { id: 'm', name: 'M' } }, messages, hasMore },
  } as never);
  await conversationRuntime.ensureLoaded(P);
  chatSessionFor({ projectId: P, conversationId: C, history: messages, onTitled: () => {} });
}

const shown = vi.fn();

/**
 * Press an arrow.
 * @param direction - Which way.
 * @returns Whether the press was taken.
 */
async function go(direction: 'older' | 'newer'): Promise<boolean> {
  const taken = browseSent(P, C, direction, shown);
  await settle();
  return taken;
}

/**
 * What the box holds.
 * @returns Its words.
 */
function box(): string {
  return conversationRuntime.draftOf(C);
}

beforeEach(() => {
  shown.mockClear();
  vi.mocked(chatApi.messagesBefore).mockReset();
  vi.mocked(chatApi.streamConfig).mockResolvedValue({ composerHistoryMaxMessages: 50 } as never);
});

afterEach(() => {
  resetBrowseSentForTests();
  composerHistory.forget([C]);
  useChatLive.setState({ sending: {} });
  _resetForTests();
});

describe('walking back through what was sent', () => {
  it('goes from the newest to the oldest and leaves the key alone past it', async () => {
    await open([said('one', 1), reply(1), said('two', 2), reply(2)]);

    expect(await go('older')).toBe(true);
    expect(box()).toBe('two');
    expect(await go('older')).toBe(true);
    expect(box()).toBe('one');
    expect(await go('older')).toBe(false);
    expect(box()).toBe('one');
    expect(shown).toHaveBeenCalledTimes(2);
  });

  it('comes back to the unsent draft, and has nothing newer than it', async () => {
    await open([said('one', 1), said('two', 2)]);
    conversationRuntime.setDraft(C, 'half a sen');

    await go('older');
    await go('older');
    await go('newer');
    expect(box()).toBe('two');
    expect(await go('newer')).toBe(true);
    expect(box()).toBe('half a sen');
    expect(await go('newer')).toBe(false);
  });

  it('counts what waits for the Agent and what a running reply took in, in the order sent', async () => {
    await open([said('one', 1), reply(1, ['two'])]);
    chatWaiting.fromSend(C, [{ id: 'w', sentAt: '', words: 'three', chips: [] }]);

    const seen: string[] = [];
    while (await go('older')) seen.push(box());
    expect(seen).toEqual(['three', 'two', 'one']);
  });

  it('counts the same message sent twice in a row once, attachments told apart', async () => {
    await open([said('again', 1), said('again', 2), said('again', 3, [COVER])]);

    await go('older');
    expect(chatAttachments.trayOf(C).map((i) => i.id)).toEqual(['a1']);
    await go('older');
    expect(chatAttachments.trayOf(C)).toEqual([]);
    expect(await go('older')).toBe(false);
  });

  it('has nothing to show in a conversation where nothing was sent', async () => {
    await open([]);
    expect(await go('older')).toBe(false);
    expect(chatApi.messagesBefore).not.toHaveBeenCalled();
  });

  it('reads older pages past what is loaded, without changing the messages on screen', async () => {
    await open([said('five', 5)], true);
    vi.mocked(chatApi.messagesBefore)
      .mockResolvedValueOnce({ messages: [reply(4)], hasMore: true })
      .mockResolvedValueOnce({ messages: [said('one', 1)], hasMore: false });

    await go('older');
    await go('older');
    expect(box()).toBe('one');
    expect(vi.mocked(chatApi.messagesBefore).mock.calls.map((c) => c[1])).toEqual([5, 4]);
    expect(chatSessionFor({ projectId: P, conversationId: C, history: [], onTitled: () => {} }).messages).toHaveLength(1);
    expect(await go('older')).toBe(false);
  });

  it('stops at the configured count, older pages unread', async () => {
    vi.mocked(chatApi.streamConfig).mockResolvedValue({ composerHistoryMaxMessages: 2 } as never);
    await open([said('one', 1), said('two', 2), said('three', 3)], true);

    await go('older');
    await go('older');
    expect(box()).toBe('two');
    expect(await go('older')).toBe(false);
    expect(box()).toBe('two');
    expect(chatApi.messagesBefore).not.toHaveBeenCalled();
  });

  it('says so when an older page cannot be read, and can be asked again', async () => {
    const told = vi.fn();
    const unwatch = watchChatMishaps(told);
    await open([said('five', 5)], true);
    await go('older');
    vi.mocked(chatApi.messagesBefore)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ messages: [said('one', 1)], hasMore: false });

    await go('older');
    expect(box()).toBe('five');
    expect(told).toHaveBeenCalledTimes(1);
    await go('older');
    expect(box()).toBe('one');
    unwatch();
  });

  it('leaves the box alone when the user wrote or sent while a page was on its way', async () => {
    await open([said('five', 5)], true);
    await go('older');
    let answer: (page: never) => void = () => undefined;
    const asked = (): void => {
      vi.mocked(chatApi.messagesBefore).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
    };

    asked();
    await go('older');
    conversationRuntime.setDraft(C, 'five and more');
    answer({ messages: [said('one', 1)], hasMore: false } as never);
    await settle();
    expect(box()).toBe('five and more');

    asked();
    await go('older');
    useChatLive.setState({ sending: { [C]: true } });
    answer({ messages: [said('one', 1)], hasMore: false } as never);
    await settle();
    expect(box()).toBe('five and more');
  });

  it('brings a message back with what it carried, and the draft with what it held', async () => {
    await open([said('look', 1, [COVER])]);
    const uploading: TrayItem = { id: 'up', name: 'clip.mp4', type: 'video', status: 'uploading' };
    chatAttachments.add(C, [uploading], LIMITS);
    conversationRuntime.setDraft(C, 'draft');

    await go('older');
    expect(chatAttachments.trayOf(C)).toEqual([{ id: 'a1', name: 'cover.png', type: 'image', status: 'ready', chip: COVER }]);
    // The upload ends while the draft is out of the box.
    const chip = { id: 'up', type: 'video' as const, name: 'clip.mp4', data_snapshot: { url: 'v' } };
    expect(chatAttachments.settle(C, 'up', chip, LIMITS)).toBe('ready');
    await go('newer');
    expect(box()).toBe('draft');
    expect(chatAttachments.trayOf(C)).toEqual([{ ...uploading, status: 'ready', chip }]);
  });

  it('keeps what was changed in a message until the next send', async () => {
    await open([said('one', 1), said('two', 2)]);
    await go('older');
    conversationRuntime.setDraft(C, 'two, changed');
    await go('older');
    await go('newer');
    expect(box()).toBe('two, changed');
    await go('newer');
    await go('older');
    expect(box()).toBe('two, changed');

    conversationRuntime.setDraft(C, composerHistory.sent(C, []));
    await go('older');
    expect(box()).toBe('two');
  });

  it('starts from the newest again after a send', async () => {
    await open([said('one', 1), said('two', 2)]);
    await go('older');
    await go('older');
    conversationRuntime.setDraft(C, composerHistory.sent(C, []));
    prependHistory(C, []);
    chatWaiting.fromSend(C, [{ id: 'w', sentAt: '', words: 'one', chips: [] }]);
    await go('older');
    expect(box()).toBe('one');
    await go('older');
    expect(box()).toBe('two');
  });

  it('brings back what this page sent while a run has taken it and its stream is not read yet, once', async () => {
    await open([said('one', 1), said('two', 2)]);
    composerHistory.went(C, { id: 'q1', words: 'three', chips: [COVER] });
    composerHistory.went(C, { id: 'q2', words: 'four', chips: [] });
    await go('older');
    expect(box()).toBe('four');
    await go('older');
    expect(box()).toBe('three');
    expect(chatAttachments.trayOf(C).map((item) => item.id)).toEqual(['a1']);
    await go('older');
    expect(box()).toBe('two');
    for (let i = 0; i < 3; i += 1) await go('newer');

    // Still waiting, it is listed where the conversation has it.
    chatWaiting.fromSend(C, [{ id: 'q1', sentAt: '', words: 'three', chips: [COVER] }, { id: 'q2', sentAt: '', words: 'four', chips: [] }]);
    for (const words of ['four', 'three', 'two', 'one']) {
      await go('older');
      expect(box()).toBe(words);
    }
  });

  it('brings back a message walked past while it waited, after a run took it', async () => {
    await open([said('one', 1)]);
    composerHistory.went(C, { id: 'q1', words: 'two', chips: [] });
    chatWaiting.fromSend(C, [{ id: 'q1', sentAt: '', words: 'two', chips: [] }]);
    await go('older');
    await go('newer');
    chatWaiting.remove(C, 'q1');
    await go('older');
    expect(box()).toBe('two');
    await go('older');
    expect(box()).toBe('one');
  });

  it('leaves the order to the conversation once it holds a later one', async () => {
    await open([said('one', 1), said('two', 2)]);
    // Never seen here: taken back on another page.
    composerHistory.went(C, { id: 'gone', words: 'gone', chips: [] });
    composerHistory.went(C, { id: 'two-2', words: 'two', chips: [] });
    await go('older');
    expect(box()).toBe('two');
    await go('older');
    expect(box()).toBe('one');
  });
});
