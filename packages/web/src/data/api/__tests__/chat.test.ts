// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the chat client asks for.
 *
 * The field names here were wrong in every one of them — `projectId` where
 * the server reads `project_id` — and it never showed, because nothing called
 * this. Wiring it up is what makes the names matter, so they are pinned by
 * value rather than by shape.
 *
 * 一轮对话本身不再从这里发出去：传输归 `DefaultChatTransport`，请求体的形状
 * 由 `pages/project/chat/__tests__/turn-states.test.tsx` 整份比对。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiPost = vi.fn(async (_url: string, _body?: unknown, _config?: unknown) => ({ conversations: [], current: null }));
const apiPatch = vi.fn(async (_url: string, _body?: unknown) => ({}));
const apiGet = vi.fn(async (_url: string, _config?: { params?: object; signal?: AbortSignal }) => ({
  conversations: [],
  hasMore: false,
}));

vi.mock('@web/data/api/request', () => ({ apiGet, apiPost, apiPatch, runOnceRequest: (key: string) => ({ key }) }));

const { chatApi } = await import('@web/data/api/chat');

describe('opening chat in a project', () => {
  beforeEach(() => {
    apiPost.mockClear();
  });

  it('posts the project under the name the server reads', async () => {
    await chatApi.openChat('p-1');

    expect(apiPost).toHaveBeenCalledWith(
      '/chat/open',
      { project_id: 'p-1' },
      { signal: undefined },
    );
  });

  it('hands the signal down, so the caller can say it no longer wants this', async () => {
    const abort = new AbortController();
    await chatApi.openChat('p-1', abort.signal);

    // The answer replaces the whole conversation on screen. A caller who has
    // moved on needs it not to arrive, not merely to be ignored on arrival.
    expect(apiPost).toHaveBeenCalledWith(
      '/chat/open',
      { project_id: 'p-1' },
      { signal: abort.signal },
    );
  });
});

describe('asking for a page of the conversation list', () => {
  beforeEach(() => {
    apiGet.mockClear();
  });

  it('names the project the way the server reads it', async () => {
    // The one that got away when the names above were fixed. Spelt
    // `projectId`, zod drops it, the server lists every conversation this
    // user has in any project, and nothing anywhere reports a thing.
    await chatApi.listConversations('p-1');

    expect(apiGet).toHaveBeenCalledWith('/chat/conversations', {
      params: { project_id: 'p-1' },
      signal: undefined,
    });
  });

  it('names both halves of the cursor the way the server reads them', async () => {
    // The list is in the user's own order since inner#2250; a new Agent goes
    // above the top one, so the order can be below zero.
    await chatApi.listConversations('p-1', { sortOrder: -3, id: 'c-9' });

    expect(apiGet).toHaveBeenCalledWith('/chat/conversations', {
      params: {
        project_id: 'p-1',
        after_sort_order: -3,
        after_id: 'c-9',
      },
      signal: undefined,
    });
  });

  it('asks for the first page without a cursor at all, rather than with an empty one', async () => {
    // Sending the keys with nothing in them is a different question: the
    // server reads a cursor as "the rows before this one", and one that says
    // nothing about where it starts has no rows before it.
    await chatApi.listConversations('p-1');

    const params = apiGet.mock.calls.at(-1)?.[1]?.params ?? {};
    expect(Object.keys(params)).toEqual(['project_id']);
  });

  it('hands the signal down, so leaving the project stops the request', async () => {
    const abort = new AbortController();
    await chatApi.listConversations('p-1', undefined, abort.signal);

    expect(apiGet).toHaveBeenCalledWith('/chat/conversations', {
      params: { project_id: 'p-1' },
      signal: abort.signal,
    });
  });
});

describe('asking what each Agent is doing (#1394, inner#2250)', () => {
  beforeEach(() => {
    apiGet.mockClear();
  });

  it('names the project the way the server reads it and hands back the three groups', async () => {
    const groups = { running_ids: ['c-1'], awaiting_ids: ['c-2'], unread_ids: ['c-3'], awaiting_read_ids: [], offline_ids: [] };
    apiGet.mockImplementationOnce(async () => groups as unknown as { conversations: never[]; hasMore: boolean });

    const answer = await chatApi.agentStatus('p-1');

    expect(apiGet).toHaveBeenCalledWith(
      '/chat/agent-status',
      expect.objectContaining({ params: { project_id: 'p-1' } }),
    );
    expect(answer).toEqual(groups);
  });
});

describe('creating, changing and moving an Agent (inner#2250)', () => {
  beforeEach(() => {
    apiPost.mockClear();
    apiPatch.mockClear();
  });

  it('sends only the fields chosen for a new Agent, under the names the server reads', async () => {
    await chatApi.createConversation('p-1', 'key-1', { title: 'Lan', avatarEmoji: '🎬', role: { template: 'director', prompt: 'Lead with intent.' } });
    await chatApi.createConversation('p-1', 'key-2');

    expect(apiPost.mock.calls[0]![1]).toEqual({
      project_id: 'p-1',
      title: 'Lan',
      avatar_emoji: '🎬',
      role: { template: 'director', prompt: 'Lead with intent.' },
    });
    expect(apiPost.mock.calls[1]![1]).toEqual({ project_id: 'p-1' });
  });

  it('names the computer of a local Agent (inner#2487)', async () => {
    const computer = { id: '6b0f2c1e-6a3e-4a55-9b6e-0f6f0b0f6a01', name: 'Studio Mac' };
    await chatApi.createConversation('p-1', 'key-1', { computer });

    expect(apiPost.mock.calls[0]![1]).toEqual({ project_id: 'p-1', runs_on: 'local', computer });
  });

  it('sends a null emoji to put the default avatar back, and nothing it was not given', async () => {
    await chatApi.updateConversation('c-1', 'p-1', { avatarEmoji: null });

    expect(apiPatch).toHaveBeenCalledWith('/chat/conversations/c-1', { project_id: 'p-1', avatar_emoji: null });
  });

  it('moves an Agent above another, or to the bottom with a null neighbour', async () => {
    await chatApi.moveConversation('c-1', 'p-1', 'c-2');
    await chatApi.moveConversation('c-1', 'p-1', null);

    expect(apiPost).toHaveBeenNthCalledWith(1, '/chat/conversations/c-1/move', { project_id: 'p-1', before_id: 'c-2' });
    expect(apiPost).toHaveBeenNthCalledWith(2, '/chat/conversations/c-1/move', { project_id: 'p-1', before_id: null });
  });
});
