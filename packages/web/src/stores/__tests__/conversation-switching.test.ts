// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a switch, and a delete, must not do to the conversation underneath.
 *
 * Most cases here started as a review finding that reproduced; the rest were
 * added after breaking the code they watch and finding the suite still green.
 * They are kept
 * because each one guards an invariant nothing else was watching: a turn
 * survives being switched away from, the last press wins, and a panel whose
 * conversation has just been deleted says it is loading rather than drawing an
 * empty conversation.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type * as ChatApiModule from '@web/data/api/chat';

vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: async (_projectId: string, body: unknown) => body,
}));

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: {
      streamPath: actual.chatApi.streamPath,
      sync: vi.fn(async () => ({ pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 })),
      stop: vi.fn(async () => ({ stopped: true })),
      sendMessage: vi.fn(async () => ({ status: 'start', pending: [], running: false })),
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

import { ApiException } from '@web/data/api/types';
import { chatApi } from '@web/data/api/chat';
import {
  conversationRuntime,
  useConversationRuntime,
  _resetForTests,
} from '@web/stores/conversation-runtime';
import { watchChatMishaps } from '@web/stores/chat-mishaps';
import { chatSessionFor, evictAllChatSessions } from '@web/stores/chat-sessions';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { settle, stubRunWire, type RunWire } from '@web/test-utils/chat-run-wire';

const P = 'p-1';

/** The run streams the page reads. */
let wire: RunWire;

/**
 * Show a conversation the way its panel does, with a run holding it, and wait
 * until the page reads that run's stream (inner#1717).
 * @param conversationId - Which one.
 */
async function aRunIsReadIn(conversationId: string): Promise<void> {
  chatSessionFor({ projectId: P, conversationId, history: [], onTitled: () => undefined });
  vi.mocked(chatApi.sync).mockResolvedValueOnce({ pending: [], running: true, awaiting: false, read_advanced: false, next_sync_ms: 3000 });
  chatLive.show(P, conversationId);
  await settle();
  expect(wire.last()?.conversationId).toBe(conversationId);
  expect(wire.last()?.abandoned()).toBe(false);
}

function opens(list: Array<{ id: string; title: string | null }>, current = list[0]!.id): void {
  vi.mocked(chatApi.openChat).mockResolvedValue({
    conversations: list,
    current: { conversation: list.find((c) => c.id === current)!, messages: [], hasMore: false },
  } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
}

describe('switching away from a running turn and back', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
    resetRunOnceForTests();
    wire = stubRunWire();
  });

  afterEach(() => {
    resetChatLiveForTests();
    evictAllChatSessions();
    vi.unstubAllGlobals();
  });

  it('keeps the conversation, lets go of its run without stopping it, and reads it again on coming back (RW-09)', async () => {
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);
    vi.mocked(chatApi.readConversation).mockImplementation((id) =>
      Promise.resolve({
        conversation: { id, title: id, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
        messages: [],
        hasMore: false,
      } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>),
    );
    await aRunIsReadIn('c-1');
    const first = wire.last()!;
    const running = chatSessionFor({ projectId: P, conversationId: 'c-1', history: [], onTitled: () => undefined });

    // The panel follows the switch: it stops showing the one left, and shows
    // the one picked.
    await conversationRuntime.switchTo(P, 'c-2');
    chatLive.hide('c-1');
    chatLive.show(P, 'c-2');
    await settle();

    // Let go of, not stopped: the run is the server's and goes on there.
    expect(first.abandoned()).toBe(true);
    expect(chatApi.stop).not.toHaveBeenCalled();

    await conversationRuntime.switchTo(P, 'c-1');
    chatLive.hide('c-2');
    await aRunIsReadIn('c-1');

    // The same instance, and the run read again: switching away and back
    // changes which one is looked at, not whether its run goes on.
    expect(chatSessionFor({ projectId: P, conversationId: 'c-1', history: [], onTitled: () => undefined })).toBe(running);
    expect(wire.streams().filter((x) => x.conversationId === 'c-1')).toHaveLength(2);

    conversationRuntime.leaveProject(P);

    expect(wire.last()?.abandoned()).toBe(true);
    expect(chatApi.stop).not.toHaveBeenCalled();
  });
});

describe('two switches whose answers come back out of order', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('lands on the one the user pressed last', async () => {
    opens([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
      { id: 'c-3', title: 'three' },
    ]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.readConversation).mockImplementation((id) => {
      const answer = {
        conversation: { id, title: id, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
        messages: [],
        hasMore: false,
      } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>;
      return id === 'c-2'
        ? new Promise((r) => setTimeout(() => r(answer), 30))
        : Promise.resolve(answer);
    });

    const slow = conversationRuntime.switchTo(P, 'c-2');
    const fast = conversationRuntime.switchTo(P, 'c-3');
    await Promise.all([slow, fast]);

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-3');
  });
});

describe('deleting the conversation on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not draw an empty conversation while the next one is on its way', async () => {
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);
    vi.mocked(chatApi.readConversation).mockRejectedValue(new Error('offline'));

    await conversationRuntime.remove(P, 'c-1');

    // What matters is what the panel draws, not which id an internal map
    // happens to hold: the empty-conversation greeting is gated on this
    // status, so anything but `ready` keeps it off the screen. Landing on
    // `failed` also puts the scrim up, which is the right answer when the
    // conversation meant to replace it could not be read.
    expect(useConversationRuntime.getState().openStatus[P]).not.toBe('ready');
  });
});

describe('a new conversation started while a switch is still out', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('leaves the user in the one they just created', async () => {
    // 按 + 是用户最后一次明示的导航。在途的那次切换比它早，落地却比它晚，
    // 于是用户被从刚建的会话里拽回去，而新建的那条挂在列表顶上没人进去。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    let releaseRead: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementation(
      (id) =>
        new Promise((resolve) => {
          releaseRead = () =>
            resolve({
              conversation: { id, title: id, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
              messages: [],
              hasMore: false,
            } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
        }),
    );
    const switching = conversationRuntime.switchTo(P, 'c-2');

    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);
    await conversationRuntime.startNew(P);
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');

    releaseRead?.();
    await switching;

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');
  });
});

describe('picking another row while a delete is in flight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('leaves the user on the row they picked', async () => {
    // 删除的落点是「删完之后该显示哪条」，它在请求发出前就把答案定死了。
    // 用户在这一趟往返里点了另一行，那才是他最后一次明示的选择。
    opens([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
      { id: 'c-3', title: 'three' },
    ]);
    await conversationRuntime.ensureLoaded(P);

    let releaseDelete: (() => void) | undefined;
    vi.mocked(chatApi.deleteConversation).mockImplementation(
      () => new Promise<void>((resolve) => (releaseDelete = resolve)),
    );
    vi.mocked(chatApi.readConversation).mockImplementation((id) =>
      Promise.resolve({
        conversation: { id, title: id, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
        messages: [],
        hasMore: false,
      } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>),
    );

    const removing = conversationRuntime.remove(P, 'c-1');
    await conversationRuntime.switchTo(P, 'c-3');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-3');

    releaseDelete?.();
    await removing;

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-3');
  });
});

describe('a conversation started while the project is still opening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('stays in the list the user can choose from', async () => {
    // 开聊天那一页列表是「新建之前」查的，不含刚建的这条。它落地时如果原样
    // 覆写本地列表，这条会话就从抽屉里消失了 —— 人在里面，列表里却没有它。
    let releaseOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseOpen = () =>
            resolve({
              conversations: [{ id: 'c-1', title: 'one' }],
              hasMoreConversations: false,
              current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
            } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
        }),
    );
    const opening = conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);
    await conversationRuntime.startNew(P);

    releaseOpen?.();
    await opening;

    const listed = useConversationRuntime.getState().listByProject[P] ?? [];
    expect(listed.map((c) => c.id)).toContain('c-new');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');
  });
});

describe('a landing that gets overtaken', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not leave the panel saying it is loading for ever', async () => {
    // 删除把面板置成 loading 再去读下一条。这一趟被后来的新建顶掉之后，
    // 若新建自己也失败，就没有人再写这个状态了 —— 骨架永远转下去，
    // 既不出内容也不出失败蒙版，屏幕上没有任何出口。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined as never);
    let releaseRead: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementation(
      () => new Promise((resolve) => (releaseRead = () => resolve({} as never))),
    );
    const removing = conversationRuntime.remove(P, 'c-1');
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    vi.mocked(chatApi.createConversation).mockRejectedValue(new Error('offline'));
    await conversationRuntime.startNew(P);
    releaseRead?.();
    await removing;

    expect(useConversationRuntime.getState().openStatus[P]).not.toBe('loading');
  });
});

describe('a page that arrives after the list has shifted', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('never lists the same conversation twice', async () => {
    // 另一个标签页新建了一条,服务端的排序整体后移一位,于是按本地行数算出来
    // 的偏移量取回一条本地已经有的会话。两行同一个 id,React 的 key 就重了。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    useConversationRuntime.setState((s) => ({
      listHasMore: { ...s.listHasMore, [P]: true },
    }));
    await conversationRuntime.ensureLoaded(P);
    useConversationRuntime.setState((s) => ({
      listHasMore: { ...s.listHasMore, [P]: true },
    }));

    vi.mocked(chatApi.listConversations).mockResolvedValue({
      conversations: [{ id: 'c-2', title: 'two' }, { id: 'c-3', title: 'three' }],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.listConversations>>);
    await conversationRuntime.loadMoreConversations(P);

    const ids = (useConversationRuntime.getState().listByProject[P] ?? []).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['c-1', 'c-2', 'c-3']);
  });
});

describe('coming back to a project that had more than one page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not think there is a next page before the first one has arrived', async () => {
    opens([{ id: 'c-1', title: 'one' }]);
    await conversationRuntime.ensureLoaded(P);
    useConversationRuntime.setState((s) => ({
      listHasMore: { ...s.listHasMore, [P]: true },
    }));

    conversationRuntime.leaveProject(P);

    expect(useConversationRuntime.getState().listHasMore[P]).toBeUndefined();
  });
});

describe('a conversation started before the project has finished opening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('keeps the conversations that were already there', async () => {
    // 那份答复是新建之前查的,所以它不含新建的这条 —— 但它含着别的全部。
    // 整份丢掉是把「列表少一行」换成了「列表只剩一行」,而且连「还有下一页」
    // 也一起丢了,翻页这条补救路就此焊死。
    let releaseOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseOpen = () =>
            resolve({
              conversations: [
                { id: 'c-1', title: 'one' },
                { id: 'c-2', title: 'two' },
              ],
              hasMoreConversations: true,
              current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
            } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
        }),
    );
    const opening = conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);
    await conversationRuntime.startNew(P);

    releaseOpen?.();
    await opening;

    const listed = useConversationRuntime.getState().listByProject[P] ?? [];
    expect(listed.map((c) => c.id)).toEqual(['c-new', 'c-1', 'c-2']);
    expect(useConversationRuntime.getState().listHasMore[P]).toBe(true);
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');
  });
});

describe('the landing after a delete, when the user has moved on', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not black out a conversation the user picked themselves', async () => {
    // 删除的落点失败了,说明「删完该显示哪条」这件事没办成。但用户这时已经
    // 自己挑了一条、正看着它 —— 把整列打成不可读,是拿一件已经不作数的事
    // 去盖掉一件正好好的事。
    opens([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
      { id: 'c-3', title: 'three' },
    ]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined as never);
    let failNext: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () => new Promise((_r, reject) => (failNext = () => reject(new Error('offline')))),
    );
    const removing = conversationRuntime.remove(P, 'c-1');
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-3', title: 'three', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
    await conversationRuntime.switchTo(P, 'c-3');

    failNext?.();
    await removing;

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-3');
    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
  });
});

describe('a new conversation that could not be created', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not black out a chat that opened perfectly well', async () => {
    // 失败的是创建,不是读取。会话列表这一刻就在手里,而蒙版说的是
    // 「你的会话读不回来」—— 它盖住的正是那句真正该被读到的提示。
    let releaseOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseOpen = () =>
            resolve({
              conversations: [{ id: 'c-1', title: 'one' }],
              hasMoreConversations: false,
              current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
            } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
        }),
    );
    const opening = conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.createConversation).mockRejectedValue(new Error('offline'));
    await conversationRuntime.startNew(P);

    releaseOpen?.();
    await opening;

    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-1');
  });

  it('lists both when two are asked for in a row', async () => {
    // A press after the first one's answer is a new one (inner#1490 A10), and
    // the server makes a second conversation; both are listed. A press while
    // the first is still out makes nothing (conversation-management.test.ts).
    opens([{ id: 'c-1', title: 'one' }]);
    await conversationRuntime.ensureLoaded(P);

    let n = 0;
    vi.mocked(chatApi.createConversation).mockImplementation(() => {
      n += 1;
      return Promise.resolve({ id: `c-new-${n}`, title: null, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } } as never);
    });
    await conversationRuntime.startNew(P);
    await conversationRuntime.startNew(P);

    const ids = (useConversationRuntime.getState().listByProject[P] ?? []).map((c) => c.id);
    expect(ids).toContain('c-new-1');
    expect(ids).toContain('c-new-2');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new-2');
  });
});

describe('the window between deleting a conversation and landing on the next', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not read the gate through a conversation that is gone', async () => {
    // 「一个 project 一次一轮」这道闸门是顺着当前会话指针读出来的。指针还指着
    // 一条已经删掉的会话时,读到的是空,而空被判成「什么都没在跑」—— 于是这
    // 段时间里连按发送就是两轮,两轮都要花钱。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.readConversation).mockImplementation(() => new Promise(() => {}));
    void conversationRuntime.remove(P, 'c-1');
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    const state = useConversationRuntime.getState();
    expect(state.currentByProject[P]).toBeUndefined();
    expect(state.conversations['c-1']).toBeUndefined();
  });
});

describe('a press that fails while an older answer is still on its way', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('lets that answer land, rather than leaving a skeleton turning', async () => {
    // 「+」失败之后它就不再算数了,还在路上的那个打开请求重新成为用户等的
    // 那一个。少了这一步,面板会永远停在骨架上:没有内容、没有蒙版,也就
    // 没有任何再问一次的出口。
    let releaseOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseOpen = () =>
            resolve({
              conversations: [{ id: 'c-1', title: 'one' }],
              hasMoreConversations: false,
              current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
            } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
        }),
    );
    const opening = conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.createConversation).mockRejectedValue(new Error('offline'));
    await conversationRuntime.startNew(P);

    releaseOpen?.();
    await opening;

    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-1');
  });

  it('does not settle the panel while something else is still on its way', async () => {
    vi.mocked(chatApi.openChat).mockImplementation(() => new Promise(() => {}));
    void conversationRuntime.ensureLoaded(P);
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    vi.mocked(chatApi.createConversation).mockRejectedValue(new Error('offline'));
    await conversationRuntime.startNew(P);

    // 打开那趟还挂着,所以还有人在飞,这时候不该收尾。
    expect(useConversationRuntime.getState().openStatus[P]).toBe('loading');

    conversationRuntime.leaveProject(P);
    expect(useConversationRuntime.getState().openStatus[P]).toBeUndefined();
  });

  it('settles the panel when it is the last one out', async () => {
    // 反过来:没有别人在飞了,最后离场的那个就得把面板带到一个有出口的状态 ——
    // 蒙版加重新加载,而不是一个永远转下去的骨架。少了这一步,读了失败的面板
    // 上没有内容、没有蒙版,也就没有任何再问一次的入口。
    vi.mocked(chatApi.openChat).mockResolvedValue({
      conversations: [{ id: 'c-1', title: 'one' }],
      hasMoreConversations: false,
      current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
    } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
    await conversationRuntime.ensureLoaded(P);

    // 打开已经落地,现在只有新建这一趟在飞;它失败,而且是最后一个离场的。
    // 面板被放回 loading,好让「没有人再能把它取下来」这件事有对象。
    vi.mocked(chatApi.createConversation).mockRejectedValue(new Error('offline'));
    useConversationRuntime.setState((st) => ({
      openStatus: { ...st.openStatus, [P]: 'loading' },
    }));
    await conversationRuntime.startNew(P);

    expect(useConversationRuntime.getState().openStatus[P]).toBe('failed');
  });
});

describe('the landing after deleting the only conversation there was', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not black out the conversation the user started meanwhile', async () => {
    // 跟上面那条「删完还有下一条可读」是同一件事,走的是另一条分支:一条不剩时
    // 要开一条新的,而这一趟失败了。用户这时已经自己按了新建、正看着那一条,
    // 拿一件不作数的事去盖掉一件正好好的事,两条分支上都不对。
    opens([{ id: 'c-1', title: 'one' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined as never);
    let failOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementationOnce(
      () => new Promise((_r, reject) => (failOpen = () => reject(new Error('offline')))),
    );
    const removing = conversationRuntime.remove(P, 'c-1');
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);
    await conversationRuntime.startNew(P);

    failOpen?.();
    await removing;

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');
    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
  });
});

describe('an open that fails while a later press is still out', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('leaves the panel waiting rather than saying it cannot be read', async () => {
    // 打开这一趟没成,但用户按下的新建还在路上。面板此刻的实情是「还在等」,
    // 不是「读不回来」—— 写成读不回来会闪一层蒙版,而它马上要被盖掉。
    let failOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () => new Promise((_r, reject) => (failOpen = () => reject(new Error('offline')))),
    );
    const opening = conversationRuntime.ensureLoaded(P);
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    vi.mocked(chatApi.createConversation).mockImplementation(() => new Promise(() => {}));
    void conversationRuntime.startNew(P);

    failOpen?.();
    await opening;

    expect(useConversationRuntime.getState().openStatus[P]).toBe('loading');
  });
});

describe('a conversation started when the first page never arrived', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('leaves the list able to fetch what the failed open did not', async () => {
    // 打开没成,列表一行都没到;接着新建成功,列表里于是只有这一行。这一行之前
    // 还有什么无人知道,而「不知道」不等于「没有」—— 说成没有,用户滑到底也
    // 再拉不回那些会话了。
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    await conversationRuntime.ensureLoaded(P);
    expect(useConversationRuntime.getState().openStatus[P]).toBe('failed');

    vi.mocked(chatApi.createConversation).mockResolvedValue({
      id: 'c-new',
      title: null,
      updatedAt: '2026-08-16T00:00:00.000Z',
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as unknown as Awaited<ReturnType<typeof chatApi.createConversation>>);
    await conversationRuntime.startNew(P);

    vi.mocked(chatApi.listConversations).mockResolvedValue({
      conversations: [{ id: 'c-old', title: 'older' }],
      hasMore: false,
    } as unknown as Awaited<ReturnType<typeof chatApi.listConversations>>);
    await conversationRuntime.loadMoreConversations(P);

    expect(chatApi.listConversations).toHaveBeenCalled();
    expect(useConversationRuntime.getState().listByProject[P]?.map((c) => c.id)).toEqual([
      'c-new',
      'c-old',
    ]);
  });
});

describe('a visit that was abandoned while its request was still out', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not let the abandoned request settle the visit that replaced it', async () => {
    // 用户嫌慢,退出去又进来。头一趟的答复终于回来时,它手里那个号必须还是
    // 它自己的 —— 号要是从头发过,这趟离场的请求收尾时结算的就是新那趟,
    // 而新那趟的答复正在路上、服务器好好的,面板却已经黑了。
    let failFirst: (() => void) | undefined;
    let landSecond: (() => void) | undefined;
    vi.mocked(chatApi.openChat)
      .mockImplementationOnce(
        () => new Promise((res) => {
          failFirst = () => res({
            conversations: [],
            hasMoreConversations: false,
            current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
          } as never);
        }),
      )
      .mockImplementationOnce(
        () => new Promise((res) => {
          landSecond = () => res({
            conversations: [{ id: 'c-2', title: 'two' }],
            hasMoreConversations: false,
            current: { conversation: { id: 'c-2', title: 'two', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
          } as never);
        }),
      );

    const abandoned = conversationRuntime.ensureLoaded(P);
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );
    conversationRuntime.leaveProject(P);

    const current = conversationRuntime.ensureLoaded(P);
    await vi.waitFor(() =>
      expect(useConversationRuntime.getState().openStatus[P]).toBe('loading'),
    );

    failFirst?.();
    await abandoned;
    expect(useConversationRuntime.getState().openStatus[P]).toBe('loading');

    landSecond?.();
    await current;

    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-2');
  });
});

describe('pressing send while a switch is still on its way', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
    evictAllChatSessions();
    resetRunOnceForTests();
    wire = stubRunWire();
  });

  afterEach(() => {
    resetChatLiveForTests();
    evictAllChatSessions();
    vi.unstubAllGlobals();
  });

  it('does not write into the conversation being left', async () => {
    // 用户点了另一条,屏幕上还没换过去。这时候按发送,他以为是在跟刚点的那条
    // 说话 —— 写进正在离开的那条,他的话连同回复会随切换落地一起消失,而那一
    // 轮还在后台按他的账跑。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    let landSwitch: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () => new Promise((res) => {
        landSwitch = () => res({
          conversation: { id: 'c-2', title: 'two', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false,
        } as never);
      }),
    );
    const switching = conversationRuntime.switchTo(P, 'c-2');
    await new Promise((r) => setTimeout(r, 5));

    // 问的是「这句话该写进哪一条」,而答案是「一条都不该」—— 面板据此
    // 什么都不发。
    const writeInto = await conversationRuntime.conversationForSending(P);

    expect(writeInto).toBeUndefined();
    expect(chatApi.sendMessage).not.toHaveBeenCalled();

    landSwitch?.();
    await switching;
  });

  it('takes it once the user has taken the switch back', async () => {
    // 点当前这一行就是「算了,还待在这条」。输入框当场解冻(不变量 8),所以
    // 这一刻按发送,话必须真的发出去 —— 看着能用、按下去没反应,是这两轮
    // 一直在治的那件事。被追上的那次还在飞,但它换不动屏幕。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    let landSwitch: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () => new Promise((res) => {
        landSwitch = () => res({
          conversation: { id: 'c-2', title: 'two', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false,
        } as never);
      }),
    );
    const switching = conversationRuntime.switchTo(P, 'c-2');
    await new Promise((r) => setTimeout(r, 5));

    await conversationRuntime.switchTo(P, 'c-1');
    expect(useConversationRuntime.getState().navigatingByProject[P]).toBeUndefined();

    const writeInto = await conversationRuntime.conversationForSending(P);
    expect(writeInto).toBe('c-1');
    await chatLive.send({ projectId: P, conversationId: writeInto!, words: 'a question that takes long to answer', chips: [], spaces: {} });

    expect(chatApi.sendMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(chatApi.sendMessage).mock.calls[0]![0]).toMatchObject({ conversation_id: 'c-1' });

    landSwitch?.();
    await switching;
  });
});

describe('while a switch is on its way', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('says so, so the panel can hold the composer still', async () => {
    // 屏幕上还是原来那条会话,而它马上要被换掉。这段时间输入框必须是静止的:
    // 看着能用、按下去没反应,跟看着不能用是两回事。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);
    expect(useConversationRuntime.getState().navigatingByProject[P]).toBeUndefined();

    let land: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementationOnce(
      () => new Promise((res) => {
        land = () => res({
          conversation: { id: 'c-2', title: 'two', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false,
        } as never);
      }),
    );
    const switching = conversationRuntime.switchTo(P, 'c-2');
    await new Promise((r) => setTimeout(r, 5));

    expect(useConversationRuntime.getState().navigatingByProject[P]).toBe(true);

    land?.();
    await switching;

    expect(useConversationRuntime.getState().navigatingByProject[P]).toBeUndefined();
  });

  it('leaves the user in the conversation they were reading', async () => {
    // 一条读不到,不等于用户手上这条也没了。盖住整列会拿走一条正常工作的
    // 会话 —— 连同它正在跑的那一轮的停止按钮。蒙版留给打开面板失败,那时候
    // 屏幕上本来就没有会话。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.readConversation).mockRejectedValue(new Error('offline'));
    await conversationRuntime.switchTo(P, 'c-2');

    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-1');
  });

  it('says the conversation is gone when that is what the server said', async () => {
    // 我们自己的服务器答 404,说的是「这条不在了」—— 多半是用户在另一个标签页
    // 里删掉的。这不是出错,不该走出错那条路:说一句它没了就够了。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    const heard: string[] = [];
    const stop = watchChatMishaps((m) => heard.push(m.kind));
    vi.mocked(chatApi.readConversation).mockRejectedValue(
      new ApiException({
        status: 404,
        message: 'Resource not found',
        fromServer: true,
      }),
    );
    await conversationRuntime.switchTo(P, 'c-2');
    stop();

    expect(heard).toEqual(['gone']);
    expect(useConversationRuntime.getState().openStatus[P]).toBe('ready');
  });

  it('keeps the row that is gone, because the user is the one who decides', async () => {
    // 那一行不动。用户刚点了它,行原地留着、旁边说一句它没了,比它在手底下
    // 消失清楚 —— 而且下一次打开列表本来就会重新取。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.readConversation).mockRejectedValue(
      new ApiException({
        status: 404,
        message: 'Resource not found',
        fromServer: true,
      }),
    );
    await conversationRuntime.switchTo(P, 'c-2');

    expect(useConversationRuntime.getState().listByProject[P]?.map((c) => c.id)).toEqual([
      'c-1',
      'c-2',
    ]);
  });
});

describe('fetching the next page of the list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('says while it is out, so the list can show it', async () => {
    // 用户滑到底,下一页在路上 —— 底部要看得出正在加载,而不是什么都没有。
    vi.mocked(chatApi.openChat).mockResolvedValueOnce({
      conversations: [{ id: 'c-1', title: 'one', updatedAt: '2026-08-16T00:00:00.000Z' }],
      hasMoreConversations: true,
      current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
    } as never);
    await conversationRuntime.ensureLoaded(P);
    expect(useConversationRuntime.getState().listLoadingMore[P]).toBeUndefined();

    let land: (() => void) | undefined;
    vi.mocked(chatApi.listConversations).mockImplementationOnce(
      () => new Promise((res) => {
        land = () => res({ conversations: [], hasMore: false } as never);
      }),
    );
    const paging = conversationRuntime.loadMoreConversations(P);
    await new Promise((r) => setTimeout(r, 5));

    expect(useConversationRuntime.getState().listLoadingMore[P]).toBe(true);

    land?.();
    await paging;

    expect(useConversationRuntime.getState().listLoadingMore[P]).toBeUndefined();
  });

  it('drops the failure mark when the list is fetched afresh', async () => {
    // 翻页失败留下的那个标记,是说「上一次翻页没到」。整份列表重新拿过之后,
    // 那句话说的已经不是手上这份列表了 —— 留着它,用户会看到一条不属于当前
    // 列表的错误,而分页也再启动不起来。
    vi.mocked(chatApi.openChat).mockResolvedValueOnce({
      conversations: [{ id: 'c-1', title: 'one', updatedAt: '2026-08-16T00:00:00.000Z' }],
      hasMoreConversations: true,
      current: { conversation: { id: 'c-1', title: 'one', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
    } as never);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.listConversations).mockRejectedValueOnce(new Error('offline'));
    await conversationRuntime.loadMoreConversations(P);
    expect(useConversationRuntime.getState().listMoreFailed[P]).toBe(true);

    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.openChat).mockResolvedValueOnce({
      conversations: [{ id: 'c-new', title: null, updatedAt: '2026-08-16T00:00:01.000Z' }],
      hasMoreConversations: false,
      current: { conversation: { id: 'c-new', title: null, agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
    } as never);
    await conversationRuntime.remove(P, 'c-1');

    expect(useConversationRuntime.getState().listMoreFailed[P]).toBeFalsy();
  });
});

describe('what a conversation answer says about its name', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('takes the name the answer carries, not the one the list was fetched with', async () => {
    // 另一个标签页给它改了名。这边的列表还是打开时拿的那份,而刚读回来的这条
    // 答复里带着现在的名字 —— 那是这一刻最新的一份,丢掉它,顶栏和列表会长期
    // 显示一个已经不存在的名字,而用户没有任何办法纠正。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'stale name' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.readConversation).mockResolvedValue({
      conversation: { id: 'c-2', title: 'renamed elsewhere', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
      messages: [],
      hasMore: false,
    } as never);
    await conversationRuntime.switchTo(P, 'c-2');

    const row = useConversationRuntime.getState().listByProject[P]?.find((c) => c.id === 'c-2');
    expect(row?.title).toBe('renamed elsewhere');
  });
});

describe('deleting a conversation the server no longer has', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('takes the row out anyway', async () => {
    // 另一个标签页已经删过它了,服务器答 404。这跟网络故障不是一回事:那一条
    // 确实不在了,而用户要的正是它从列表里消失。当成故障留着那一行,他会一直
    // 点、一直看到同一句提示,而这一行永远删不掉。
    opens([{ id: 'c-1', title: 'one' }, { id: 'c-2', title: 'two' }]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.deleteConversation).mockRejectedValue(
      new ApiException({ status: 404, message: 'not found', fromServer: true }),
    );

    await conversationRuntime.remove(P, 'c-2');

    expect(useConversationRuntime.getState().listByProject[P]?.map((c) => c.id)).toEqual(['c-1']);
  });
});

describe('pressing the row that is already on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('cancels a switch that is still on its way', async () => {
    // 用户点了 c-2、反悔、又点回带着当前标记的那一行 —— 那一下同样是他在说
    // 「我要留在这条」。它必须让 c-2 那趟作废,否则一两秒后面板会自己跳到他
    // 已经放弃的那条会话上,而那时抽屉早关了、他以为这件事结束了。
    opens([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
    ]);
    await conversationRuntime.ensureLoaded(P);

    let landC2: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementation(
      () =>
        new Promise((resolve) => {
          landC2 = () =>
            resolve({
              conversation: { id: 'c-2', title: 'two', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
              messages: [],
              hasMore: false,
            } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
        }),
    );
    const flying = conversationRuntime.switchTo(P, 'c-2');
    await conversationRuntime.switchTo(P, 'c-1');

    landC2?.();
    await flying;

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-1');
  });

  it('puts the composer back rather than leaving it read-only', async () => {
    // 同一条路上的第二半:那次早退也得把导航态收干净,否则输入框会一直冻着
    // 等一个再也不会被采纳的答复。
    opens([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
    ]);
    await conversationRuntime.ensureLoaded(P);

    let landC2: (() => void) | undefined;
    vi.mocked(chatApi.readConversation).mockImplementation(
      () =>
        new Promise((resolve) => {
          landC2 = () =>
            resolve({
              conversation: { id: 'c-2', title: 'two', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } },
              messages: [],
              hasMore: false,
            } as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
        }),
    );
    const flying = conversationRuntime.switchTo(P, 'c-2');
    await conversationRuntime.switchTo(P, 'c-1');
    landC2?.();
    await flying;

    expect(useConversationRuntime.getState().navigatingByProject[P]).toBeUndefined();
  });
});

describe('the composer after the user changes their mind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('is usable again at once, not when the abandoned answer turns up', async () => {
    // 点回当前那一行,意思是「我要留在这条」—— 这件事当场就完成了。让输入框
    // 继续冻着,等的是一个再也不会被采纳的答复,而它可能要好几秒。
    opens([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
    ]);
    await conversationRuntime.ensureLoaded(P);

    vi.mocked(chatApi.readConversation).mockImplementation(() => new Promise(() => {}));
    void conversationRuntime.switchTo(P, 'c-2');
    expect(useConversationRuntime.getState().navigatingByProject[P]).toBe(true);

    await conversationRuntime.switchTo(P, 'c-1');

    expect(useConversationRuntime.getState().navigatingByProject[P]).toBeUndefined();
  });
});

describe('what a navigation that failed hands back', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('does not hand the claim back to something older than what has landed', async () => {
    // 一趟慢的打开还在飞;用户按新建、建成了、屏幕换过去了;再按一次新建、这次
    // 失败了。失败的那次交还认领权,而还在飞的只剩最早那趟 —— 交给它就等于让
    // 一份组装于用户建这条会话之前的答复,把用户刚建的会话顶掉。
    let landOpen: (() => void) | undefined;
    vi.mocked(chatApi.openChat).mockImplementation(
      () =>
        new Promise((res) => {
          landOpen = (): void =>
            res({
              conversations: [{ id: 'c-old', title: 'old' }],
              hasMoreConversations: false,
              current: { conversation: { id: 'c-old', title: 'old', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false },
            } as never);
        }),
    );
    const opening = conversationRuntime.ensureLoaded(P);
    await new Promise((r) => setTimeout(r, 5));

    vi.mocked(chatApi.createConversation).mockResolvedValueOnce({
      id: 'c-new',
      title: null,
      agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' },

    } as never);
    await conversationRuntime.startNew(P);
    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');

    vi.mocked(chatApi.createConversation).mockRejectedValueOnce(new Error('offline'));
    await conversationRuntime.startNew(P);

    landOpen?.();
    await opening;

    expect(useConversationRuntime.getState().currentByProject[P]).toBe('c-new');
    expect(
      (useConversationRuntime.getState().listByProject[P] ?? []).map((c) => c.id),
    ).toContain('c-new');
    // And the box is the user's again: nothing they are waiting for is out.
    expect(useConversationRuntime.getState().navigatingByProject[P]).toBeUndefined();
  });
});
