// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The conversation runtime as the Agent icon rail uses it (inner#2250).
 *
 * One conversation is one Agent: it has a name, an avatar and a role, and the
 * user arranges the rail by dragging. The list is held in the order the user
 * gave it (`sort_order`), never re-sorted by use; a drag shows at once and is
 * put back when the server refuses it; a new Agent can carry its name, avatar
 * and role, and a picture chosen while creating it is uploaded right after the
 * conversation exists; deleting the Agent on screen lands on the next one in
 * the rail, else the previous one.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type * as ChatApiModule from '@web/data/api/chat';
import type * as MediaUploadModule from '@web/data/upload/media-upload';

const toastSpy = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast: toastSpy }));

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: {
      streamPath: actual.chatApi.streamPath,
      streamConfig: vi.fn(async () => ({ heartbeatIntervalMs: 5000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, currentSpaceMaxChars: 100_000, spaceListMaxItems: 200, spaceReadTimeoutMs: 10_000, runningPollIntervalMs: 5000, syncIntervalMs: 3000 })),
      openChat: vi.fn(),
      messagesBefore: vi.fn(),
      readConversation: vi.fn(),
      listConversations: vi.fn(),
      createConversation: vi.fn(),
      renameConversation: vi.fn(),
      updateConversation: vi.fn(),
      moveConversation: vi.fn(),
      deleteConversation: vi.fn(),
    },
  };
});

vi.mock('@web/data/upload/media-upload', async (importOriginal) => {
  const actual = await importOriginal<typeof MediaUploadModule>();
  return { ...actual, uploadMedia: vi.fn() };
});

import { chatApi } from '@web/data/api/chat';
import { UploadFailedError, uploadMedia } from '@web/data/upload/media-upload';
import { ApiException } from '@web/data/api/types';
import { t } from '@breatic/shared';
import { conversationRuntime, useConversationRuntime, _resetForTests } from '@web/stores/conversation-runtime';
import { chatSessionFor, evictAllChatSessions, letGoOfRun, readRun } from '@web/stores/chat-sessions';
import { stubRunWire } from '@web/test-utils/chat-run-wire';

const PROJECT = 'p-1';
const ISO = '2026-11-29T08:00:00.000Z';
const MODEL = { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' };

/** A list row as `GET /chat/conversations` answers it after inner#2250 (design 7). */
type Row = Record<string, unknown> & { id: string };

/**
 * One row of the list, as the server sends it.
 * @param id - The conversation.
 * @param sortOrder - Its place in the rail, smaller first.
 * @param over - Fields that differ.
 * @returns The row.
 */
function row(id: string, sortOrder: number, over: Record<string, unknown> = {}): Row {
  return {
    id,
    userId: 'u-1',
    title: `Agent ${id}`,
    projectId: PROJECT,
    lastConsolidatedTurn: 0,
    agentModel: null,
    createdAt: ISO,
    updatedAt: ISO,
    deletedAt: null,
    avatar: { kind: 'default' },
    role: { template: 'general', prompt: '' },
    uploadingAvatar: false,
    avatarColor: 'violet',
    sortOrder,
    ...over,
  };
}

/**
 * Answer `/chat/open` with these rows, in the order given, landing on one.
 * @param rows - The first page, in sort order.
 * @param currentId - The conversation it lands on.
 * @param hasMore - More rows follow the first page.
 */
function opensWith(rows: Row[], currentId: string, hasMore = false): void {
  vi.mocked(chatApi.openChat).mockResolvedValue({
    conversations: rows,
    hasMoreConversations: hasMore,
    current: { conversation: { ...rows.find((r) => r.id === currentId)!, agentModel: MODEL }, messages: [], hasMore: false },
  } as never);
}

/** Every conversation read back answers empty. */
function readsBackEmpty(): void {
  vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => ({
    conversation: { ...row(id, 0), agentModel: MODEL },
    messages: [],
    hasMore: false,
  }) as never);
}

/** The rail, top to bottom. */
function railIds(): string[] {
  return (useConversationRuntime.getState().listByProject[PROJECT] ?? []).map((c) => c.id);
}

/** The Agent on screen. */
function currentId(): string | undefined {
  return useConversationRuntime.getState().currentByProject[PROJECT];
}

/**
 * The row the rail draws for one Agent.
 * @param id - The conversation.
 * @returns Its row.
 */
function railRow(id: string): Row | undefined {
  return (useConversationRuntime.getState().listByProject[PROJECT] as unknown as Row[] | undefined)?.find((c) => c.id === id);
}

/** A promise the case settles itself. */
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

/**
 * Make a promise the case settles itself.
 * @returns It, with its two settlers.
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetForTests();
  evictAllChatSessions();
  readsBackEmpty();
});

describe('the order of the rail', () => {
  it('keeps the order the server listed, which is the sort order', async () => {
    opensWith([row('c-3', -2), row('c-1', 0), row('c-2', 1)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    expect(railIds()).toEqual(['c-3', 'c-1', 'c-2']);
  });

  it('keeps an Agent where the user put it when the user speaks in it', async () => {
    // The rail is arranged by hand (design 10.2); speaking in the second
    // Agent must not lift it to the top the way the old most-recent list did.
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-2');
    await conversationRuntime.ensureLoaded(PROJECT);

    const wire = stubRunWire();
    chatSessionFor({
      projectId: PROJECT,
      conversationId: 'c-2',
      history: [],
      onTitled: (named) => conversationRuntime.applyTitle(PROJECT, 'c-2', named),
    });
    const reading = readRun('c-2', () => undefined);
    await vi.waitFor(() => {
      expect(wire.last()).not.toBeNull();
    });
    wire.last()?.push({ type: 'data-conversation-titled', data: { title: 'Named by its first message' } });
    await vi.waitFor(() => {
      expect(useConversationRuntime.getState().conversations['c-2']?.title).toBe('Named by its first message');
    });
    letGoOfRun('c-2');
    await reading;
    vi.unstubAllGlobals();

    expect(railIds()).toEqual(['c-1', 'c-2', 'c-3']);
    expect(railRow('c-2')?.title).toBe('Named by its first message');
  });
});

describe('moving an Agent', () => {
  it('shows the new order at once and sends the move as the Agent and the one it now sits before', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    const answer = deferred<void>();
    vi.mocked(chatApi.moveConversation).mockReturnValue(answer.promise);

    const moving = conversationRuntime.move(PROJECT, { id: 'c-3', beforeId: 'c-1' });

    // Before the server has answered.
    expect(railIds()).toEqual(['c-3', 'c-1', 'c-2']);
    expect(chatApi.moveConversation).toHaveBeenCalledTimes(1);
    expect(chatApi.moveConversation).toHaveBeenCalledWith('c-3', PROJECT, 'c-1');

    answer.resolve();
    await moving;
    expect(railIds()).toEqual(['c-3', 'c-1', 'c-2']);
    expect(toastSpy.error).not.toHaveBeenCalled();
  });

  it('puts an Agent dropped below every other one at the end, sending a null neighbour', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.moveConversation).mockResolvedValue(undefined);

    await conversationRuntime.move(PROJECT, { id: 'c-1', beforeId: null });

    expect(railIds()).toEqual(['c-2', 'c-3', 'c-1']);
    expect(chatApi.moveConversation).toHaveBeenCalledWith('c-1', PROJECT, null);
  });

  it('keeps the rows of later pages after a move and numbers the held rows as the server does', async () => {
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-1', true);
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.listConversations).mockResolvedValueOnce({ conversations: [row('c-3', 2)], hasMore: true } as never);
    await conversationRuntime.loadMoreConversations(PROJECT);
    vi.mocked(chatApi.moveConversation).mockResolvedValue(undefined);

    await conversationRuntime.move(PROJECT, { id: 'c-3', beforeId: 'c-1' });

    expect(railIds()).toEqual(['c-3', 'c-1', 'c-2']);
    // The server renumbers the order 0..n-1 on a move, and the held rows are its top.
    expect(['c-3', 'c-1', 'c-2'].map((id) => railRow(id)?.sortOrder)).toEqual([0, 1, 2]);
    // Only the page the user scrolled to was read; the rail is not cut back to the first page.
    expect(chatApi.listConversations).toHaveBeenCalledTimes(1);
  });

  it('places an Agent dropped below the last held row above the first Agent not yet loaded', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-1', true);
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.listConversations).mockResolvedValueOnce({ conversations: [row('c-4', 3)], hasMore: false } as never);
    vi.mocked(chatApi.moveConversation).mockResolvedValue(undefined);

    await conversationRuntime.move(PROJECT, { id: 'c-1', beforeId: null });

    expect(vi.mocked(chatApi.listConversations).mock.calls[0]![1]).toEqual({ sortOrder: 2, id: 'c-3' });
    expect(chatApi.moveConversation).toHaveBeenCalledWith('c-1', PROJECT, 'c-4');
    expect(railIds()).toEqual(['c-2', 'c-3', 'c-1']);
  });

  it('puts an Agent dropped below the last held row back when the next Agent cannot be read', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-1', true);
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.listConversations).mockRejectedValueOnce(new Error('offline'));

    await conversationRuntime.move(PROJECT, { id: 'c-1', beforeId: null }).catch(() => undefined);

    expect(chatApi.moveConversation).not.toHaveBeenCalled();
    expect(railIds()).toEqual(['c-1', 'c-2', 'c-3']);
    expect(toastSpy.error).toHaveBeenCalledTimes(1);
  });

  it('puts the order back and says so in a toast when the server refuses the move', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    const answer = deferred<void>();
    vi.mocked(chatApi.moveConversation).mockReturnValue(answer.promise);

    const moving = conversationRuntime.move(PROJECT, { id: 'c-2', beforeId: 'c-1' });
    expect(railIds()).toEqual(['c-2', 'c-1', 'c-3']);

    answer.reject(new Error('offline'));
    await moving.catch(() => undefined);

    expect(railIds()).toEqual(['c-1', 'c-2', 'c-3']);
    expect(toastSpy.error).toHaveBeenCalledTimes(1);
    // The Agent on screen is not touched by a reorder, either way.
    expect(currentId()).toBe('c-1');
  });
});

describe('changing an Agent', () => {
  it('writes the name, avatar and role the server saved into the rail and the conversation', async () => {
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.updateConversation).mockResolvedValue(
      row('c-1', 0, {
        title: 'Lan the director',
        avatar: { kind: 'emoji', emoji: '🎬' },
        role: { template: 'director', prompt: 'Lead with the craft.' },
      }) as never,
    );

    await conversationRuntime.updateProfile(PROJECT, 'c-1', {
      title: 'Lan the director',
      avatarEmoji: '🎬',
      role: { template: 'director', prompt: 'Lead with the craft.' },
    });

    expect(chatApi.updateConversation).toHaveBeenCalledWith('c-1', PROJECT, {
      title: 'Lan the director',
      avatarEmoji: '🎬',
      role: { template: 'director', prompt: 'Lead with the craft.' },
    });
    expect(railRow('c-1')).toMatchObject({
      title: 'Lan the director',
      avatar: { kind: 'emoji', emoji: '🎬' },
      role: { template: 'director', prompt: 'Lead with the craft.' },
    });
    expect(useConversationRuntime.getState().conversations['c-1']?.title).toBe('Lan the director');
    // Changing an Agent leaves it where it is in the rail.
    expect(railIds()).toEqual(['c-1', 'c-2']);
  });

  it('sends a null emoji to put the default avatar back', async () => {
    opensWith([row('c-1', 0, { avatar: { kind: 'emoji', emoji: '🎬' } })], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.updateConversation).mockResolvedValue(row('c-1', 0) as never);

    await conversationRuntime.updateProfile(PROJECT, 'c-1', { avatarEmoji: null });

    expect(chatApi.updateConversation).toHaveBeenCalledWith('c-1', PROJECT, { avatarEmoji: null });
    expect(railRow('c-1')?.avatar).toEqual({ kind: 'default' });
  });

  it('keeps the previous avatar and says so in a toast when the change is refused', async () => {
    opensWith([row('c-1', 0, { avatar: { kind: 'emoji', emoji: '🎬' } })], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.updateConversation).mockRejectedValue(new Error('offline'));

    await conversationRuntime.updateProfile(PROJECT, 'c-1', { avatarEmoji: '🦊' }).catch(() => undefined);

    expect(railRow('c-1')?.avatar).toEqual({ kind: 'emoji', emoji: '🎬' });
    expect(toastSpy.error).toHaveBeenCalledTimes(1);
  });
});

describe('creating an Agent', () => {
  it('sends the name, emoji and role chosen in the dialog, and lands on the new Agent at the top', async () => {
    opensWith([row('c-1', 0)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.createConversation).mockResolvedValue({
      ...row('c-new', -1, { title: 'Writer', avatar: { kind: 'emoji', emoji: '📝' }, role: { template: 'screenwriter', prompt: 'Lead with the craft.' } }),
      agentModel: MODEL,
    } as never);

    await conversationRuntime.startNew(PROJECT, {
      title: 'Writer',
      avatarEmoji: '📝',
      role: { template: 'screenwriter', prompt: 'Lead with the craft.' },
    });

    expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    const [projectArg, keyArg, profileArg] = vi.mocked(chatApi.createConversation).mock.calls[0]! as unknown[];
    expect(projectArg).toBe(PROJECT);
    expect(keyArg).toEqual(expect.any(String));
    expect(profileArg).toEqual({ title: 'Writer', avatarEmoji: '📝', role: { template: 'screenwriter', prompt: 'Lead with the craft.' } });
    expect(railIds()).toEqual(['c-new', 'c-1']);
    expect(currentId()).toBe('c-new');
    expect(railRow('c-new')).toMatchObject({ avatar: { kind: 'emoji', emoji: '📝' }, role: { template: 'screenwriter', prompt: 'Lead with the craft.' } });
  });

  it('uploads a picture chosen in the dialog right after the conversation exists, as that conversation\'s avatar', async () => {
    opensWith([row('c-1', 0)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.createConversation).mockResolvedValue({ ...row('c-new', -1), agentModel: MODEL } as never);
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    const picture = new Blob(['png-bytes'], { type: 'image/png' });

    await conversationRuntime.startNew(PROJECT, { role: { template: 'general', prompt: '' }, avatarImage: picture });
    await vi.waitFor(() => {
      expect(uploadMedia).toHaveBeenCalledTimes(1);
    });

    const [file, context] = vi.mocked(uploadMedia).mock.calls[0]! as unknown as [File, Record<string, unknown>];
    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe('image/png');
    expect(context).toMatchObject({ projectId: PROJECT, conversationId: 'c-new', purpose: 'conversation_avatar' });
    // After the conversation was made, never before: the ticket names it.
    expect(vi.mocked(chatApi.createConversation).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(uploadMedia).mock.invocationCallOrder[0]!,
    );
    // The picture itself is not part of the create request.
    const profileArg = vi.mocked(chatApi.createConversation).mock.calls[0]![2] as Record<string, unknown>;
    expect(profileArg).not.toHaveProperty('avatarImage');
  });

  it('shows the upload spinner on the new Agent while the picture chosen in the dialog uploads', async () => {
    opensWith([row('c-1', 0)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.createConversation).mockResolvedValue({ ...row('c-new', -1), agentModel: MODEL } as never);
    const upload = deferred<never>();
    vi.mocked(uploadMedia).mockReturnValue(upload.promise);

    await conversationRuntime.startNew(PROJECT, { avatarImage: new Blob(['png'], { type: 'image/png' }) });

    expect(railRow('c-new')?.uploadingAvatar).toBe(true);
    expect(useConversationRuntime.getState().conversations['c-new']?.profile.uploadingAvatar).toBe(true);
  });

  it('uploads nothing when no picture was chosen', async () => {
    opensWith([row('c-1', 0)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.createConversation).mockResolvedValue({ ...row('c-new', -1), agentModel: MODEL } as never);

    await conversationRuntime.startNew(PROJECT, { role: { template: 'general', prompt: '' } });

    expect(uploadMedia).not.toHaveBeenCalled();
  });
});

describe('uploading an avatar', () => {
  it('uploads the cropped picture for that conversation', async () => {
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { ...row('c-2', 1, { avatar: { kind: 'image', url: 'https://cdn.example/a.png' } }), agentModel: MODEL },
      messages: [],
      hasMore: false,
    } as never);

    await conversationRuntime.uploadAvatar(PROJECT, 'c-2', new Blob(['jpg'], { type: 'image/jpeg' }));

    expect(uploadMedia).toHaveBeenCalledTimes(1);
    expect(vi.mocked(uploadMedia).mock.calls[0]![1]).toMatchObject({
      projectId: PROJECT,
      conversationId: 'c-2',
      purpose: 'conversation_avatar',
    });
    // The server pointed the conversation at the picture when it registered;
    // the rail reads that Agent back and shows the picture.
    await vi.waitFor(() => {
      expect(railRow('c-2')?.avatar).toEqual({ kind: 'image', url: 'https://cdn.example/a.png' });
    });
    expect(toastSpy.error).not.toHaveBeenCalled();
  });

  it('updates only the uploaded Agent, keeping the rows of later pages', async () => {
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-1', true);
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.listConversations).mockResolvedValueOnce({ conversations: [row('c-3', 2)], hasMore: false } as never);
    await conversationRuntime.loadMoreConversations(PROJECT);
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { ...row('c-3', 2, { avatar: { kind: 'image', url: 'https://cdn.example/c3.png' } }), agentModel: MODEL },
      messages: [],
      hasMore: false,
    } as never);

    await conversationRuntime.uploadAvatar(PROJECT, 'c-3', new Blob(['png'], { type: 'image/png' }));

    expect(railIds()).toEqual(['c-1', 'c-2', 'c-3']);
    expect(railRow('c-3')).toMatchObject({ avatar: { kind: 'image', url: 'https://cdn.example/c3.png' }, uploadingAvatar: false });
    expect(chatApi.listConversations).toHaveBeenCalledTimes(1);
  });

  it('only stops the spinner when the Agent was deleted while its picture uploaded', async () => {
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.readConversation).mockRejectedValue(new ApiException({ status: 404, message: 'Not found.', fromServer: true }));

    await conversationRuntime.uploadAvatar(PROJECT, 'c-2', new Blob(['png'], { type: 'image/png' }));

    expect(toastSpy.error).not.toHaveBeenCalled();
    expect(railRow('c-2')?.uploadingAvatar).toBe(false);
  });

  it('says the Agent could not be read, not that the upload failed, when only reading it back fails', async () => {
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.readConversation).mockRejectedValue(new ApiException({ status: 0, message: 'offline', fromServer: false, network: true }));

    await conversationRuntime.uploadAvatar(PROJECT, 'c-2', new Blob(['png'], { type: 'image/png' }));

    expect(toastSpy.error).toHaveBeenCalledTimes(1);
    expect(toastSpy.error).not.toHaveBeenCalledWith(t('chat.agent.avatar.uploadFailed'));
    expect(railRow('c-2')?.uploadingAvatar).toBe(false);
  });

  it('keeps the previous avatar and says so in a toast when the upload fails', async () => {
    opensWith([row('c-1', 0, { avatar: { kind: 'emoji', emoji: '🎬' } })], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(uploadMedia).mockRejectedValue(new UploadFailedError('upload'));

    await conversationRuntime.uploadAvatar(PROJECT, 'c-1', new Blob(['png'], { type: 'image/png' })).catch(() => undefined);

    expect(railRow('c-1')?.avatar).toEqual({ kind: 'emoji', emoji: '🎬' });
    expect(toastSpy.error).toHaveBeenCalledTimes(1);
  });
});

describe('deleting the Agent on screen', () => {
  it('lands on the next Agent in the rail', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-2');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);

    await conversationRuntime.remove(PROJECT, 'c-2');

    expect(railIds()).toEqual(['c-1', 'c-3']);
    expect(currentId()).toBe('c-3');
    expect(chatApi.readConversation).toHaveBeenCalledWith('c-3');
  });

  it('lands on the previous Agent when the deleted one was at the bottom', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-3');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);

    await conversationRuntime.remove(PROJECT, 'c-3');

    expect(railIds()).toEqual(['c-1', 'c-2']);
    expect(currentId()).toBe('c-2');
    expect(chatApi.readConversation).toHaveBeenCalledWith('c-2');
  });

  it('stays on the Agent on screen when another one is deleted', async () => {
    opensWith([row('c-1', 0), row('c-2', 1), row('c-3', 2)], 'c-3');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);

    await conversationRuntime.remove(PROJECT, 'c-1');

    expect(railIds()).toEqual(['c-2', 'c-3']);
    expect(currentId()).toBe('c-3');
    expect(chatApi.readConversation).not.toHaveBeenCalled();
  });
});
