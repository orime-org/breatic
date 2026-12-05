// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The agent column: its header, its chat, and the scrim over both.
 *
 * What is pinned here is the part neither the header nor the panel can answer
 * for on its own -- what the column shows when its conversations cannot be
 * read, and what the header says about the conversation on screen.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type * as ChatApiModule from '@web/data/api/chat';

const toastSpy = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast: toastSpy }));

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: {
      openChat: vi.fn(),
      messagesBefore: vi.fn(),
      // Every conversation here opens empty, and reads back the same.
      readConversation: vi.fn(async (id: string) => ({ conversation: { id }, messages: [], hasMore: false })),
      createConversation: vi.fn(),
      updateConversation: vi.fn(),
      deleteConversation: vi.fn(),
      // The Agent rail asks what each Agent is doing (#1394, inner#2250).
      agentStatus: vi.fn(async () => ({ running_ids: [], awaiting_ids: [], unread_ids: [], awaiting_read_ids: [] })),
      streamConfig: vi.fn(async () => ({ runningPollIntervalMs: 5000, syncIntervalMs: 3_000 })),
      // The conversation on screen asks where it stands (inner#1717); nothing holds it here.
      sync: vi.fn(async () => ({ pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 })),
      sendMessage: vi.fn(),
      stop: vi.fn(),
      removeQueued: vi.fn(),
      streamPath: actual.chatApi.streamPath,
    },
  };
});

import { t } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { chatApi } from '@web/data/api/chat';
import { AgentColumn } from '@web/pages/project/chrome/AgentColumn';
import { _resetForTests, useConversationRuntime } from '@web/stores/conversation-runtime';
import { resetChatLiveForTests } from '@web/stores/chat-live';
import { unexpectedTextIn } from '@web/test-utils/visible-text';

const PROJECT = 'p-1';

// The conversation on screen is synced on a timer; none carries into the next case.
afterEach(() => {
  resetChatLiveForTests();
});

/**
 * Render the column under a tooltip provider, the way the app does.
 *
 * The app has exactly one, on `App.tsx`; a test that renders a subtree has to
 * stand in for it. This is the one place a second provider is allowed.
 * @returns The render result.
 */
function renderColumn(): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <AgentColumn projectId={PROJECT} activeSpace={undefined} spaces={[]} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * A conversation row as the server sends one: the default Agent profile every
 * row carries since inner#2250, overridden by what is given.
 * @param given - The fields this row sets.
 * @param sortOrder - Its place in the rail.
 * @returns The row.
 */
function agentRow(given: { id: string; title: string | null; role?: unknown }, sortOrder = 0): Record<string, unknown> {
  return {
    avatar: { kind: 'default' },
    role: { template: 'general', prompt: 'Make two or three takes.' },
    uploadingAvatar: false,
    avatarColor: 'violet',
    sortOrder,
    ...given,
  };
}

/**
 * Answer the open call with a list and the one that is current.
 * @param given - The list as the server would give it, each row filled out by `agentRow`.
 */
function opensWith(given: Array<{ id: string; title: string | null }>): void {
  const conversations = given.map((c, i) => agentRow(c, i));
  vi.mocked(chatApi.openChat).mockResolvedValue({
    conversations,
    current: {
      conversation: conversations[0],
      messages: [],
      hasMore: false,
    },
  } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
}

describe('when the conversations cannot be read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('covers the column, header included', async () => {
    // With no list, the entries in the header have nothing to act on. Leaving
    // them reachable would be putting up buttons whose only outcome is to
    // fail again.
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();

    const scrim = await screen.findByTestId('chat-unreachable');
    const column = screen.getByTestId('agent-column');
    expect(column).toContainElement(scrim);
    expect(within(column).getByTestId('agent-col-header')).toBeInTheDocument();
  });

  it('does not greet the user as if this were a new conversation underneath', async () => {
    // 立项要修的就是这个:打不开的时候,面板长得跟「这是条新会话,说点什么吧」
    // 一模一样。蒙版是 86% 半透的,底下那句问候语会隔着一层露出来,读作「这里
    // 什么都没有」,而实情是「没读到」。
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();
    await screen.findByTestId('chat-unreachable');

    expect(screen.queryByTestId('chat-empty')).toBeNull();
  });

  it('is positioned against this column, not against the workspace', async () => {
    // 蒙版是 `absolute inset-0`,盖住谁由最近的那个定位祖先决定。这一列不定位
    // 的话,那个祖先就是包着 TopBar 和整个画布的容器 —— 一条会话打不开会把整个
    // 工作区黑掉,比它要治的那件事严重得多。jsdom 不算布局,所以判的是类名。
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();
    await screen.findByTestId('chat-unreachable');

    expect(screen.getByTestId('agent-column').className).toContain('relative');
  });

  it('takes what it covers out of the tab order', async () => {
    // 一层只挡像素的蒙版，Tab 照样走得进它底下的按钮，而其中一个按钮打开的
    // 抽屉 portal 到 body、层级在蒙版之上 —— 于是「被挡住的东西」画在蒙版上面
    // 并且完全可用。「不可操作」要成立，被盖的内容必须真的退出 tab 序。
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();
    await screen.findByTestId('chat-unreachable');

    const header = screen.getByTestId('agent-col-header');
    expect(header.closest('[inert]')).not.toBeNull();
  });

  it('gives the user one thing to do about it', async () => {
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();
    await screen.findByTestId('chat-unreachable');
    vi.mocked(chatApi.openChat).mockClear();

    await userEvent.click(screen.getByTestId('chat-reload'));

    expect(chatApi.openChat).toHaveBeenCalled();
  });

  it('says what went wrong in the language the user is reading', async () => {
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();

    const scrim = await screen.findByTestId('chat-unreachable');
    // Not the English the server would have sent: the placeholder and the
    // reason are both chosen here, where the language is known.
    expect(scrim).toHaveTextContent('Network error');
  });
});

describe('when they can', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('shows nothing over the column', async () => {
    opensWith([{ id: 'c-1', title: 'Storyboard notes' }]);
    renderColumn();

    await waitFor(() => expect(screen.getByTestId('agent-col-header')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-unreachable')).toBeNull();
  });

  it('names the conversation on screen in the header', async () => {
    opensWith([{ id: 'c-1', title: 'Storyboard notes' }]);
    renderColumn();

    await waitFor(() =>
      expect(screen.getByTestId('agent-col-header')).toHaveTextContent('Storyboard notes'),
    );
  });

  it('stands in for one that has no name yet', async () => {
    opensWith([{ id: 'c-1', title: null }]);
    renderColumn();

    await waitFor(() =>
      expect(screen.getByTestId('agent-col-header')).toHaveTextContent(t('chat.agent.untitled')),
    );
  });

  it('takes a name that reads exactly like the stand-in', async () => {
    // 会话还没名字时顶栏显示的那句话是个替身,不是它的名字。用户偏要给它取
    // 这个名,那也是一次命名 —— 拿屏幕上的字去比对,这次命名就被丢掉了,而
    // 屏幕上什么都不会变,用户看不出自己刚才做的事没算数。
    opensWith([{ id: 'c-1', title: null }]);
    vi.mocked(chatApi.updateConversation).mockResolvedValue(agentRow({ id: 'c-1', title: t('chat.agent.untitled') }) as never);
    const user = userEvent.setup();
    renderColumn();
    await waitFor(() => expect(screen.getByTestId('agent-col-header')).toBeInTheDocument());

    await user.dblClick(within(screen.getByTestId('agent-col-header')).getByTestId('title-display'));
    await user.type(await screen.findByTestId('title-input'), t('chat.agent.untitled'));
    await user.keyboard('{Enter}');

    await waitFor(() =>
      expect(chatApi.updateConversation).toHaveBeenCalledWith('c-1', PROJECT, { title: t('chat.agent.untitled') }),
    );
  });

  it('does not say how many conversations there are', async () => {
    // After paging, the rows held are not the total, and the total is not shown anyway.
    opensWith([
      { id: 'c-1', title: 'one' },
      { id: 'c-2', title: 'two' },
      { id: 'c-3', title: null },
    ]);
    renderColumn();

    const header = await screen.findByTestId('agent-col-header');
    await waitFor(() => expect(header).toHaveTextContent('one'));
    // Listing the strings the header may hold catches any count: a testid check
    // is dodged by a rename, and a digits check flags a conversation named 2026
    // while missing `(7)`. The allowed strings are the first letter drawn on the
    // default avatar (upper-cased), the name, and the role tag every Agent shows
    // (inner#2250).
    expect(unexpectedTextIn(header, ['O', 'one', t('chat.agent.role.general')])).toEqual([]);
  });
});

describe('the header while the conversation is still on its way', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('says nothing about a name it does not have yet', async () => {
    // 「未命名对话」是一句断言:这条会话没有名字。会话还没到手时说不出这句话
    // —— 它可能有名字,只是还没到。消息区在这一刻什么都不画(D6),顶栏是同一
    // 条不变量的另一半。
    vi.mocked(chatApi.openChat).mockImplementation(() => new Promise(() => {}));
    renderColumn();

    await waitFor(() => expect(screen.getByTestId('agent-col-header')).toBeInTheDocument());

    expect(screen.getByTestId('agent-col-header')).not.toHaveTextContent(t('chat.agent.untitled'));
  });
});

describe('the header when the list no longer holds the conversation on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  it('still calls it by its name', async () => {
    // 打开列表会重取第一页,而当前这条很久没用过、不在那一页里。名字是会话
    // 自己的属性,不该跟着一页列表一起消失 —— 顶栏说它「未命名」是在陈述一件
    // 假的事。
    opensWith([{ id: 'c-1', title: 'Storyboard notes' }]);
    renderColumn();
    await waitFor(() =>
      expect(screen.getByTestId('agent-col-header')).toHaveTextContent('Storyboard notes'),
    );

    act(() => {
      useConversationRuntime.setState((s) => ({
        listByProject: { ...s.listByProject, [PROJECT]: [] },
      }));
    });

    expect(screen.getByTestId('agent-col-header')).toHaveTextContent('Storyboard notes');
  });
});

describe('the create button of the new-Agent dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  /**
   * Open the new-Agent dialog from the rail's "+".
   * @param user - The user-event session.
   * @returns Its create button.
   */
  async function openCreate(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    await user.click(await screen.findByTestId('rail-new'));
    return screen.findByTestId('dialog-submit');
  }

  for (const outcome of ['succeeds', 'fails'] as const) {
    it(`reads busy while the Agent is being made, and settles after it ${outcome}`, async () => {
      opensWith([{ id: 'c-1', title: 'Storyboard notes' }]);
      let settle!: () => void;
      vi.mocked(chatApi.createConversation).mockReturnValue(
        new Promise((resolve, reject) => {
          settle =
            outcome === 'succeeds'
              ? () => resolve({ id: 'c-2', title: null, avatar: { kind: 'default' }, role: { template: 'general', prompt: '' }, uploadingAvatar: false, avatarColor: 'teal', sortOrder: -1, agentModel: { id: 'm-1', name: 'Model' } } as never)
              : () => reject(new Error('offline'));
        }),
      );
      const user = userEvent.setup();
      renderColumn();
      await waitFor(() =>
        expect(screen.getByTestId('agent-col-header')).toHaveTextContent('Storyboard notes'),
      );
      const button = await openCreate(user);
      await user.click(button);

      await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
      expect(button).toHaveAttribute('aria-disabled', 'true');
      await act(async () => {
        settle();
      });
      if (outcome === 'succeeds') await waitFor(() => expect(screen.queryByTestId('agent-dialog')).toBeNull());
      else await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'));
    });
  }

  // inner#1490: the press lives outside the column, so collapsing and
  // reopening it finds the button still waiting, and pressing it again makes
  // nothing more.
  it('keeps waiting after the column is closed and opened again', async () => {
    opensWith([{ id: 'c-1', title: 'Storyboard notes' }]);
    let settle!: () => void;
    vi.mocked(chatApi.createConversation).mockReturnValue(
      new Promise((resolve) => {
        settle = () => resolve({ id: 'c-2', title: null, avatar: { kind: 'default' }, role: { template: 'general', prompt: '' }, uploadingAvatar: false, avatarColor: 'teal', sortOrder: -1, agentModel: { id: 'm-1', name: 'Model' } } as never);
      }),
    );
    const user = userEvent.setup();
    const first = renderColumn();
    await waitFor(() =>
      expect(screen.getByTestId('agent-col-header')).toHaveTextContent('Storyboard notes'),
    );
    await user.click(await openCreate(user));
    first.unmount();

    renderColumn();
    const button = await openCreate(user);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    await user.click(button);
    expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    await act(async () => {
      settle();
    });
  });
});

describe('the Agent icon rail in the column (inner#2250)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  /**
   * A list row as `GET /chat/conversations` answers it after inner#2250 (design 7).
   * @param id - The conversation.
   * @param over - Fields that differ.
   * @returns The row.
   */
  function agentRow(id: string, over: Record<string, unknown> = {}): Record<string, unknown> & { id: string; title: string | null } {
    return {
      id,
      title: `Agent ${id}`,
      avatar: { kind: 'default' },
      role: { template: 'general', prompt: 'Make two or three takes.' },
      uploadingAvatar: false,
      avatarColor: 'violet',
      sortOrder: 0,
      ...over,
    } as Record<string, unknown> & { id: string; title: string | null };
  }

  it('sits inside the column, so collapsing the column or hiding it from a Viewer takes the rail with it', async () => {
    opensWith([agentRow('c-1')]);
    renderColumn();

    const rail = await screen.findByTestId('agent-rail');
    expect(screen.getByTestId('agent-column')).toContainElement(rail);
    // Beside the header and the chat, not inside the header.
    expect(within(screen.getByTestId('agent-col-header')).queryByTestId('agent-rail')).toBeNull();
  });

  it('takes the history and new-conversation buttons out of the header', async () => {
    opensWith([agentRow('c-1')]);
    renderColumn();
    await screen.findByTestId('agent-rail');

    expect(screen.queryByTestId('open-conversation-history')).toBeNull();
    expect(screen.queryByTestId('new-conversation')).toBeNull();
    expect(screen.queryByTestId('conversation-history-sheet')).toBeNull();
  });

  it('shows the current Agent\'s avatar and its role in the header', async () => {
    opensWith([agentRow('c-1', { role: { template: 'director', prompt: 'Lead with intent.' }, avatar: { kind: 'emoji', emoji: '🎬' } })]);
    renderColumn();

    const header = await screen.findByTestId('agent-col-header');
    await waitFor(() => {
      expect(within(header).getByTestId('agent-avatar')).toHaveAttribute('data-kind', 'emoji');
    });
    expect(within(header).getByTestId('role-tag')).toHaveTextContent(t('chat.agent.role.director'));
  });

  it('shows General as the role tag of a General Agent, since every Agent comes from a template (inner#2250)', async () => {
    opensWith([agentRow('c-1')]);
    renderColumn();
    const header = await screen.findByTestId('agent-col-header');

    await waitFor(() => {
      expect(within(header).getByTestId('role-tag')).toHaveTextContent(t('chat.agent.role.general'));
    });
  });

  it('names the template a rewritten or emptied copy came from', async () => {
    opensWith([agentRow('c-1', { role: { template: 'art_director', prompt: '' } })]);
    renderColumn();
    const header = await screen.findByTestId('agent-col-header');

    await waitFor(() => {
      expect(within(header).getByTestId('role-tag')).toHaveTextContent(t('chat.agent.role.art_director'));
    });
  });

  it('calls an unnamed Agent by the untitled-Agent name in the header', async () => {
    opensWith([agentRow('c-1', { title: null })]);
    renderColumn();

    const header = await screen.findByTestId('agent-col-header');
    await waitFor(() => {
      expect(header).toHaveTextContent(t('chat.agent.untitled'));
    });
  });

  it('is covered by the scrim with the rest of the column when the Agents cannot be read', async () => {
    vi.mocked(chatApi.openChat).mockRejectedValue(new Error('offline'));
    renderColumn();
    await screen.findByTestId('chat-unreachable');

    const rail = screen.getByTestId('agent-rail');
    expect(rail.closest('[inert]')).not.toBeNull();
  });
});

describe('the role tag in the header (inner#2250)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  /**
   * One role template as the English catalog holds it.
   * @param key - The template.
   * @returns Its text.
   */
  function englishTemplate(key: string): string {
    const file = resolve(import.meta.dirname, '../../../../../../../locales/agent-roles/en.json');
    const catalog = JSON.parse(readFileSync(file, 'utf-8')) as { chat: { agent: { roleTemplate: Record<string, string> } } };
    return catalog.chat.agent.roleTemplate[key]!;
  }

  /**
   * Open the role editor from the header's tag.
   * @param user - The user-event session.
   * @returns The editor.
   */
  async function openRoleEditor(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    const header = await screen.findByTestId('agent-col-header');
    const tag = await within(header).findByTestId('role-tag');
    expect(tag.tagName).toBe('BUTTON');
    await user.click(tag);
    return screen.findByTestId('agent-role-dialog');
  }

  it('opens the role editor on the Agent\'s own copy, with its template picked', async () => {
    const user = userEvent.setup();
    opensWith([{ id: 'c-1', title: 'Ann', role: { template: 'director', prompt: 'Direct it like a silent film.' } } as never]);
    renderColumn();

    const editor = await openRoleEditor(user);

    expect(within(editor).getByTestId('role-director')).toHaveAttribute('aria-checked', 'true');
    expect(within(editor).getByTestId('role-prompt')).toHaveValue('Direct it like a silent film.');
    expect(within(editor).getAllByRole('radio')).toHaveLength(6);
  });

  it('saves the edited copy of this Agent and closes', async () => {
    const user = userEvent.setup();
    opensWith([{ id: 'c-1', title: 'Ann', role: { template: 'director', prompt: 'Direct it.' } } as never]);
    vi.mocked(chatApi.updateConversation).mockResolvedValue(
      agentRow({ id: 'c-1', title: 'Ann', role: { template: 'director', prompt: 'Direct it. Keep it short.' } }) as never,
    );
    renderColumn();
    const editor = await openRoleEditor(user);

    await user.type(within(editor).getByTestId('role-prompt'), ' Keep it short.');
    await user.click(within(editor).getByTestId('role-save'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledWith('c-1', PROJECT, { role: { template: 'director', prompt: 'Direct it. Keep it short.' } });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('agent-role-dialog')).toBeNull();
    });
  });

  it('keeps the editor open with the draft, and says so in a toast, when the save fails', async () => {
    const user = userEvent.setup();
    opensWith([{ id: 'c-1', title: 'Ann', role: { template: 'general', prompt: 'Be brief.' } } as never]);
    vi.mocked(chatApi.updateConversation).mockRejectedValue(new Error('offline'));
    renderColumn();
    const editor = await openRoleEditor(user);

    await user.clear(within(editor).getByTestId('role-prompt'));
    await user.type(within(editor).getByTestId('role-prompt'), 'Be very brief.');
    await user.click(within(editor).getByTestId('role-save'));

    await waitFor(() => {
      expect(toastSpy.error).toHaveBeenCalled();
    });
    expect(screen.getByTestId('agent-role-dialog')).toBeInTheDocument();
    expect(within(screen.getByTestId('agent-role-dialog')).getByTestId('role-prompt')).toHaveValue('Be very brief.');
  });

  it('switches the copy to another template in the editor and saves both together', async () => {
    const user = userEvent.setup();
    opensWith([{ id: 'c-1', title: 'Ann', role: { template: 'general', prompt: 'Be brief.' } } as never]);
    vi.mocked(chatApi.updateConversation).mockResolvedValue(
      agentRow({ id: 'c-1', title: 'Ann', role: { template: 'screenwriter', prompt: englishTemplate('screenwriter') } }) as never,
    );
    renderColumn();
    const editor = await openRoleEditor(user);

    await user.click(within(editor).getByTestId('role-screenwriter'));
    await waitFor(() => {
      expect(within(editor).getByTestId('role-prompt')).toHaveValue(englishTemplate('screenwriter'));
    });
    await user.click(within(editor).getByTestId('role-save'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledWith('c-1', PROJECT, { role: { template: 'screenwriter', prompt: englishTemplate('screenwriter') } });
    });
  });
});
