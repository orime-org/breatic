// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A send that leaves the box alone (inner#2413 design 3.2): assigning an annotation sends the instruction and the
 * annotation as a message of the user's own to the chosen Agent, while the words the user was typing to that Agent
 * stay in its box and the items waiting above the box stay there. `chatLive.send(sending, { keepDraft: true })` does
 * everything a send does (the id made at the press, the waiting area, the attach) except emptying the box and the tray;
 * a send without the option still empties both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: async (_projectId: string, body: unknown) => body,
}));

import type { ChatAttachedChip, ChatSendAnswer, ChatSyncAnswer } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import { ApiException } from '@web/data/api/types';
import { chatSessionFor, evictAllChatSessions } from '@web/stores/chat-sessions';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { useChatWaiting } from '@web/stores/chat-waiting';
import { conversationRuntime } from '@web/stores/conversation-runtime';
import { chatAttachments } from '@web/stores/chat-attachments';
import { watchChatMishaps, type ChatMishap } from '@web/stores/chat-mishaps';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { toast } from '@web/lib/toast';
import { stubRunWire } from '@web/test-utils/chat-run-wire';

const IDLE: ChatSyncAnswer = { pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 };

/** The annotation an assignment carries. */
const CHIP = {
  id: 'annotation-abc',
  type: 'annotation',
  name: 'make it warmer',
  data_snapshot: { spaceId: 's1', spaceName: 'Board', target: { surface: 'canvas-sticky', nodeId: 'n1' }, assigned: true, comments: [] },
} as unknown as ChatAttachedChip;

let told: ChatMishap[];
let unwatch: () => void;

/**
 * Send an assignment, with or without the option.
 * @param options - The send's options, if any.
 * @returns How the send ended.
 */
function send(options?: { keepDraft: boolean }): ReturnType<typeof chatLive.send> {
  const sending = { projectId: 'p1', conversationId: 'c1', words: 'Please handle this annotation.', chips: [CHIP], spaces: {} };
  return options === undefined ? chatLive.send(sending) : (chatLive.send as (s: typeof sending, o: unknown) => ReturnType<typeof chatLive.send>)(sending, options);
}

/**
 * What the server answers for a send.
 * @param status - Its status.
 * @param pending - The queue.
 * @returns The answer.
 */
function answer(status: ChatSendAnswer['status'], pending: ChatSendAnswer['pending'] = []): ChatSendAnswer {
  return { status, pending, running: true };
}

beforeEach(() => {
  stubRunWire();
  vi.spyOn(chatApi, 'streamConfig').mockResolvedValue({
    heartbeatIntervalMs: 1000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100,
    spaceListMaxItems: 200, spaceReadTimeoutMs: 20_000, runningPollIntervalMs: 5000, syncIntervalMs: 3000,
  });
  vi.spyOn(chatApi, 'readConversation').mockResolvedValue({ conversation: { id: 'c1' } as never, messages: [], hasMore: false });
  vi.spyOn(chatApi, 'sync').mockResolvedValue(IDLE);
  vi.spyOn(chatApi, 'sendMessage').mockResolvedValue(answer('queued'));
  vi.spyOn(chatAttachments, 'removeSent');
  told = [];
  unwatch = watchChatMishaps((m) => told.push(m));
  chatSessionFor({ projectId: 'p1', conversationId: 'c1', history: [], onTitled: () => {} });
  // What the user was typing to this Agent before assigning it the annotation.
  conversationRuntime.setDraft('c1', 'half a thought');
});

afterEach(() => {
  unwatch();
  resetChatLiveForTests();
  resetRunOnceForTests();
  evictAllChatSessions();
  vi.restoreAllMocks();
});

describe('a send that keeps the box (keepDraft)', () => {
  it('leaves the words being typed and the tray as they were once the server holds the message', async () => {
    const outcome = await send({ keepDraft: true });
    expect(outcome).toBe('sent');
    expect(conversationRuntime.draftOf('c1')).toBe('half a thought');
    expect(chatAttachments.removeSent).not.toHaveBeenCalled();
  });

  it('still sends the message under an id made at the press, with its words and the annotation', async () => {
    await send({ keepDraft: true });
    const body = vi.mocked(chatApi.sendMessage).mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ message: 'Please handle this annotation.', conversation_id: 'c1', attached_chips: [CHIP] });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('still puts a queued message in the waiting area, where it can be taken back', async () => {
    const item = { id: 'from-server', sentAt: '2026-12-14T08:00:00.000Z', words: 'Please handle this annotation.', chips: [CHIP] };
    vi.mocked(chatApi.sendMessage).mockResolvedValueOnce(answer('queued', [item]));
    await send({ keepDraft: true });
    expect(useChatWaiting.getState().byConversation.c1?.pending).toEqual([item]);
  });

  it('still says why the server refused it, whatever is on screen, and leaves the box as it was', async () => {
    const said = vi.spyOn(toast, 'error');
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(new ApiException({ status: 409, message: 'refused 409', fromServer: true, reason: 'queue_full' }));
    const outcome = await send({ keepDraft: true });
    expect(outcome).toBe('refused');
    expect(conversationRuntime.draftOf('c1')).toBe('half a thought');
    // Said here, not told to the panel: the column may be put away or on another Agent by then.
    expect(said).toHaveBeenCalledExactlyOnceWith('refused 409');
    expect(told).toEqual([]);
  });
});

describe('a send without the option, as from the box', () => {
  it('tells the panel of its conversation why the server refused it', async () => {
    const said = vi.spyOn(toast, 'error');
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(new ApiException({ status: 409, message: 'refused 409', fromServer: true, reason: 'queue_full' }));
    await send();
    expect(told).toContainEqual(expect.objectContaining({ kind: 'server', message: 'refused 409' }));
    expect(said).not.toHaveBeenCalled();
  });

  it('still empties the box and lets the sent items go', async () => {
    await send();
    expect(conversationRuntime.draftOf('c1')).toBe('');
    expect(chatAttachments.removeSent).toHaveBeenCalledWith('c1', [CHIP]);
  });

  it('empties the box when the option says not to keep it', async () => {
    await send({ keepDraft: false });
    expect(conversationRuntime.draftOf('c1')).toBe('');
  });
});
