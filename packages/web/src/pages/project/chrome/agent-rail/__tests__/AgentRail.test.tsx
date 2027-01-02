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
 *
 * The dialog's role part (design 5.5, 9, 10.4) is six templates (the actor,
 * inner#2322) and one text
 * box below them that always shows the role: a new Agent gets the picked
 * template's text in the interface language, which the user may change before
 * creating; an edited Agent shows its own copy. Each template keeps its own
 * draft while the dialog is open, "restore template" puts the template back
 * and is off while the box already holds it, and the box counts its
 * characters against 12000. There is no role of the user's own beside the five.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
      agentStatus: vi.fn(),
      streamConfig: vi.fn(async () => ({
        heartbeatIntervalMs: 5000, attachmentMaxChars: 200_000, attachmentMaxItems: 10, composerHistoryMaxMessages: 50, currentSpaceMaxChars: 100_000,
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

import { setLocale, t } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { expectOnNeighboursSide } from '@web/test-utils/__tests__/one-piece';
import { chatApi } from '@web/data/api/chat';
import { UploadFailedError, uploadMedia } from '@web/data/upload/media-upload';
import { AgentRail } from '@web/pages/project/chrome/agent-rail/AgentRail';
import { chatLive, resetChatLiveForTests } from '@web/stores/chat-live';
import { conversationRuntime, useConversationRuntime, _resetForTests } from '@web/stores/conversation-runtime';
import { clearRunningTurns, noteTurnRunning } from '@web/stores/running-turns';

const PROJECT = 'p-1';
const ISO = '2026-11-29T08:00:00.000Z';
const MODEL = { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' };
const IDLE_SYNC = { pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 60_000 };
const NOTHING_RUNNING = { running_ids: [], awaiting_ids: [], unread_ids: [], awaiting_read_ids: [], offline_ids: [] };

/** The role template keys, in the order the dialog shows them. */
const TEMPLATES = ['general', 'screenwriter', 'director', 'art_director', 'storyboard_artist', 'character'] as const;

/**
 * One role template as its interface language's catalog holds it.
 * @param locale - The interface language.
 * @param key - The template.
 * @returns Its text.
 */
function template(locale: string, key: (typeof TEMPLATES)[number]): string {
  const file = resolve(import.meta.dirname, '../../../../../../../../locales/agent-roles', `${locale}.json`);
  const catalog = JSON.parse(readFileSync(file, 'utf-8')) as { chat: { agent: { roleTemplate: Record<string, string> } } };
  return catalog.chat.agent.roleTemplate[key]!;
}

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
    role: { template: 'general', prompt: 'Make two or three takes.' },
    uploadingAvatar: false,
    avatarColor: 'violet',
    sortOrder,
    ...over,
  };
}

const FIVE: Row[] = [
  row('c-1', 0),
  row('c-2', 1, { role: { template: 'screenwriter', prompt: 'Lead with the page, in noir dialogue.' } }),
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
  return render(<AgentRail projectId={PROJECT} projectName='Film' />, { wrapper });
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
  vi.mocked(chatApi.agentStatus).mockResolvedValue(NOTHING_RUNNING as never);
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

  it('starts the name on the side of the role under it (inner#2466)', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();

    expectOnNeighboursSide(await hover('c-2'), 'Agent c-2');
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

/**
 * The role cards of the open dialog.
 * @returns Their radio buttons, in order.
 */
function roleRadios(): HTMLElement[] {
  return within(dialog()).getAllByRole('radio').filter((radio) => radio.dataset.testid?.startsWith('role-'));
}

describe('a local Agent (inner#2487)', () => {
  /** Two local Agents, one of them on a computer that is away, and an online one. */
  const LOCAL = [
    row('c-1', 0, { runsOn: 'local', computerId: 'm-1', computerName: 'Studio Mac' }),
    row('c-2', 1, { runsOn: 'local', computerId: 'm-2', computerName: 'Laptop' }),
    row('c-3', 2, { runsOn: 'online', computerId: null, computerName: null }),
  ];

  it('is badged, faded while its computer is away, and its tooltip says so', async () => {
    opensWith(LOCAL, 'c-3');
    vi.mocked(chatApi.agentStatus).mockResolvedValue({ ...NOTHING_RUNNING, offline_ids: ['c-2'] });
    await openRail();
    await waitFor(() => expect(within(item('c-2')!).getByTestId('local-badge')).toHaveAttribute('data-away', 'true'));
    expect(within(item('c-1')!).getByTestId('local-badge')).not.toHaveAttribute('data-away');
    expect(within(item('c-3')!).queryByTestId('local-badge')).toBeNull();
    expect(await hover('c-2')).toHaveTextContent('Local, offline');
  });

  it('has what it is doing in the same corner as any other Agent, and its badge in the corner across', async () => {
    opensWith(LOCAL, 'c-2');
    vi.mocked(chatApi.agentStatus).mockResolvedValue({ ...NOTHING_RUNNING, awaiting_ids: ['c-1', 'c-3'] });
    await openRail();
    await waitFor(() => expect(markOf('c-1')).toBe('awaiting'));
    const [local, online] = ['c-1', 'c-3'].map((id) => within(item(id)!).getByTestId('status-mark').className);
    expect(local).toBe(online);
    expect(local).toContain('-bottom-0.5');
    expect(within(item('c-1')!).getByTestId('local-badge')).toHaveClass('-bottom-0.5', 'inset-s-0');
  });
});

describe('what each Agent is doing', () => {
  it('shows running, waiting for the user and a new result, one mark each, running first', async () => {
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.agentStatus).mockResolvedValue({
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
    vi.mocked(chatApi.agentStatus).mockResolvedValue({ running_ids: [], awaiting_ids: [], unread_ids: ['c-1', 'c-2'], awaiting_read_ids: [], offline_ids: [] } as never);
    await openRail();
    await waitFor(() => {
      expect(markOf('c-2')).toBe('unread');
    });

    expect(markOf('c-1')).toBeNull();
  });

  it('shows the Agent on screen running', async () => {
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.agentStatus).mockResolvedValue({ running_ids: ['c-1'], awaiting_ids: [], unread_ids: [], awaiting_read_ids: [], offline_ids: [] } as never);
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
    vi.mocked(chatApi.agentStatus).mockResolvedValue({ running_ids: [], awaiting_ids: ['c-3'], unread_ids: [], awaiting_read_ids: [], offline_ids: [] } as never);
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
      expect(chatApi.agentStatus).toHaveBeenCalled();
    });

    const tip = await hover('c-5');

    expect(within(tip).queryByTestId('tip-status')).toBeNull();
  });

  it('drops the new-result mark of an Agent as soon as the user switches to it, before the server confirms', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.agentStatus)
      .mockResolvedValueOnce({ running_ids: [], awaiting_ids: [], unread_ids: ['c-2'], awaiting_read_ids: [], offline_ids: [] } as never)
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
      expect(chatApi.agentStatus).toHaveBeenCalledTimes(1);
    });
    vi.mocked(chatApi.sync).mockResolvedValue({ ...IDLE_SYNC, read_advanced: true } as never);

    act(() => {
      chatLive.show(PROJECT, 'c-1');
    });

    await waitFor(() => {
      expect(chatApi.agentStatus).toHaveBeenCalledTimes(2);
    });
  });

  it('does not read the statuses again on a sync that moved nothing', async () => {
    opensWith(FIVE, 'c-1');
    await openRail();
    await waitFor(() => {
      expect(chatApi.agentStatus).toHaveBeenCalledTimes(1);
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

    expect(chatApi.agentStatus).toHaveBeenCalledTimes(1);
  });
});

describe('creating an Agent', () => {
  beforeEach(() => {
    vi.mocked(chatApi.createConversation).mockImplementation(async (_projectId: string, _key: string, profile?: unknown) => {
      const p = (profile ?? {}) as { title?: string; role?: unknown; avatarEmoji?: string };
      return {
        ...row('c-new', -1, {
          title: p.title ?? null,
          role: p.role ?? { template: 'general', prompt: '' },
          avatar: p.avatarEmoji === undefined ? { kind: 'default' } : { kind: 'emoji', emoji: p.avatarEmoji },
          avatarColor: 'teal',
        }),
        agentModel: MODEL,
      } as never;
    });
  });

  /**
   * The role text box of the open dialog, once the templates have loaded.
   * @returns The box.
   */
  async function roleBox(): Promise<HTMLElement> {
    const box = await within(dialog()).findByTestId('role-prompt');
    await waitFor(() => {
      expect((box as HTMLTextAreaElement).value).toMatch(/\S/);
    });
    return box;
  }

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

  it.each([
    ['create', 'rail-new'],
    ['edit', 'rail-menu-edit'],
  ] as const)('marks the avatar in the %s dialog as changeable with a pencil on its corner and a hover cover', async (_mode, open) => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();

    if (open === 'rail-menu-edit') await openMenu(user, 'c-2');
    await user.click(screen.getByTestId(open));

    const avatar = within(dialog()).getByTestId('dialog-avatar');
    expect(within(avatar).getByTestId('dialog-avatar-edit')).toBeInTheDocument();
    // The demo's hover cover: dimmed, with the word to change it.
    expect(within(avatar).getByTestId('dialog-avatar-hover')).toHaveTextContent(t('chat.agent.avatar.change'));

    await user.click(within(avatar).getByTestId('dialog-avatar-edit'));
    expect(await screen.findByTestId('avatar-picker')).toBeInTheDocument();
  });

  it('shows the General template in the interface language in the role box as soon as the dialog opens', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    expect(await roleBox()).toHaveValue(template('en', 'general'));
  });

  it('offers the six templates, the actor last, and nothing of the user\'s own, one at a time (inner#2322)', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));

    const radios = roleRadios();
    expect(radios.map((r) => r.getAttribute('data-testid'))).toEqual([
      'role-general',
      'role-screenwriter',
      'role-director',
      'role-art_director',
      'role-storyboard_artist',
      'role-character',
    ]);
    expect(within(dialog()).queryByTestId('role-custom')).toBeNull();

    await user.click(within(dialog()).getByTestId('role-director'));
    await user.click(within(dialog()).getByTestId('role-art_director'));

    const checked = roleRadios()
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
    expect(sentProfile()).toEqual({ title: 'Lan', role: { template: 'director', prompt: template('en', 'director') } });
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
    expect(sentProfile().role).toEqual({ template: 'general', prompt: template('en', 'general') });
    await waitFor(() => {
      expect(item('c-new')).not.toBeNull();
    });
    expect(await hover('c-new')).toHaveTextContent(t('chat.agent.untitled'));
  });

  it('fills the box with each template picked, and creates the Agent with the text as the user left it', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();

    for (const key of TEMPLATES) {
      await user.click(within(dialog()).getByTestId(`role-${key}`));
      expect(box).toHaveValue(template('en', key));
    }
    await user.click(within(dialog()).getByTestId('role-director'));
    await user.type(box, ' Like Wong Kar-wai.');
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().role).toEqual({ template: 'director', prompt: `${template('en', 'director')} Like Wong Kar-wai.` });
  });

  it('keeps what the user wrote under each template while the dialog is open', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();

    await user.click(within(dialog()).getByTestId('role-screenwriter'));
    await user.clear(box);
    await user.type(box, 'Write our coffee copy.');
    await user.click(within(dialog()).getByTestId('role-art_director'));
    expect(box).toHaveValue(template('en', 'art_director'));
    await user.click(within(dialog()).getByTestId('role-screenwriter'));

    expect(box).toHaveValue('Write our coffee copy.');
  });

  it('creates an Agent whose box was emptied, with an empty text', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();

    await user.clear(box);
    expect(within(dialog()).getByTestId('dialog-submit')).toBeEnabled();
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().role).toEqual({ template: 'general', prompt: '' });
  });

  it('turns "restore template" on only once the box differs from the template, and puts the template back', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();
    const restore = within(dialog()).getByTestId('role-restore');

    expect(restore).toBeDisabled();
    await user.clear(box);
    await user.type(box, 'Be brief.');
    expect(restore).toBeEnabled();
    await user.click(restore);

    expect(box).toHaveValue(template('en', 'general'));
    expect(restore).toBeDisabled();
  });

  it('counts the box\'s characters against 12000', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();

    expect(within(dialog()).getByTestId('role-count')).toHaveTextContent(`${template('en', 'general').length} / 12000`);
    await user.clear(box);
    await user.type(box, 'Be brief.');
    expect(within(dialog()).getByTestId('role-count')).toHaveTextContent('9 / 12000');
  });

  it('shows the templates and their names in the interface language, and creates the Agent with that copy', async () => {
    setLocale('zh-CN');
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();

    expect(box).toHaveValue(template('zh-CN', 'general'));
    expect(
      roleRadios().map((r) => r.closest('label')?.textContent ?? ''),
    ).toEqual(TEMPLATES.map((key) => expect.stringContaining(t(`chat.agent.role.${key}`)) as unknown as string));
    expect(TEMPLATES.map((key) => t(`chat.agent.role.${key}`))).toEqual(['通用', '编剧', '导演', '美术', '分镜师', '演员']);
    await user.click(within(dialog()).getByTestId('role-storyboard_artist'));
    expect(box).toHaveValue(template('zh-CN', 'storyboard_artist'));
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().role).toEqual({ template: 'storyboard_artist', prompt: template('zh-CN', 'storyboard_artist') });
  });

  it('creates an actor from the sixth card with the actor template in the interface language (inner#2322)', async () => {
    const user = userEvent.setup();
    setLocale('zh-CN');
    opensWith(FIVE, 'c-1');
    await openRail();
    await user.click(screen.getByTestId('rail-new'));
    const box = await roleBox();

    await user.click(within(dialog()).getByTestId('role-character'));
    expect(box).toHaveValue(template('zh-CN', 'character'));
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(sentProfile().role).toEqual({ template: 'character', prompt: template('zh-CN', 'character') });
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
  it.each([
    ['"more" menu', 'more'],
    ['right-click menu', 'context'],
  ] as const)('sets Delete apart from the other rows in the %s', async (_label, how) => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();

    if (how === 'more') {
      await openMenu(user, 'c-2');
    } else {
      fireEvent.contextMenu(avatarButton('c-2'));
      await screen.findByRole('menu');
    }

    const rows = Array.from(screen.getByRole('menu').querySelectorAll('[role=menuitem], [role=separator]'));
    const del = rows.indexOf(screen.getByTestId('rail-menu-delete'));
    expect(del).toBeGreaterThan(0);
    expect(rows[del - 1]).toHaveAttribute('role', 'separator');
  });

  it('asks for the delete with the destructive button', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-4');

    await user.click(screen.getByTestId('rail-menu-delete'));

    expect(screen.getByTestId('delete-confirm').className).toContain('bg-status-error-bg');
  });

  it('opens the edit dialog filled with the Agent\'s name and role, and saves what changed', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.updateConversation).mockResolvedValue(
      row('c-2', 1, { title: 'Kai', role: { template: 'screenwriter', prompt: 'Lead with the page, in noir dialogue.' } }) as never,
    );
    await openRail();

    await openMenu(user, 'c-2');
    await user.click(screen.getByTestId('rail-menu-edit'));

    expect(within(dialog()).getByTestId('dialog-submit')).toHaveTextContent(t('chat.agent.dialog.save'));
    expect(within(dialog()).getByTestId('dialog-name')).toHaveValue('Agent c-2');
    expect(within(dialog()).getByTestId('role-screenwriter')).toHaveAttribute('aria-checked', 'true');
    // The Agent's own copy, not the template it came from.
    expect(within(dialog()).getByTestId('role-prompt')).toHaveValue('Lead with the page, in noir dialogue.');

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
    expect(patch.role).toBeUndefined();
    expect(chatApi.createConversation).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId('agent-dialog')).toBeNull();
    });
  });

  it('keeps the edit dialog open with what was typed when the save fails', async () => {
    const user = userEvent.setup();
    opensWith(FIVE, 'c-1');
    vi.mocked(chatApi.updateConversation).mockRejectedValue(new Error('network'));
    await openRail();
    await openMenu(user, 'c-2');
    await user.click(screen.getByTestId('rail-menu-edit'));

    await user.type(within(dialog()).getByTestId('role-prompt'), ' Keep it short.');
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('agent-dialog')).toBeInTheDocument();
    expect(within(dialog()).getByTestId('role-prompt')).toHaveValue('Lead with the page, in noir dialogue. Keep it short.');
  });

  it('offers "restore template" on an Agent whose copy is in another language, and puts the interface language\'s template back', async () => {
    setLocale('zh-CN');
    const user = userEvent.setup();
    const english = row('c-6', 5, { role: { template: 'director', prompt: template('en', 'director') } });
    opensWith([...FIVE, english], 'c-1');
    vi.mocked(chatApi.updateConversation).mockResolvedValue(row('c-6', 5, { role: { template: 'director', prompt: template('zh-CN', 'director') } }) as never);
    await openRail();
    await openMenu(user, 'c-6');
    await user.click(screen.getByTestId('rail-menu-edit'));
    const box = within(dialog()).getByTestId('role-prompt');
    expect(box).toHaveValue(template('en', 'director'));

    const restore = within(dialog()).getByTestId('role-restore');
    await waitFor(() => {
      expect(restore).toBeEnabled();
    });
    await user.click(restore);
    expect(box).toHaveValue(template('zh-CN', 'director'));
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledTimes(1);
    });
    const patch = vi.mocked(chatApi.updateConversation).mock.calls[0]![2] as unknown as Record<string, unknown>;
    expect(patch.role).toEqual({ template: 'director', prompt: template('zh-CN', 'director') });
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

  it('drops an emoji picked earlier in the edit dialog once a picture is uploaded there, so saving keeps the picture', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadMedia).mockReturnValue(new Promise(() => undefined));
    vi.mocked(chatApi.updateConversation).mockResolvedValue(row('c-2', 1, { title: 'Kai' }) as never);
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-2');
    await user.click(screen.getByTestId('rail-menu-edit'));
    await user.click(within(dialog()).getByTestId('dialog-avatar'));
    await user.click(within(screen.getByTestId('avatar-picker')).getAllByTestId('avatar-emoji')[0]!);
    expect(dialogPreview()).toHaveAttribute('data-kind', 'emoji');

    await user.click(within(dialog()).getByTestId('dialog-avatar'));
    await uploadThroughPicker(user);
    await waitFor(() => {
      expect(uploadMedia).toHaveBeenCalledTimes(1);
    });
    // The preview follows the Agent's own avatar, with the upload under way.
    expect(dialogPreview()).not.toHaveAttribute('data-kind', 'emoji');
    await user.clear(within(dialog()).getByTestId('dialog-name'));
    await user.type(within(dialog()).getByTestId('dialog-name'), 'Kai');
    await user.click(within(dialog()).getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(chatApi.updateConversation).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(chatApi.updateConversation).mock.calls[0]![2]).toEqual({ title: 'Kai' });
  });

  it('leaves a full storage to the plan prompt, the avatar kept', async () => {
    const user = userEvent.setup();
    vi.mocked(uploadMedia).mockRejectedValue(new UploadFailedError('storage'));
    opensWith(FIVE, 'c-1');
    await openRail();
    await openMenu(user, 'c-3');
    await user.click(screen.getByTestId('rail-menu-avatar'));

    await uploadThroughPicker(user);

    await waitFor(() => expect(uploadMedia).toHaveBeenCalledOnce());
    await waitFor(() => expect(within(item('c-3')!).queryByTestId('avatar-uploading')).toBeNull());
    expect(toastSpy.error).not.toHaveBeenCalled();
    expect(within(item('c-3')!).getByTestId('agent-avatar')).toHaveTextContent('🎬');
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
