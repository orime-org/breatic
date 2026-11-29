// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent icon rail on the left of the Agent column (inner#2250).
 *
 * One avatar per Agent (one conversation), "+" at the top. Clicking an avatar
 * switches to it; hovering shows its name and what it is doing; a mark on the
 * avatar says whether it is running, waiting for the user, or has a result the
 * user has not seen. The "+" and the avatar menu open the same dialog, for
 * creating and for editing; the menu also changes the avatar and deletes.
 *
 * The rail reads everything from the conversation runtime and the running
 * query, so it is rendered here with nothing but its Project id. The API layer
 * is mocked at `data/api/chat.ts` in the shapes of design section 7.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import type * as ChatApiModule from '@web/data/api/chat';
import type * as MediaUploadModule from '@web/data/upload/media-upload';

const toastSpy = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast: toastSpy }));

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: {
      openChat: vi.fn(),
      messagesBefore: vi.fn(),
      readConversation: vi.fn(),
      listConversations: vi.fn(),
      createConversation: vi.fn(),
      renameConversation: vi.fn(),
      updateConversation: vi.fn(),
      moveConversation: vi.fn(),
      deleteConversation: vi.fn(),
      running: vi.fn(),
      streamConfig: vi.fn(async () => ({
        heartbeatIntervalMs: 5000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, currentSpaceMaxChars: 100_000,
        spaceListMaxItems: 200, spaceReadTimeoutMs: 10_000, runningPollIntervalMs: 60_000, syncIntervalMs: 60_000,
      })),
      sync: vi.fn(),
      sendMessage: vi.fn(),
      stop: vi.fn(),
      removeQueued: vi.fn(),
      streamPath: actual.chatApi.streamPath,
    },
  };
});

vi.mock('@web/data/upload/media-upload', async (importOriginal) => {
  const actual = await importOriginal<typeof MediaUploadModule>();
  return { ...actual, uploadMedia: vi.fn() };
});

// The crop dialog's own behaviour has its own tests; here it only has to hand
// back a square picture when confirmed.
vi.mock('@web/pages/studio/container/dialogs/ImageCropDialog', () => ({
  ImageCropDialog: ({ file, onConfirm }: { file: File | null; onConfirm: (blob: Blob) => void }) =>
    file === null ? null : (
      <div data-testid='crop-dialog'>
        <button type='button' data-testid='crop-confirm' onClick={() => onConfirm(new Blob(['png'], { type: 'image/png' }))}>
          confirm
        </button>
      </div>
    ),
}));

import { t } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { chatApi } from '@web/data/api/chat';
import { UploadFailedError, uploadMedia } from '@web/data/upload/media-upload';
import { AgentRail } from '@web/pages/project/chrome/agent-rail/AgentRail';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { conversationRuntime, useConversationRuntime, _resetForTests } from '@web/stores/conversation-runtime';
import { clearRunningTurns, noteTurnRunning } from '@web/stores/running-turns';

const PROJECT = 'p-1';
const ISO = '2026-11-29T08:00:00.000Z';
const MODEL = { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash' };
const IDLE_SYNC = { pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 60_000 };
const NOTHING_RUNNING = { running_ids: [], awaiting_ids: [], unread_ids: [] };

/** A list row as `GET /chat/conversations` answers it after inner#2250 (design 7). */
type Row = Record<string, unknown> & { id: string };

/**
 * One row of the list.
 * @param id - The conversation.
 * @param sortOrder - Its place in the rail.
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
    role: { kind: 'general' },
    uploadingAvatar: false,
    avatarColor: 'violet',
    sortOrder,
    ...over,
  };
}

const FIVE: Row[] = [
  row('c-1', 0),
  row('c-2', 1, { role: { kind: 'preset', key: 'screenwriter' } }),
  row('c-3', 2, { avatar: { kind: 'emoji', emoji: '🎬' } }),
  row('c-4', 3, { title: null }),
  row('c-5', 4),
];

/**
 * Answer `/chat/open` with these rows, landing on one.
 * @param rows - The first page, in sort order.
 * @param currentId - The Agent it lands on.
 * @param hasMore - Whether the list goes on past this page.
 */
function opensWith(rows: Row[], currentId: string, hasMore = false): void {
  const current = rows.find((r) => r.id === currentId) ?? row(currentId, 99);
  vi.mocked(chatApi.openChat).mockResolvedValue({
    conversations: rows,
    hasMoreConversations: hasMore,
    current: { conversation: { ...current, agentModel: MODEL }, messages: [], hasMore: false },
  } as never);
}

/**
 * Render the rail the way the app does, under one query client and the one
 * tooltip provider.
 * @returns The render result.
 */
function renderRail(): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
    </QueryClientProvider>
  );
  return render(<AgentRail projectId={PROJECT} />, { wrapper });
}

/** Render the rail and open this Project's chat. */
async function openRail(): Promise<void> {
  renderRail();
  await act(async () => {
    await conversationRuntime.ensureLoaded(PROJECT);
  });
}

/**
 * One Agent's row in the rail.
 * @param id - The conversation.
 * @returns Its row, or null when the rail does not show it.
 */
function item(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="rail-item"][data-id="${id}"]`);
}

/**
 * The avatar button of one Agent.
 * @param id - The conversation.
 * @returns The button.
 */
function avatarButton(id: string): HTMLElement {
  return within(item(id)!).getByTestId('rail-avatar');
}

/** The rail, top to bottom. */
function railOrder(): string[] {
  return screen.queryAllByTestId('rail-item').map((el) => el.dataset.id ?? '');
}

/**
 * The status mark one Agent shows.
 * @param id - The conversation.
 * @returns `running`, `awaiting`, `unread`, or null for none.
 */
function markOf(id: string): string | null {
  return within(item(id)!).queryByTestId('status-mark')?.getAttribute('data-mark') ?? null;
}

/**
 * Point at an Agent until its tooltip opens.
 * @param id - The conversation.
 * @returns The tooltip.
 */
async function hover(id: string): Promise<HTMLElement> {
  fireEvent.pointerMove(avatarButton(id), { pointerType: 'mouse' });
  return screen.findByRole('tooltip');
}

/**
 * Open one Agent's menu by its "more" button.
 * @param user - The user-event session.
 * @param id - The conversation.
 */
async function openMenu(user: ReturnType<typeof userEvent.setup>, id: string): Promise<void> {
  await user.click(within(item(id)!).getByTestId('rail-more'));
  await screen.findByRole('menu');
}

/** The open create or edit dialog. */
function dialog(): HTMLElement {
  return screen.getByTestId('agent-dialog');
}

/** The avatar the dialog previews. */
function dialogPreview(): HTMLElement {
  return within(within(dialog()).getByTestId('dialog-avatar')).getByTestId('agent-avatar');
}

/**
 * The emoji the open picker offers.
 * @returns Each emoji, in grid order.
 */
function pickerEmojis(): string[] {
  return within(screen.getByTestId('avatar-picker'))
    .getAllByTestId('avatar-emoji')
    .map((el) => el.getAttribute('data-emoji') ?? '');
}

/**
 * Choose a picture through the picker and confirm the crop.
 * @param user - The user-event session.
 */
async function uploadThroughPicker(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(within(screen.getByTestId('avatar-picker')).getByTestId('avatar-upload'));
  const input = await screen.findByTestId('avatar-file-input');
  await user.upload(input, new File(['raw'], 'face.png', { type: 'image/png' }));
  await user.click(await screen.findByTestId('crop-confirm'));
}

/** What `URL.createObjectURL` was before a case replaced it. */
let createObjectUrl: PropertyDescriptor | undefined;
let revokeObjectUrl: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  _resetForTests();
  clearRunningTurns();
  vi.mocked(chatApi.running).mockResolvedValue(NOTHING_RUNNING as never);
  vi.mocked(chatApi.sync).mockResolvedValue(IDLE_SYNC as never);
  vi.mocked(chatApi.readConversation).mockImplementation(async (id: string) => ({
    conversation: { ...row(id, 0), agentModel: MODEL },
    messages: [],
    hasMore: false,
  }) as never);
  // A picture held in the create dialog is previewed from an object URL,
  // which jsdom does not have.
  createObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  revokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: vi.fn(() => 'blob:preview') });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() });
});

afterEach(() => {
  resetChatLiveForTests();
  clearRunningTurns();
  if (createObjectUrl) Object.defineProperty(URL, 'createObjectURL', createObjectUrl);
  else delete (URL as unknown as Record<string, unknown>).createObjectURL;
  if (revokeObjectUrl) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectUrl);
  else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
});

describe('the rail', () => {
  it('shows three round placeholders while the Agents are on their way', () => {
    vi.mocked(chatApi.openChat).mockReturnValue(new Promise(() => {}));
    renderRail();
    void conversationRuntime.ensureLoaded(PROJECT);

    expect(screen.getAllByTestId('rail-skeleton')).toHaveLength(3);
    expect(screen.queryAllByTestId('rail-item')).toHaveLength(0);
  });

  it('puts "+" at the top, above one avatar per Agent in the order the store holds', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();

    expect(railOrder()).toEqual(['c-1', 'c-2', 'c-3', 'c-4', 'c-5']);
    const plus = within(screen.getByTestId('agent-rail')).getByTestId('rail-new');
    // Before the first avatar in document order.
    expect(plus.compareDocumentPosition(item('c-1')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryAllByTestId('rail-skeleton')).toHaveLength(0);
  });

  it('follows the store when the order changes', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();

    act(() => {
      useConversationRuntime.setState((s) => ({
        listByProject: { ...s.listByProject, [PROJECT]: [...(s.listByProject[PROJECT] ?? [])].reverse() },
      }));
    });

    expect(railOrder()).toEqual(['c-5', 'c-4', 'c-3', 'c-2', 'c-1']);
  });

  it('marks the Agent on screen as selected, and only that one', async () => {
    opensWith(FIVE, 'c-2');
    await openRail();

    expect(item('c-2')).toHaveAttribute('data-selected', 'true');
    for (const id of ['c-1', 'c-3', 'c-4', 'c-5']) expect(item(id)).not.toHaveAttribute('data-selected', 'true');
  });

  it('switches to an Agent when its avatar is clicked', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();

    await user.click(avatarButton('c-3'));

    await waitFor(() => {
      expect(useConversationRuntime.getState().currentByProject[PROJECT]).toBe('c-3');
    });
    expect(chatApi.readConversation).toHaveBeenCalledWith('c-3');
    await waitFor(() => {
      expect(item('c-3')).toHaveAttribute('data-selected', 'true');
    });
    expect(item('c-1')).not.toHaveAttribute('data-selected', 'true');
  });

  it('shows the name on hover', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();

    const tip = await hover('c-2');

    expect(tip).toHaveTextContent('Agent c-2');
    expect(tip).toHaveTextContent(t('chat.agent.role.screenwriter'));
  });

  it('calls an Agent with no name by the untitled name on hover', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();

    const tip = await hover('c-4');

    expect(tip).toHaveTextContent(t('chat.agent.untitled'));
  });

  it('keeps loading pages until the Agent on screen is in the rail', async () => {
    // The current Agent is the most recently used, which can be far down a
    // rail the user arranged by hand (design 7, POST /chat/open).
    opensWith([row('c-1', 0), row('c-2', 1)], 'c-9', true);
    vi.mocked(chatApi.listConversations)
      .mockResolvedValueOnce({ conversations: [row('c-3', 2), row('c-4', 3)], hasMore: true } as never)
      .mockResolvedValueOnce({ conversations: [row('c-9', 4)], hasMore: true } as never)
      .mockResolvedValue({ conversations: [row('c-10', 5)], hasMore: false } as never);
    await openRail();

    await waitFor(() => {
      expect(item('c-9')).not.toBeNull();
    });
    expect(item('c-9')).toHaveAttribute('data-selected', 'true');
    expect(railOrder()).toEqual(['c-1', 'c-2', 'c-3', 'c-4', 'c-9']);
    // It stops once the Agent is there: the next page is the user's to scroll to.
    expect(chatApi.listConversations).toHaveBeenCalledTimes(2);
  });
});

describe('what each Agent is doing', () => {
  it('shows running, waiting for the user and a new result, one mark each, running first', async () => {
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.running).mockResolvedValue({
      running_ids: ['c-2'],
      awaiting_ids: ['c-2', 'c-3'],
      unread_ids: ['c-2', 'c-3', 'c-4'],
    } as never);
    await openRail();

    await waitFor(() => {
      expect(markOf('c-2')).toBe('running');
    });
    expect(markOf('c-3')).toBe('awaiting');
    expect(markOf('c-4')).toBe('unread');
    // Idle shows nothing.
    expect(markOf('c-5')).toBeNull();
    // One mark per avatar, whatever overlaps.
    expect(within(item('c-2')!).getAllByTestId('status-mark')).toHaveLength(1);
  });

  it('marks the Agent on screen too, except for a new result, which it is showing', async () => {
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.running).mockResolvedValue({ running_ids: [], awaiting_ids: [], unread_ids: ['c-1', 'c-2'] } as never);
    await openRail();
    await waitFor(() => {
      expect(markOf('c-2')).toBe('unread');
    });

    expect(markOf('c-1')).toBeNull();
  });

  it('shows the Agent on screen running', async () => {
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.running).mockResolvedValue({ running_ids: ['c-1'], awaiting_ids: [], unread_ids: [] } as never);
    await openRail();

    await waitFor(() => {
      expect(markOf('c-1')).toBe('running');
    });
  });

  it('shows a turn this page started as running before the server says so', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();
    expect(markOf('c-5')).toBeNull();

    act(() => {
      noteTurnRunning('c-5');
    });

    expect(markOf('c-5')).toBe('running');
  });

  it('says what an Agent is doing in its tooltip', async () => {
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.running).mockResolvedValue({ running_ids: [], awaiting_ids: ['c-3'], unread_ids: [] } as never);
    await openRail();
    await waitFor(() => {
      expect(markOf('c-3')).toBe('awaiting');
    });

    const tip = await hover('c-3');

    expect(within(tip).getByTestId('tip-status')).toHaveTextContent(t('chat.agent.status.awaiting'));
  });

  it('says nothing about status in the tooltip of an idle Agent', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();
    await waitFor(() => {
      expect(chatApi.running).toHaveBeenCalled();
    });

    const tip = await hover('c-5');

    expect(within(tip).queryByTestId('tip-status')).toBeNull();
  });

  it('drops the new-result mark of an Agent as soon as the user switches to it, before the server confirms', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.running)
      .mockResolvedValueOnce({ running_ids: [], awaiting_ids: [], unread_ids: ['c-2'] } as never)
      // Any later read is still out: only this page's own knowledge can drop the mark.
      .mockReturnValue(new Promise(() => {}));
    await openRail();
    await waitFor(() => {
      expect(markOf('c-2')).toBe('unread');
    });

    await user.click(avatarButton('c-2'));
    await waitFor(() => {
      expect(item('c-2')).toHaveAttribute('data-selected', 'true');
    });
    await user.click(avatarButton('c-1'));
    await waitFor(() => {
      expect(item('c-1')).toHaveAttribute('data-selected', 'true');
    });

    expect(markOf('c-2')).toBeNull();
  });

  it('reads the statuses again when a sync says it moved the read mark', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();
    await waitFor(() => {
      expect(chatApi.running).toHaveBeenCalledTimes(1);
    });
    vi.mocked(chatApi.sync).mockResolvedValue({ ...IDLE_SYNC, read_advanced: true } as never);

    act(() => {
      chatLive.show(PROJECT, 'c-1');
    });

    await waitFor(() => {
      expect(chatApi.running).toHaveBeenCalledTimes(2);
    });
  });

  it('does not read the statuses again on a sync that moved nothing', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();
    await waitFor(() => {
      expect(chatApi.running).toHaveBeenCalledTimes(1);
    });

    act(() => {
      chatLive.show(PROJECT, 'c-1');
    });
    await waitFor(() => {
      expect(chatApi.sync).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(chatApi.running).toHaveBeenCalledTimes(1);
  });
});

describe('creating an Agent', () => {
  beforeEach(() => {
    vi.mocked(chatApi.createConversation).mockImplementation(async (_projectId: string, _key: string, profile?: unknown) => {
      const p = (profile ?? {}) as { title?: string; role?: unknown; avatarEmoji?: string };
      return {
        ...row('c-new', -1, {
          title: p.title ?? null,
          role: p.role ?? { kind: 'general' },
          avatar: p.avatarEmoji === undefined ? { kind: 'default' } : { kind: 'emoji', emoji: p.avatarEmoji },
          avatarColor: 'teal',
        }),
        agentModel: MODEL,
      } as never;
    });
  });

  /**
   * The profile the create request carried.
   * @returns Its third argument.
   */
  function sentProfile(): Record<string, unknown> {
    return vi.mocked(chatApi.createConversation).mock.calls[0]![2] as unknown as Record<string, unknown>;
  }

  it('opens the create dialog from "+", with General chosen and nothing named', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();

    await user.click(screen.getByTestId('rail-new'));

    expect(dialog()).toBeInTheDocument();
    expect(within(dialog()).getByTestId('dialog-submit')).toHaveTextContent(t('chat.agent.dialog.create'));
    expect(within(dialog()).getByTestId('dialog-name')).toHaveValue('');
    expect(within(dialog()).getByTestId('role-general')).toHaveAttribute('aria-checked', 'true');
    expect(chatApi.createConversation).not.toHaveBeenCalled();
  });

  it('offers General, the four preset roles and a role of the user\'s own, one at a time', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    const radios = within(dialog()).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('data-testid'))).toEqual([
      'role-general',
      'role-screenwriter',
      'role-director',
      'role-art_director',
      'role-storyboard_artist',
      'role-custom',
    ]);

    await user.click(within(dialog()).getByTestId('role-director'));
    await user.click(within(dialog()).getByTestId('role-art_director'));

    const checked = within(dialog())
      .getAllByRole('radio')
      .filter((r) => r.getAttribute('aria-checked') === 'true')
      .map((r) => r.getAttribute('data-testid'));
    expect(checked).toEqual(['role-art_director']);
  });

  it('creates the Agent with its name and preset role, puts it at the top and switches to it', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    await user.type(within(dialog()).getByTestId('dialog-name'), 'Lan');
    await user.click(within(dialog()).getByTestId('role-director'));
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(chatApi.createConversation).mock.calls[0]![0]).toBe(PROJECT);
    expect(sentProfile()).toEqual({ title: 'Lan', role: { kind: 'preset', key: 'director' } });
    await waitFor(() => {
      expect(screen.queryByTestId('agent-dialog')).toBeNull();
    });
    expect(railOrder()[0]).toBe('c-new');
    expect(item('c-new')).toHaveAttribute('data-selected', 'true');
  });

  it('leaves the name out when the user left it empty, so the first message names the Agent', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().title).toBeUndefined();
    expect(sentProfile().role).toEqual({ kind: 'general' });
    await waitFor(() => {
      expect(item('c-new')).not.toBeNull();
    });
    expect(await hover('c-new')).toHaveTextContent(t('chat.agent.untitled'));
  });

  it('needs the user\'s own words before a role of their own can be created', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    expect(within(dialog()).queryByTestId('role-prompt')).toBeNull();
    await user.click(within(dialog()).getByTestId('role-custom'));
    expect(within(dialog()).getByTestId('dialog-submit')).toBeDisabled();

    await user.type(within(dialog()).getByTestId('role-prompt'), 'You write our coffee copy.');
    expect(within(dialog()).getByTestId('dialog-submit')).toBeEnabled();
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().role).toEqual({ kind: 'custom', prompt: 'You write our coffee copy.' });
  });

  it('creates the Agent with the emoji picked for it', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    await user.click(within(dialog()).getByTestId('dialog-avatar'));
    const offered = pickerEmojis();
    expect(offered.length).toBeGreaterThan(1);
    await user.click(within(screen.getByTestId('avatar-picker')).getAllByTestId('avatar-emoji')[1]!);

    expect(dialogPreview()).toHaveAttribute('data-kind', 'emoji');
    expect(dialogPreview()).toHaveTextContent(offered[1]!);
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().avatarEmoji).toBe(offered[1]);
  });

  it('gives a different emoji from the grid each time "random" is pressed', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    await user.click(within(dialog()).getByTestId('dialog-avatar'));
    const offered = pickerEmojis();

    await user.click(within(screen.getByTestId('avatar-picker')).getByTestId('avatar-random'));
    const first = dialogPreview().textContent ?? '';
    await user.click(within(screen.getByTestId('avatar-picker')).getByTestId('avatar-random'));
    const second = dialogPreview().textContent ?? '';

    expect(dialogPreview()).toHaveAttribute('data-kind', 'emoji');
    expect(offered).toContain(first);
    expect(offered).toContain(second);
    expect(second).not.toBe(first);
  });

  it('goes back to the default avatar, and sends no emoji, when "reset" is pressed', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    await user.click(within(dialog()).getByTestId('dialog-avatar'));
    await user.click(within(screen.getByTestId('avatar-picker')).getAllByTestId('avatar-emoji')[0]!);
    if (screen.queryByTestId('avatar-picker') === null) await user.click(within(dialog()).getByTestId('dialog-avatar'));

    await user.click(within(screen.getByTestId('avatar-picker')).getByTestId('avatar-reset'));

    // No name yet, so the default is the generic Agent icon.
    expect(dialogPreview()).toHaveAttribute('data-kind', 'generic');
    await user.click(within(dialog()).getByTestId('dialog-submit'));
    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().avatarEmoji).toBeUndefined();
  });

  it('holds a picture chosen in the dialog and uploads it right after the Agent is created', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    await user.click(within(dialog()).getByTestId('dialog-avatar'));

    await uploadThroughPicker(user);

    // Held on the page, not uploaded: there is no conversation to name yet.
    expect(dialogPreview()).toHaveAttribute('data-kind', 'image');
    expect(uploadMedia).not.toHaveBeenCalled();

    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(uploadMedia).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(uploadMedia).mock.calls[0]![1]).toMatchObject({
      projectId: PROJECT,
      conversationId: 'c-new',
      purpose: 'conversation_avatar',
    });
    expect(vi.mocked(chatApi.createConversation).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(uploadMedia).mock.invocationCallOrder[0]!,
    );
  });
});

describe('the Agent menu', () => {
  it('opens the edit dialog filled with the Agent\'s name and role, and saves what changed', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.updateConversation).mockResolvedValue(row('c-2', 1, { title: 'Kai', role: { kind: 'preset', key: 'screenwriter' } }) as never);
    await openRail();

    await openMenu(user, 'c-2');
    await user.click(screen.getByTestId('rail-menu-edit'));

    expect(within(dialog()).getByTestId('dialog-submit')).toHaveTextContent(t('chat.agent.dialog.save'));
    expect(within(dialog()).getByTestId('dialog-name')).toHaveValue('Agent c-2');
    expect(within(dialog()).getByTestId('role-screenwriter')).toHaveAttribute('aria-checked', 'true');

    await user.clear(within(dialog()).getByTestId('dialog-name'));
    await user.type(within(dialog()).getByTestId('dialog-name'), 'Kai');
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledTimes(1);
    });
    const [id, projectId, patch] = vi.mocked(chatApi.updateConversation).mock.calls[0]! as unknown as [string, string, Record<string, unknown>];
    expect(id).toBe('c-2');
    expect(projectId).toBe(PROJECT);
    expect(patch.title).toBe('Kai');
    expect(chatApi.createConversation).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId('agent-dialog')).toBeNull();
    });
  });

  it('changes the avatar to a picked emoji at once', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-2');
    await user.click(screen.getByTestId('rail-menu-avatar'));
    const offered = pickerEmojis();
    vi.mocked(chatApi.updateConversation).mockResolvedValue(row('c-2', 1, { avatar: { kind: 'emoji', emoji: offered[2] } }) as never);

    await user.click(within(screen.getByTestId('avatar-picker')).getAllByTestId('avatar-emoji')[2]!);

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledWith('c-2', PROJECT, { avatarEmoji: offered[2] });
    });
    await waitFor(() => {
      expect(within(item('c-2')!).getByTestId('agent-avatar')).toHaveAttribute('data-kind', 'emoji');
    });
  });

  it('puts the default avatar back by sending a null emoji', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.updateConversation).mockResolvedValue(row('c-3', 2) as never);
    await openRail();
    await openMenu(user, 'c-3');
    await user.click(screen.getByTestId('rail-menu-avatar'));

    await user.click(within(screen.getByTestId('avatar-picker')).getByTestId('avatar-reset'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledWith('c-3', PROJECT, { avatarEmoji: null });
    });
  });

  it('uploads a cropped picture for that Agent straight away', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadMedia).mockResolvedValue(undefined as never);
    vi.mocked(chatApi.listConversations).mockResolvedValue({ conversations: FIVE, hasMore: false } as never);
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-2');
    await user.click(screen.getByTestId('rail-menu-avatar'));

    await uploadThroughPicker(user);

    await waitFor(() => {
      expect(uploadMedia).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(uploadMedia).mock.calls[0]![1]).toMatchObject({
      projectId: PROJECT,
      conversationId: 'c-2',
      purpose: 'conversation_avatar',
    });
  });

  it('keeps the avatar and says so in a toast when the upload fails', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadMedia).mockRejectedValue(new UploadFailedError('upload'));
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-3');
    await user.click(screen.getByTestId('rail-menu-avatar'));

    await uploadThroughPicker(user);

    await waitFor(() => {
      expect(toastSpy.error).toHaveBeenCalledTimes(1);
    });
    const shown = within(item('c-3')!).getByTestId('agent-avatar');
    expect(shown).toHaveAttribute('data-kind', 'emoji');
    expect(shown).toHaveTextContent('🎬');
    expect(within(item('c-3')!).queryByTestId('avatar-uploading')).toBeNull();
  });

  it('deletes an Agent only after the user confirms', async () => {
    const user = userEvent.setup();
    vi.mocked(chatApi.deleteConversation).mockResolvedValue(undefined);
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-4');

    await user.click(screen.getByTestId('rail-menu-delete'));

    expect(screen.getByTestId('delete-dialog')).toBeInTheDocument();
    expect(chatApi.deleteConversation).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('delete-confirm'));

    await waitFor(() => {
      expect(chatApi.deleteConversation).toHaveBeenCalledWith('c-4');
    });
    await waitFor(() => {
      expect(item('c-4')).toBeNull();
    });
    expect(railOrder()).toEqual(['c-1', 'c-2', 'c-3', 'c-5']);
  });
});
