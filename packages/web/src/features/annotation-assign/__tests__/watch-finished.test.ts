// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * When the page looks for finished assignments (inner#2413 design 3.4): after a sync of the conversation on screen,
 * and only when that conversation carries an assignment not handled yet and something about it changed since it was
 * last read, so an ordinary conversation is never read again for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatAttachedChip } from '@breatic/shared';

import { chatApi, type StoredUiMessage } from '@web/data/api/chat';
import type { ChatSynced } from '@web/stores/chat-live';

const h = vi.hoisted(() => ({ tell: undefined as undefined | ((s: ChatSynced) => void), shown: [] as unknown[], handled: new Set<string>(), write: vi.fn() }));
vi.mock('@web/stores/chat-live', () => ({ watchChatSyncs: (cb: (s: ChatSynced) => void) => { h.tell = cb; return () => { h.tell = undefined; }; } }));
vi.mock('@web/stores/chat-sessions', () => ({ sessionMessages: () => h.shown }));
vi.mock('@web/features/annotation-assign/finished-reply', () => ({ finishedHandled: (a: { messageId: string }) => h.handled.has(a.messageId), writeFinishedReply: h.write }));

import { watchFinishedAssignments } from '@web/features/annotation-assign/watch-finished';

const CHIP = { id: 'a', type: 'annotation', name: 'n', data_snapshot: { assigned: true } } as unknown as ChatAttachedChip;

/** A stored message of turn 1. */
function message(id: string, role: 'user' | 'assistant', chips: ChatAttachedChip[] = []): StoredUiMessage {
  return { id, role, parts: [...chips.map((data) => ({ type: 'data-attachment', data })), { type: 'text', text: 'x' }], metadata: { turnIndex: 1, ts: '' } } as unknown as StoredUiMessage;
}

/** Tell the watcher a sync answered, and let what it starts settle. */
async function sync(running = false): Promise<void> {
  h.tell?.({ projectId: 'p1', conversationId: 'c1', running, awaiting: false });
  await new Promise((r) => setTimeout(r, 0));
}

const DONE = [message('m1', 'user', [CHIP]), message('r1', 'assistant')];
let stop: () => void;

beforeEach(() => {
  h.shown = DONE;
  h.handled.clear();
  h.write.mockReset();
  vi.spyOn(chatApi, 'readConversation').mockResolvedValue({ conversation: { title: 'Scout' }, messages: DONE, hasMore: false } as never);
  stop = watchFinishedAssignments();
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

describe('watchFinishedAssignments', () => {
  it('writes the finished reply of an assignment whose turn the history shows ended', async () => {
    await sync();
    expect(h.write).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1', conversationId: 'c1', knownAs: 'Scout', messageId: 'm1', chip: CHIP });
  });

  it('never reads a conversation that carries no assignment, or only handled ones', async () => {
    h.shown = [message('m1', 'user'), message('r1', 'assistant')];
    await sync();
    h.shown = DONE;
    h.handled.add('m1');
    await sync();
    expect(chatApi.readConversation).not.toHaveBeenCalled();
  });

  it('reads once while nothing changes, and again once the run is over', async () => {
    h.shown = [message('m1', 'user', [CHIP])];
    await sync(true);
    await sync(true);
    expect(chatApi.readConversation).toHaveBeenCalledTimes(1);
    expect(h.write).not.toHaveBeenCalled();
    await sync(false);
    expect(chatApi.readConversation).toHaveBeenCalledTimes(2);
    expect(h.write).toHaveBeenCalledTimes(1);
  });

  it('reads again at the next sync when a read did not land', async () => {
    vi.mocked(chatApi.readConversation).mockRejectedValueOnce(new Error('offline'));
    await sync();
    expect(h.write).not.toHaveBeenCalled();
    await sync();
    expect(h.write).toHaveBeenCalledTimes(1);
  });

  it('hears nothing once stopped', async () => {
    stop();
    await sync();
    expect(chatApi.readConversation).not.toHaveBeenCalled();
  });
});
