// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Assigning an annotation to an Agent (inner#2413 design 3.2, 3.3, 1.5).
 *
 * `assignToAgent({ projectId, conversationId, chip, readSpaces })` opens the Agent column, switches to the chosen
 * Agent, and sends "Please handle this annotation." with the annotation attached as the user's own message, keeping
 * whatever the user was typing to that Agent (`chatLive.send(..., { keepDraft: true })`). Only once the server holds
 * the message does it post, through the annotation send queue, the user's reply “I’ve assigned this to my Agent
 * “X”, X being the Agent's name at that moment ("Untitled Agent" while it has none), marked
 * `assignment: { messageId, kind: 'assigned' }` with the id the message was sent under and a request id of its own. A
 * send the server refused posts nothing.
 *
 * Locale keys assumed: `annotation.assign.instruction`, `annotation.assign.assignedReply` (ICU `{name}`); the untitled
 * name is the existing `chat.agent.untitled`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { write } = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock('@web/data/yjs/annotation-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/annotation-rpc-client')>()),
  sendAnnotationWrite: write,
  trySendAnnotationWrite: write,
}));
// The Space's connection, held for the write whether or not its tab is still open.
const hold = vi.hoisted(() => ({ order: [] as string[], refused: null as string | null }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  acquireDocProvider: (name: string) => {
    hold.order.push(`acquire ${name}`);
    return { on: () => undefined, off: () => undefined };
  },
  releaseDocProvider: (name: string) => void hold.order.push(`release ${name}`),
  readDocFacts: () => ({ hasEverSynced: hold.refused === null, authFailure: hold.refused, sessionEnded: false }),
}));
vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: async (_projectId: string, body: unknown) => body,
}));

import {
  bodyFromMentionText,
  canvasSpaceDocName,
  documentSpaceDocName,
  setLocale,
  t,
  type ChatAttachedChip,
  type ChatSendAnswer,
  type ChatSyncAnswer,
} from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import { ApiException } from '@web/data/api/types';
import { toast } from '@web/lib/toast';
import { chatSessionFor, evictAllChatSessions } from '@web/stores/chat-sessions';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { watchChatMishaps } from '@web/stores/chat-mishaps';
import { useUIStore } from '@web/stores/ui';
import { stubRunWire } from '@web/test-utils/chat-run-wire';
import { assignToAgent } from '@web/features/annotation-assign/assign-to-agent';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const CANVAS_SPACE = '22222222-2222-4222-8222-222222222201';
const DOC_SPACE = '22222222-2222-4222-8222-222222222202';
const AGENT = 'c1';

const IDLE: ChatSyncAnswer = { pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 };

/**
 * An assignment's chip for an annotation.
 * @param spaceId - Its Space.
 * @param target - Where it is.
 * @returns The chip.
 */
function chipFor(spaceId: string, target: Record<string, unknown>): ChatAttachedChip {
  return {
    id: `annotation-${String(target.nodeId ?? target.threadId)}`,
    type: 'annotation',
    name: 'make it warmer',
    data_snapshot: { spaceId, spaceName: 'Board', target, assigned: true, comments: [{ author: 'Ann', text: 'make it warmer', at: '2026-12-14T08:00:00.000Z' }] },
  } as unknown as ChatAttachedChip;
}

const STICKY = chipFor(CANVAS_SPACE, { surface: 'canvas-sticky', nodeId: 'n1' });
const MEDIA = chipFor(CANVAS_SPACE, { surface: 'canvas-media', nodeId: 'n2', threadId: 't-media' });
const DOC = chipFor(DOC_SPACE, { surface: 'document', threadId: 't-doc' });

/**
 * Give the Agent a name, as the rail and the header read it.
 * @param title - Its name, or null while it has none.
 */
function nameAgent(title: string | null): void {
  useConversationRuntime.setState((s) => ({
    conversations: { ...s.conversations, [AGENT]: { ...(s.conversations[AGENT] ?? {}), projectId: PROJECT, title } },
    listByProject: { ...s.listByProject, [PROJECT]: [{ id: AGENT, title } as never] },
  }));
}

/**
 * The server's answer to a send.
 * @param status - Its status.
 * @returns The answer.
 */
function answer(status: ChatSendAnswer['status']): ChatSendAnswer {
  return { status, pending: [], running: status === 'start' };
}

/**
 * Assign an annotation to the Agent.
 * @param chip - The annotation.
 * @returns When the assignment is over.
 */
function assign(chip: ChatAttachedChip): Promise<unknown> {
  return assignToAgent({ projectId: PROJECT, conversationId: AGENT, chip, readSpaces: async () => ({}) });
}

/** The message bodies sent. */
function sentBodies(): Array<Record<string, unknown>> {
  return vi.mocked(chatApi.sendMessage).mock.calls.map((c) => c[0] as Record<string, unknown>);
}

beforeEach(() => {
  stubRunWire();
  write.mockReset().mockResolvedValue(undefined);
  hold.order.length = 0;
  hold.refused = null;
  vi.spyOn(chatApi, 'streamConfig').mockResolvedValue({
    heartbeatIntervalMs: 1000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100,
    spaceListMaxItems: 200, spaceReadTimeoutMs: 20_000, runningPollIntervalMs: 5000, syncIntervalMs: 3000,
  });
  vi.spyOn(chatApi, 'readConversation').mockResolvedValue({ conversation: { id: AGENT } as never, messages: [], hasMore: false });
  vi.spyOn(chatApi, 'sync').mockResolvedValue(IDLE);
  vi.spyOn(chatApi, 'sendMessage').mockResolvedValue(answer('start'));
  vi.spyOn(conversationRuntime, 'switchTo').mockResolvedValue('landed');
  vi.spyOn(chatLive, 'send');
  chatSessionFor({ projectId: PROJECT, conversationId: AGENT, history: [], onTitled: () => {} });
  nameAgent('Scout');
  conversationRuntime.setDraft(AGENT, 'half a thought');
  useUIStore.getState().setChatPanelCollapsed(true);
});

afterEach(() => {
  resetChatLiveForTests();
  resetRunOnceForTests();
  evictAllChatSessions();
  setLocale('en');
  vi.restoreAllMocks();
});

describe('assignToAgent — the message', () => {
  it('opens the Agent column, switches to the chosen Agent and sends the instruction with the annotation, keeping the box', async () => {
    await assign(STICKY);
    expect(useUIStore.getState().chatPanelCollapsed).toBe(false);
    expect(conversationRuntime.switchTo).toHaveBeenCalledWith(PROJECT, AGENT);
    expect(chatLive.send).toHaveBeenCalledTimes(1);
    expect(chatLive.send).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT, conversationId: AGENT, words: 'Please handle this annotation.', chips: [STICKY] }),
      { keepDraft: true },
    );
    expect(sentBodies()[0]).toMatchObject({ message: 'Please handle this annotation.', conversation_id: AGENT, attached_chips: [STICKY] });
    expect(conversationRuntime.draftOf(AGENT)).toBe('half a thought');
  });

  it('switches to the Agent before it sends', async () => {
    const order: string[] = [];
    vi.mocked(conversationRuntime.switchTo).mockImplementation(async () => { order.push('switch'); return 'landed'; });
    vi.mocked(chatApi.sendMessage).mockImplementation(async () => { order.push('send'); return answer('start'); });
    await assign(STICKY);
    expect(order).toEqual(['switch', 'send']);
  });

  it('sends the instruction in the user\'s language', async () => {
    setLocale('zh-CN');
    await assign(STICKY);
    expect(sentBodies()[0].message).toBe('请按这条批注处理。');
    expect(sentBodies()[0].message).toBe(t('annotation.assign.instruction'));
  });
});

describe('assignToAgent — an Agent that cannot be opened', () => {
  it('stops there when the Agent is gone, its failure said once', async () => {
    vi.mocked(conversationRuntime.switchTo).mockRestore();
    const gone = new ApiException({ status: 404, message: 'Conversation not found', fromServer: true });
    vi.mocked(chatApi.readConversation).mockRejectedValue(gone);
    vi.mocked(chatApi.sendMessage).mockRejectedValue(gone);
    useConversationRuntime.setState({ currentByProject: { [PROJECT]: 'another' } });
    const told: unknown[] = [];
    const stop = watchChatMishaps((m) => told.push(m));
    const said = vi.spyOn(toast, 'error');
    await assign(STICKY);
    stop();
    expect(told).toEqual([expect.objectContaining({ kind: 'gone', deliberate: true })]);
    expect(chatApi.sendMessage).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('still sends when the user moved on to another Agent before this one opened', async () => {
    vi.mocked(conversationRuntime.switchTo).mockRestore();
    useConversationRuntime.setState({ currentByProject: { [PROJECT]: 'another' } });
    let land!: () => void;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () => new Promise((resolve) => { land = () => resolve({ conversation: { id: AGENT } as never, messages: [], hasMore: false }); }),
    );
    const done = assign(STICKY);
    await vi.waitFor(() => expect(chatApi.readConversation).toHaveBeenCalledTimes(1));
    await conversationRuntime.switchTo(PROJECT, 'another');
    land();
    await done;
    expect(chatApi.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe('assignToAgent — the "assigned" reply', () => {
  it('posts nothing until the server holds the message, then the reply on the sticky, marked with the message id', async () => {
    let release!: (a: ChatSendAnswer) => void;
    vi.mocked(chatApi.sendMessage).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const done = assign(STICKY);
    await vi.waitFor(() => expect(chatApi.sendMessage).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(write).not.toHaveBeenCalled();
    release(answer('start'));
    await done;
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const messageId = sentBodies()[0].id as string;
    const [docName, request, requestId] = write.mock.calls[0];
    expect(docName).toBe(canvasSpaceDocName(PROJECT, CANVAS_SPACE));
    expect(request).toEqual({
      type: 'annotation:sticky:reply',
      payload: { nodeId: 'n1', body: 'I’ve assigned this to my Agent “Scout”', assignment: { messageId, kind: 'assigned' } },
    });
    expect(typeof requestId).toBe('string');
    expect(String(requestId)).not.toContain(messageId);
  });

  it('posts the reply on a queued message too', async () => {
    vi.mocked(chatApi.sendMessage).mockResolvedValueOnce(answer('queued'));
    await assign(STICKY);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  });

  it('posts a Document comment thread\'s reply as a comment on the thread', async () => {
    await assign(DOC);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const messageId = sentBodies()[0].id as string;
    const [docName, request] = write.mock.calls[0];
    expect(docName).toBe(documentSpaceDocName(PROJECT, DOC_SPACE));
    expect(request).toEqual({
      type: 'annotation:comment:add',
      payload: {
        target: { surface: 'document' },
        threadId: 't-doc',
        body: bodyFromMentionText('I’ve assigned this to my Agent “Scout”'),
        assignment: { messageId, kind: 'assigned' },
      },
    });
  });

  it('posts a media annotation\'s reply as a comment on its thread on the node', async () => {
    await assign(MEDIA);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const [docName, request] = write.mock.calls[0];
    expect(docName).toBe(canvasSpaceDocName(PROJECT, CANVAS_SPACE));
    expect(request).toMatchObject({
      type: 'annotation:comment:add',
      payload: { target: { surface: 'canvas-media', nodeId: 'n2' }, threadId: 't-media', assignment: { kind: 'assigned' } },
    });
  });

  it('posts nothing when the server refused the message', async () => {
    vi.mocked(chatApi.sendMessage).mockRejectedValueOnce(new ApiException({ status: 409, message: 'refused', fromServer: true, reason: 'queue_full' }));
    await assign(STICKY);
    await new Promise((r) => setTimeout(r, 0));
    expect(write).not.toHaveBeenCalled();
  });

  it('connects the annotation\'s Space for the write and lets it go after, so a tab closed meanwhile loses nothing', async () => {
    const name = canvasSpaceDocName(PROJECT, CANVAS_SPACE);
    write.mockImplementation(async () => void hold.order.push('write'));
    await assign(STICKY);
    expect(hold.order).toEqual([`acquire ${name}`, 'write', `release ${name}`]);
  });

  it('says the reply could not be saved when the Space can no longer be opened', async () => {
    const said = vi.spyOn(toast, 'error');
    hold.refused = 'forbidden';
    await assign(STICKY);
    expect(write).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledExactlyOnceWith(t('spaces.document.comment.writeFailed'));
    expect(hold.order.at(-1)).toMatch(/^release /);
  });

  it('gives each assignment a request id of its own', async () => {
    await assign(STICKY);
    await assign(STICKY);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    const ids = write.mock.calls.map((c) => c[2]);
    const marks = write.mock.calls.map((c) => (c[1] as { payload: { assignment: { messageId: string } } }).payload.assignment.messageId);
    expect(ids[0]).not.toBe(ids[1]);
    expect(marks[0]).not.toBe(marks[1]);
  });
});

describe('assignToAgent — the words of the reply (design 1.5)', () => {
  it('names the Agent as it is called now', async () => {
    nameAgent('Colour Critic');
    await assign(STICKY);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect((write.mock.calls[0][1] as { payload: { body: string } }).payload.body).toBe('I’ve assigned this to my Agent “Colour Critic”');
  });

  it('names an Agent that was never opened on this page as the list names it', async () => {
    useConversationRuntime.setState((st) => ({ conversations: Object.fromEntries(Object.entries(st.conversations).filter(([id]) => id !== AGENT)) }));
    await assign(STICKY);
    expect((write.mock.calls[0][1] as { payload: { body: string } }).payload.body).toBe('I’ve assigned this to my Agent “Scout”');
  });

  it('names the Agent as it was called at the press when the user left the project before it was opened', async () => {
    vi.mocked(conversationRuntime.switchTo).mockRestore();
    useConversationRuntime.setState((st) => ({
      currentByProject: { [PROJECT]: 'another' },
      conversations: Object.fromEntries(Object.entries(st.conversations).filter(([id]) => id !== AGENT)),
    }));
    let land!: () => void;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () => new Promise((resolve) => { land = () => resolve({ conversation: { id: AGENT } as never, messages: [], hasMore: false }); }),
    );
    const done = assign(STICKY);
    await vi.waitFor(() => expect(chatApi.readConversation).toHaveBeenCalledTimes(1));
    conversationRuntime.leaveProject(PROJECT);
    land();
    await done;
    expect((write.mock.calls[0][1] as { payload: { body: string } }).payload.body).toBe('I’ve assigned this to my Agent “Scout”');
  });

  it('calls an Agent with no name "Untitled Agent"', async () => {
    nameAgent(null);
    await assign(STICKY);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect((write.mock.calls[0][1] as { payload: { body: string } }).payload.body).toBe('I’ve assigned this to my Agent “Untitled Agent”');
  });

  it('writes in the assigner\'s language, the untitled name included', async () => {
    setLocale('zh-CN');
    await assign(STICKY);
    nameAgent(null);
    await assign(STICKY);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    const bodies = write.mock.calls.map((c) => (c[1] as { payload: { body: string } }).payload.body);
    expect(bodies).toEqual(['我已指派给我的智能体「Scout」处理', '我已指派给我的智能体「未命名智能体」处理']);
    expect(bodies[0]).toBe(t('annotation.assign.assignedReply', { name: 'Scout' }));
  });
});
