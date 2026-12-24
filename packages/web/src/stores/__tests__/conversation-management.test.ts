// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Having more than one conversation in a project, and moving between them.
 *
 * The sibling file covers what one conversation does on its own. This one is
 * about the several: the list, switching, starting another, naming, removing,
 * and the half-typed message each of them is holding.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type * as ChatApiModule from '@web/data/api/chat';

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: {
      streamPath: actual.chatApi.streamPath,
      streamConfig: vi.fn(async () => ({ heartbeatIntervalMs: 5000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100, spaceListMaxItems: 200 })),
      openChat: vi.fn(),
      messagesBefore: vi.fn(),
      readConversation: vi.fn(),
      listConversations: vi.fn(),
      createConversation: vi.fn(),
      updateConversation: vi.fn(),
      deleteConversation: vi.fn(),
    },
  };
});

import { chatApi } from '@web/data/api/chat';
import { chatAttachments, type TrayItem } from '@web/stores/chat-attachments';

const READY_ITEM: TrayItem = {
  id: 'n-1',
  name: 'note',
  type: 'text',
  status: 'ready',
  chip: { id: 'n-1', type: 'text', name: 'note', data_snapshot: { text: 'hi' } },
};
import {
  conversationRuntime,
  useConversationRuntime,
  _resetForTests,
} from '@web/stores/conversation-runtime';
import {
  chatSessionFor,
  evictAllChatSessions,
  letGoOfRun,
  readRun,
} from '@web/stores/chat-sessions';
import { stubRunWire } from '@web/test-utils/chat-run-wire';

const PROJECT = 'p-1';

/**
 * Answer the open call with a list and whichever one is current.
 * @param conversations - The list as the server would give it
 * @param currentId - Which of them the panel lands on
 * @param over - What else the answer says
 * @param over.hasMoreConversations - The list goes on past this page
 */
function openAnswers(
  conversations: Array<{ id: string; title: string | null }>,
  currentId: string,
  over: { hasMoreConversations?: boolean } = {},
): void {
  vi.mocked(chatApi.openChat).mockResolvedValue({
    conversations,
    hasMoreConversations: over.hasMoreConversations ?? false,
    current: {
      conversation: conversations.find((c) => c.id === currentId)!,
      messages: [],
      hasMore: false,
    },
  } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
}


/**
 * Read the run a message opened, and let the server name the conversation on
 * its stream.
 *
 * The real path: the name is what the server says on `data-conversation-titled`
 * on the run's stream (inner#1717), which the session hears and hands to this
 * store. A test calling the store's function directly would go round that
 * line, and no test would go red when it broke.
 * @param conversationId - The conversation spoken in.
 * @param title - The name the server gives it.
 */
async function hearTitleOnTheRun(conversationId: string, title: string): Promise<void> {
  const wire = stubRunWire();
  chatSessionFor({
    projectId: PROJECT,
    conversationId,
    history: [],
    onTitled: (named) => conversationRuntime.applyTitle(PROJECT, conversationId, named),
  });
  const reading = readRun(conversationId, () => undefined);
  await vi.waitFor(() => {
    expect(wire.last()).not.toBeNull();
  });
  wire.last()?.push({ type: 'data-conversation-titled', data: { title } });
  await vi.waitFor(() => {
    expect(useConversationRuntime.getState().conversations[conversationId]?.title).toBe(title);
  });
  letGoOfRun(conversationId);
  await reading;
  vi.unstubAllGlobals();
}

/** The conversation the panel is showing in this project. */
function currentId(): string | undefined {
  return useConversationRuntime.getState().currentByProject[PROJECT];
}

/** The list the panel would render, in the order it would render it. */
function listedIds(): string[] {
  return (useConversationRuntime.getState().listByProject[PROJECT] ?? []).map((c) => c.id);
}

describe('the list of conversations in a project', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('keeps the list that came back with the open call', async () => {
    // It arrives with the messages and was being thrown away, which is why
    // the history sheet had nothing to show even once it could be opened.
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: null }], 'c-1');

    await conversationRuntime.ensureLoaded(PROJECT);

    expect(listedIds()).toEqual(['c-1', 'c-2']);
    expect(currentId()).toBe('c-1');
  });

  it('forgets the list when the user leaves the project', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    conversationRuntime.leaveProject(PROJECT);

    expect(listedIds()).toEqual([]);
  });
});

describe('switching to another conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('shows the one that was picked, with its own messages', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-2', title: 'second', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [
        {
          id: 'm-9',
          role: 'user',
          parts: [{ type: 'text', text: 'said in the other one' }],
          metadata: { turnIndex: 3, ts: '2026-08-15T00:00:00Z' },
        },
      ],
      hasMore: true,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);

    await conversationRuntime.switchTo(PROJECT, 'c-2');

    expect(currentId()).toBe('c-2');
    const held = useConversationRuntime.getState().conversations['c-2'];
    expect(held?.messages.map((m) => m.id)).toEqual(['m-9']);
    // Carried across, or the panel it lands in cannot know whether there is
    // anything for "load earlier" to load.
    expect(held?.hasMore).toBe(true);
  });

  it('leaves the panel where it was when the switch fails', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.readConversation).mockRejectedValue(new Error('offline'));

    await conversationRuntime.switchTo(PROJECT, 'c-2');

    expect(currentId()).toBe('c-1');
  });

  it('does not ask again for one it is already showing', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    await conversationRuntime.switchTo(PROJECT, 'c-1');

    expect(chatApi.readConversation).not.toHaveBeenCalled();
  });
});

describe('starting another conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('switches to the new one only once the server has made it', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);

    await conversationRuntime.startNew(PROJECT);

    expect(currentId()).toBe('c-new');
    expect(listedIds()).toContain('c-new');
  });

  it('changes nothing when the server does not make it', async () => {
    // The panel stays on the conversation the user was in, with whatever
    // they had typed still in front of them.
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    conversationRuntime.setDraft('c-1', 'half a sentence');
    vi.mocked(chatApi.createConversation).mockRejectedValue(new Error('offline'));

    await conversationRuntime.startNew(PROJECT);

    expect(currentId()).toBe('c-1');
    expect(listedIds()).toEqual(['c-1']);
    expect(conversationRuntime.draftOf('c-1')).toBe('half a sentence');
  });

  // inner#1490: one press, one conversation, however often it is pressed
  // while the first is out.
  it('makes one conversation for presses made while the first is out', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    let settle!: () => void;
    vi.mocked(chatApi.createConversation).mockReturnValue(
      new Promise((resolve) => {
        settle = () => resolve({ id: 'c-new', title: null, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } } as never);
      }),
    );

    const first = conversationRuntime.startNew(PROJECT);
    const again = conversationRuntime.startNew(PROJECT);
    settle();
    await Promise.all([first, again]);

    expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(chatApi.createConversation).mock.calls[0]?.[1]).toEqual(expect.any(String));
    expect(listedIds()).toEqual(['c-new', 'c-1']);
    expect(currentId()).toBe('c-new');
  });

  it('puts the new one at the top, where the most recent one belongs', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);

    await conversationRuntime.startNew(PROJECT);

    expect(listedIds()).toEqual(['c-new', 'c-1']);
  });
});

describe('naming a conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('shows the new name in the list', async () => {
    openAnswers([{ id: 'c-1', title: null }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.updateConversation).mockResolvedValue({
      id: 'c-1',
      title: 'Storyboard notes',
    } as unknown as Awaited<ReturnType<typeof chatApi.updateConversation>>);

    await conversationRuntime.updateProfile(PROJECT, 'c-1', { title: 'Storyboard notes' });

    const listed = useConversationRuntime.getState().listByProject[PROJECT];
    expect(listed?.[0]?.title).toBe('Storyboard notes');
  });

  it('leaves the old name in place and refuses to the caller when the rename fails', async () => {
    openAnswers([{ id: 'c-1', title: 'the old one' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.updateConversation).mockRejectedValue(new Error('offline'));

    // The box that took the name shows it until told otherwise (inner#1440).
    await expect(conversationRuntime.updateProfile(PROJECT, 'c-1', { title: 'never lands' })).rejects.toThrow(
      'offline',
    );

    const listed = useConversationRuntime.getState().listByProject[PROJECT];
    expect(listed?.[0]?.title).toBe('the old one');
  });

  it('takes the name the turn gives it when the first message names it', async () => {
    // The server names a conversation after its first message and says so on
    // the event that opens the turn. Without taking it here, the list goes on
    // showing the placeholder until the user leaves and comes back.
    openAnswers([{ id: 'c-1', title: null }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    await hearTitleOnTheRun('c-1', 'find me a reference');

    const listed = useConversationRuntime.getState().listByProject[PROJECT];
    expect(listed?.[0]?.title).toBe('find me a reference');
  });
});

describe('removing a conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('takes it out of the list', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);

    await conversationRuntime.remove(PROJECT, 'c-2');

    expect(listedIds()).toEqual(['c-1']);
    expect(currentId()).toBe('c-1');
  });

  it('moves to the next one when the user deletes the one they are in', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-2', title: 'second', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);

    await conversationRuntime.remove(PROJECT, 'c-1');

    expect(listedIds()).toEqual(['c-2']);
    expect(currentId()).toBe('c-2');
  });

  it('opens a fresh one when the last conversation is deleted', async () => {
    // Opening chat in a project with none makes one, which is the same answer
    // the user would get by leaving and coming back.
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);
    vi.mocked(chatApi.openChat).mockResolvedValue({
      conversations: [{ id: 'c-fresh', title: null }],
      current: {
        conversation: { id: 'c-fresh', title: null, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
        messages: [],
        hasMore: false,
      },
    } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);

    await conversationRuntime.remove(PROJECT, 'c-1');

    expect(currentId()).toBe('c-fresh');
    expect(listedIds()).toEqual(['c-fresh']);
  });

  it('leaves the list alone when the delete fails', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.deleteConversation).mockRejectedValue(new Error('offline'));

    await conversationRuntime.remove(PROJECT, 'c-2');

    expect(listedIds()).toEqual(['c-1', 'c-2']);
  });
});

describe('what each conversation has half-typed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('holds one draft per conversation, not one for the panel', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-2', title: 'second', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);

    conversationRuntime.setDraft('c-1', 'half a thought');
    await conversationRuntime.switchTo(PROJECT, 'c-2');

    expect(conversationRuntime.draftOf('c-2')).toBe('');
  });

  it('gives back what was left in a conversation on returning to it', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-2', title: 'second', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);

    conversationRuntime.setDraft('c-1', 'half a thought');
    await conversationRuntime.switchTo(PROJECT, 'c-2');
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-1', title: 'first', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
    await conversationRuntime.switchTo(PROJECT, 'c-1');

    expect(conversationRuntime.draftOf('c-1')).toBe('half a thought');
  });

  it('forgets every draft in a project once the user leaves it', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    conversationRuntime.setDraft('c-1', 'half a thought');

    conversationRuntime.leaveProject(PROJECT);

    expect(conversationRuntime.draftOf('c-1')).toBe('');
  });

  it('forgets the items attached in a project once the user leaves it', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    chatAttachments.add('c-1', [READY_ITEM], { maxItems: 10, maxChars: 200_000 });

    conversationRuntime.leaveProject(PROJECT);

    expect(chatAttachments.trayOf('c-1')).toEqual([]);
  });

  it('forgets the items attached in a conversation once it is deleted', async () => {
    openAnswers([{ id: 'c-1', title: 'first' }, { id: 'c-2', title: 'second' }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);
    chatAttachments.add('c-1', [READY_ITEM], { maxItems: 10, maxChars: 200_000 });
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-2', title: 'second', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);

    await conversationRuntime.remove(PROJECT, 'c-1');

    expect(chatAttachments.trayOf('c-1')).toEqual([]);
  });
});

describe('what the list says when a conversation is spoken in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('names its row and leaves it where the user put it (inner#2250)', async () => {
    // The rail is arranged by hand since inner#2250, so speaking in an Agent
    // takes the name the first message gives it and nothing else: lifting it
    // to the top would undo the user's order.
    openAnswers(
      [
        { id: 'c-1', title: 'first' },
        { id: 'c-2', title: 'second' },
      ],
      'c-2',
    );
    await conversationRuntime.ensureLoaded(PROJECT);

    await hearTitleOnTheRun('c-2', 'said something');

    const listed = useConversationRuntime.getState().listByProject[PROJECT]!;
    expect(listed.map((c) => c.id)).toEqual(['c-1', 'c-2']);
    expect(listed[1]!.title).toBe('said something');
  });
});

describe('what the box holds while no conversation is on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('holds nothing, because the box is not open for typing then', async () => {
    // 打开面板那一趟往返里输入框是只读的 —— 它跟切换会话走同一道闸门。所以
    // 「还没有会话可归」这种草稿产生不出来,也就不该有一个键去存它:留着那套
    // 转交的机制,就是留一段谁也走不到的代码。
    conversationRuntime.setDraft(undefined, 'nowhere to put this');

    openAnswers([{ id: 'c-1', title: null }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    expect(conversationRuntime.draftOf('c-1')).toBe('');
  });

  it('keeps each conversation its own', async () => {
    openAnswers(
      [
        { id: 'c-1', title: 'one' },
        { id: 'c-2', title: 'two' },
      ],
      'c-1',
    );
    await conversationRuntime.ensureLoaded(PROJECT);
    conversationRuntime.setDraft('c-1', 'half a sentence');

    expect(conversationRuntime.draftOf('c-2')).toBe('');
    expect(conversationRuntime.draftOf('c-1')).toBe('half a sentence');
  });
});

describe('a list longer than one page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('adds the next page to the end of the one on screen', async () => {
    // 「加载更多」不是「重新加载」：已经在屏幕上的那些行一行不动，新的接在后面。
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.listConversations).mockResolvedValue({
      conversations: [{ id: 'c-2', title: 'two' }],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.listConversations>>);
    await conversationRuntime.loadMoreConversations(PROJECT);

    const listed = useConversationRuntime.getState().listByProject[PROJECT] ?? [];
    expect(listed.map((c) => c.id)).toEqual(['c-1', 'c-2']);
    expect(useConversationRuntime.getState().listHasMore[PROJECT]).toBe(false);
  });

  it('continues from the last row it already has', async () => {
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.listConversations).mockResolvedValue({
      conversations: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.listConversations>>);
    await conversationRuntime.loadMoreConversations(PROJECT);

    expect(chatApi.listConversations).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ id: 'c-1' }),
      expect.anything(),
    );
  });

  it('does not ask again once the list has run out', async () => {
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: false });
    await conversationRuntime.ensureLoaded(PROJECT);

    await conversationRuntime.loadMoreConversations(PROJECT);

    expect(chatApi.listConversations).not.toHaveBeenCalled();
  });

  it('keeps the rows it has when the next page cannot be fetched', async () => {
    // 拉不到下一页说明的是「还有一段没拿到」，不是「已经拿到的那些不算数了」。
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.listConversations).mockRejectedValue(new Error('offline'));
    await conversationRuntime.loadMoreConversations(PROJECT);

    const listed = useConversationRuntime.getState().listByProject[PROJECT] ?? [];
    expect(listed.map((c) => c.id)).toEqual(['c-1']);
    // 还有一段没拿到，所以下一次滑到底还要再试。
    expect(useConversationRuntime.getState().listHasMore[PROJECT]).toBe(true);
  });

  it('only has one request out at a time', async () => {
    // 滚动会连着触发很多次。每一次都发一个请求，拿回来的是同一段行，
    // 它们会被接在列表后面变成重复的行。
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.listConversations).mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({ conversations: [{ id: 'c-2', title: 'two' }], hasMore: true } as never),
            5,
          ),
        ),
    );
    await Promise.all([
      conversationRuntime.loadMoreConversations(PROJECT),
      conversationRuntime.loadMoreConversations(PROJECT),
      conversationRuntime.loadMoreConversations(PROJECT),
    ]);

    expect(chatApi.listConversations).toHaveBeenCalledTimes(1);
    const listed = useConversationRuntime.getState().listByProject[PROJECT] ?? [];
    expect(listed.map((c) => c.id)).toEqual(['c-1', 'c-2']);
  });
});

describe('a page request left over from a visit that ended', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  it('does not clear the marks belonging to the visit after it', async () => {
    // 旧请求落地时 `finally` 照跑,而它清的是按 project 记的账 —— 那本账现在
    // 属于新的一次访问。清掉之后:底部不再说「正在加载」,而请求确实还在飞;
    // 去重闸门也没了,末尾再进视野就会把同一页再要一遍。
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    let failFirst: (() => void) | undefined;
    vi.mocked(chatApi.listConversations).mockImplementationOnce(
      () => new Promise((_r, reject) => (failFirst = () => reject(new Error('offline')))),
    );
    const abandoned = conversationRuntime.loadMoreConversations(PROJECT);

    conversationRuntime.leaveProject(PROJECT);
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.listConversations).mockImplementationOnce(
      () => new Promise(() => {}),
    );
    void conversationRuntime.loadMoreConversations(PROJECT);
    expect(useConversationRuntime.getState().listLoadingMore[PROJECT]).toBe(true);

    failFirst?.();
    await abandoned;

    expect(useConversationRuntime.getState().listLoadingMore[PROJECT]).toBe(true);
  });
});

describe('the name of the conversation on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  /**
   * Open the panel on a conversation that is not on the first page of the list.
   * @param current - The conversation the panel lands on.
   * @param page - The first page, which does not hold it.
   */
  function opensOffThePage(current: { id: string; title: string }, page: Array<{ id: string; title: string }>): void {
    vi.mocked(chatApi.openChat).mockResolvedValue({
      conversations: page,
      hasMoreConversations: true,
      current: { conversation: current, messages: [], hasMore: false },
    } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
  }

  it('comes from the conversation when the first page does not hold it', async () => {
    // 名字是会话自己的属性，而列表是按用户自己排的顺序分好页的 —— 最近用过的
    // 那个 Agent 可能排在很后面，第一页里根本没有它。名字若只存在列表行上，
    // 顶栏就会说这条会话没有名字。
    opensOffThePage({ id: 'c-old', title: '很久以前那条' }, [
      { id: 'c-new1', title: '新的一' },
      { id: 'c-new2', title: '新的二' },
    ]);
    await conversationRuntime.ensureLoaded(PROJECT);

    expect(listedIds()).not.toContain('c-old');
    expect(useConversationRuntime.getState().conversations['c-old']?.title).toBe('很久以前那条');
  });

  it('is what a rename just set, whether or not it is listed', async () => {
    opensOffThePage({ id: 'c-old', title: '旧名字' }, [{ id: 'c-other', title: '别的' }]);
    await conversationRuntime.ensureLoaded(PROJECT);

    vi.mocked(chatApi.updateConversation).mockResolvedValue({
      id: 'c-old',
      title: '新名字',
    } as unknown as Awaited<ReturnType<typeof chatApi.updateConversation>>);
    await conversationRuntime.updateProfile(PROJECT, 'c-old', { title: '新名字' });

    expect(useConversationRuntime.getState().conversations['c-old']?.title).toBe('新名字');
  });

  it('is what the first message named it', async () => {
    // The real path: the run the first message opened carries the name the
    // server gave the conversation.
    openAnswers([{ id: 'c-1', title: null }], 'c-1');
    await conversationRuntime.ensureLoaded(PROJECT);

    await hearTitleOnTheRun('c-1', 'the first message');

    expect(useConversationRuntime.getState().conversations['c-1']?.title).toBe('the first message');
  });
});

describe('what a first page has to be told about', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
  });

  /**
   * Hold a list answer back until the test lets it land.
   * @param answer - What the server will say.
   * @returns The release function.
   */
  function heldList(answer: { conversations: unknown[]; hasMore: boolean }): () => void {
    let release: () => void = () => undefined;
    vi.mocked(chatApi.listConversations).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = (): void =>
            resolve(answer as unknown as Awaited<ReturnType<typeof chatApi.listConversations>>);
        }),
    );
    return () => release();
  }

  it('keeps a row made while the open call was out', async () => {
    // 打开 project 的那趟答复也是「一份组装于过去的答复」。它整片写列表,而
    // 这期间用户按了新建 —— 那一行在服务器组装答复时还不存在。
    let landOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () =>
        new Promise((res) => {
          landOpen = (): void =>
            res({
              conversations: [{ id: 'c-1', title: 'one' }],
              hasMoreConversations: false,
              current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
            } as never);
        }),
    );
    const opening = conversationRuntime.ensureLoaded(PROJECT);
    await new Promise((r) => setTimeout(r, 5));

    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as never);
    await conversationRuntime.startNew(PROJECT);

    landOpen?.();
    await opening;

    expect(listedIds()).toContain('c-new');
  });

  it('takes a name a later page knows and this end does not', async () => {
    // 另一个标签页改了名。名字住在会话上(不变量 7),所以只写行的那份副本会让
    // 顶栏停在旧名字上,同一条会话当场两个名字,而且不会自愈:点它自己那一行
    // 不会重读。
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);
    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-9', title: '旧名字', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
    await conversationRuntime.switchTo(PROJECT, 'c-9');

    vi.mocked(chatApi.listConversations).mockResolvedValue({
      conversations: [{ id: 'c-9', title: '新名字' }],
      hasMore: false,
    } as never);
    await conversationRuntime.loadMoreConversations(PROJECT);

    expect(useConversationRuntime.getState().conversations['c-9']?.title).toBe('新名字');
    expect(useConversationRuntime.getState().listByProject[PROJECT]?.find((c) => c.id === 'c-9')?.title).toBe('新名字');
  });

  it('drops a page about the list that a re-open replaced', async () => {
    // 重开那条落地点跟重取是同一件事:它也整片换掉列表,所以在飞的那一页的游标
    // 同样指着一份没人再拿着的列表。撤回时这行调用被顺手带走过一次,而当时两条
    // 翻页测试钉的都是重取那一处,重开这处一条都没有。
    openAnswers([{ id: 'c-1', title: 'one' }], 'c-1', { hasMoreConversations: true });
    await conversationRuntime.ensureLoaded(PROJECT);

    const landPage = heldList({
      conversations: [{ id: 'c-9', title: 'nine' }],
      hasMore: false,
    });
    void conversationRuntime.loadMoreConversations(PROJECT);

    // 删掉手上唯一那条 —— 没有下一条可落,于是走重开而不是切换。
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(
      undefined as unknown as Awaited<ReturnType<typeof chatApi.deleteConversation>>,
    );
    openAnswers([{ id: 'c-2', title: null }], 'c-2', { hasMoreConversations: true });
    await conversationRuntime.remove(PROJECT, 'c-1');

    landPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(
      (useConversationRuntime.getState().listByProject[PROJECT] ?? []).map((c) => c.id),
    ).toEqual(['c-2']);
    // 那一页带的 hasMore 是 false。接受它就等于本次打开里再也拉不到更早的了。
    expect(useConversationRuntime.getState().listHasMore[PROJECT]).toBe(true);
    // 丢掉那份过期答复之后不替用户补一页:「滚到了末尾」说的是那份已被换掉的列表。
    expect(chatApi.listConversations).toHaveBeenCalledTimes(1);
  });

});
