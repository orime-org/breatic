// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * After a reload, the Agent panel comes back to the conversation the
 * user was in, with what they had typed still in the box.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ChatApiModule from '@web/data/api/chat';
import type { CurrentUser } from '@web/stores/current-user';

vi.mock('@web/data/api/chat', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatApiModule>()),
  chatApi: {
    streamConfig: vi.fn(async () => ({ heartbeatIntervalMs: 5000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100, spaceListMaxItems: 200 })),
    openChat: vi.fn(),
    messagesBefore: vi.fn(),
    readConversation: vi.fn(),
    listConversations: vi.fn(),
  },
}));
vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const KEY = 'breatic.reloadDrafts';

/**
 * Load the store as the next page would, with `saved` stored.
 * @param saved - What the page before saved for conversations.
 * @param userId - Who is signed in on this page.
 * @returns The store module and the mocked chat API.
 */
async function pageAfterReload(saved: unknown, userId = 'u-1'): Promise<{
  runtime: typeof import('@web/stores/conversation-runtime');
  chatApi: typeof ChatApiModule.chatApi;
}> {
  sessionStorage.setItem(KEY, JSON.stringify({ conversations: saved }));
  vi.resetModules();
  const runtime = await import('@web/stores/conversation-runtime');
  const { useCurrentUserStore } = await import('@web/stores/current-user');
  useCurrentUserStore.setState({ user: { id: userId } as CurrentUser });
  const { chatApi } = await import('@web/data/api/chat');
  return { runtime, chatApi };
}

/**
 * A conversation as the chat API answers with it.
 * @param id - Its id.
 * @returns The answer.
 */
function conversation(id: string): unknown {
  return { conversation: { id, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false };
}

beforeEach(() => {
  sessionStorage.clear();
  // The mocked chat API outlives `vi.resetModules`; its calls must not.
  vi.clearAllMocks();
});

describe('the Agent panel after a reload', () => {
  it('still has the draft that was in each box', async () => {
    const { runtime } = await pageAfterReload({ drafts: { 'c-2': 'half a sentence' }, current: {} });
    expect(runtime.conversationRuntime.draftOf('c-2')).toBe('half a sentence');
  });

  it('goes back to the conversation that was open, not the most recently used one', async () => {
    const { runtime, chatApi } = await pageAfterReload({ drafts: {}, current: { 'p-1': 'c-2' }, userId: 'u-1' });
    vi.mocked(chatApi.openChat).mockResolvedValue({
      conversations: [{ id: 'c-1' }, { id: 'c-2' }],
      current: conversation('c-1'),
      hasMoreConversations: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
    vi.mocked(chatApi.readConversation).mockResolvedValue(
      conversation('c-2') as Awaited<ReturnType<typeof chatApi.readConversation>>,
    );
    await runtime.conversationRuntime.ensureLoaded('p-1');
    await vi.waitFor(() => {
      expect(runtime.useConversationRuntime.getState().currentByProject['p-1']).toBe('c-2');
    });
    expect(chatApi.readConversation).toHaveBeenCalledWith('c-2');
  });

  it('reads nothing more when the open one is already it', async () => {
    const { runtime, chatApi } = await pageAfterReload({ drafts: {}, current: { 'p-1': 'c-1' }, userId: 'u-1' });
    vi.mocked(chatApi.openChat).mockResolvedValue({
      conversations: [{ id: 'c-1' }],
      current: conversation('c-1'),
      hasMoreConversations: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
    await runtime.conversationRuntime.ensureLoaded('p-1');
    expect(chatApi.readConversation).not.toHaveBeenCalled();
    expect(runtime.useConversationRuntime.getState().currentByProject['p-1']).toBe('c-1');
  });

  it('stays on the one just opened when another account left the tab', async () => {
    const { runtime, chatApi } = await pageAfterReload({ drafts: {}, current: { 'p-1': 'c-2' }, userId: 'u-1' }, 'u-2');
    vi.mocked(chatApi.openChat).mockResolvedValue({
      conversations: [{ id: 'c-1' }],
      current: conversation('c-1'),
      hasMoreConversations: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
    await runtime.conversationRuntime.ensureLoaded('p-1');
    expect(chatApi.readConversation).not.toHaveBeenCalled();
    expect(runtime.useConversationRuntime.getState().currentByProject['p-1']).toBe('c-1');
  });

  it('passes on where to go back to when it is reloaded before the chat opened', async () => {
    await pageAfterReload({ drafts: { 'c-2': 'half' }, current: { 'p-1': 'c-2' }, userId: 'u-1' });
    window.dispatchEvent(new Event('pagehide'));
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { conversations: unknown };
    expect(saved.conversations).toEqual({ drafts: { 'c-2': 'half' }, current: { 'p-1': 'c-2' }, userId: 'u-1' });
  });

  it('offers what it holds to be saved as the page goes', async () => {
    const { runtime } = await pageAfterReload({ drafts: {}, current: {} });
    runtime.conversationRuntime.setDraft('c-9', 'kept');
    runtime.conversationRuntime.setDraft('c-8', '');
    window.dispatchEvent(new Event('pagehide'));
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { conversations: { drafts: Record<string, string> } };
    expect(saved.conversations.drafts).toEqual({ 'c-9': 'kept' });
  });
});
