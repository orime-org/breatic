// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The chat panel once the Agent reads Spaces on its own (inner#2258): the
 * composer has no chip for the current Space, and every message names the
 * current Space by id at the head of the Space list, with no content.
 */

import * as React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as ChatApiModule from '@web/data/api/chat';

vi.mock('@web/data/api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatApiModule>();
  return {
    ...actual,
    chatApi: {
      streamConfig: vi.fn(),
      openChat: vi.fn(),
      messagesBefore: vi.fn(),
      updateConversation: vi.fn(),
      deleteConversation: vi.fn(),
      listConversations: vi.fn(),
      readConversation: vi.fn(),
      createConversation: vi.fn(),
      agentStatus: vi.fn(),
      sync: vi.fn(),
      sendMessage: vi.fn(),
      stop: vi.fn(),
      removeQueued: vi.fn(),
      streamPath: actual.chatApi.streamPath,
    },
  };
});

vi.mock('@web/data/upload/transfer-body', () => ({
  bodyOrTransfer: async (_projectId: string, body: unknown) => body,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { chatApi } from '@web/data/api/chat';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { ChatPanel } from '@web/pages/project/chat/ChatPanel';
import { conversationRuntime, _resetForTests } from '@web/stores/conversation-runtime';
import { evictAllChatSessions } from '@web/stores/chat-sessions';
import { resetChatLiveForTests } from '@web/stores/chat-live';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { useUIStore } from '@web/stores/ui';
import { stubRunWire } from '@web/test-utils/chat-run-wire';

const cast: ProjectSpace = { id: 's1', name: 'Cast', type: 'canvas', createdAt: 1 };
const storyboard: ProjectSpace = { id: 's2', name: 'Storyboard', type: 'document', createdAt: 2 };
const SPACES = [cast, storyboard];

/**
 * The bodies the page sent, in order.
 * @returns Each body.
 */
function sent(): Array<Record<string, unknown>> {
  return vi.mocked(chatApi.sendMessage).mock.calls.map((call) => call[0] as Record<string, unknown>);
}

/**
 * Render the panel with an open Space.
 * @param activeSpace - The Space whose tab is active.
 * @returns The rerender function.
 */
function renderPanel(activeSpace: ProjectSpace | undefined): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ChatPanel projectName='P'
          projectId='p1'
          activeSpace={activeSpace}
          spaces={SPACES}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  _resetForTests();
  evictAllChatSessions();
  useUIStore.setState(useUIStore.getInitialState());
  window.localStorage.clear();
  stubRunWire();
  vi.mocked(chatApi.sync).mockResolvedValue({ pending: [], running: false, awaiting: false, read_advanced: false, next_sync_ms: 3000 });
  vi.mocked(chatApi.sendMessage).mockResolvedValue({ status: 'queued', pending: [], running: false });
  vi.mocked(chatApi.agentStatus).mockResolvedValue({ running_ids: [], awaiting_ids: [], unread_ids: [], awaiting_read_ids: [], offline_ids: [] });
  const current = { conversation: { id: 'c1', agentModel: { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash' } }, messages: [], hasMore: false };
  vi.mocked(chatApi.openChat).mockResolvedValue({ conversations: [{ id: 'c1' }], current } as unknown as Awaited<ReturnType<typeof chatApi.openChat>>);
  // The history read again is what the open answered with.
  vi.mocked(chatApi.readConversation).mockResolvedValue(current as unknown as Awaited<ReturnType<typeof chatApi.readConversation>>);
  vi.mocked(chatApi.streamConfig).mockResolvedValue({
    heartbeatIntervalMs: 5000,
    attachmentMaxChars: 200_000,
    attachmentMaxItems: 10, composerHistoryMaxMessages: 50,
    spaceReadMaxChars: 100_000, selectedNodesMaxItems: 100,
    spaceListMaxItems: 200,
    spaceReadTimeoutMs: 20_000,
    runningPollIntervalMs: 5000, syncIntervalMs: 3_000,
  });
});

afterEach(() => {
  resetChatLiveForTests();
  resetRunOnceForTests();
  evictAllChatSessions();
  vi.unstubAllGlobals();
});

describe('the current Space in the chat panel', () => {
  it('has no chip to turn the current Space on or off', async () => {
    renderPanel(storyboard);
    await waitFor(() => expect(chatApi.openChat).toHaveBeenCalled());

    expect(screen.queryByTestId('chat-composer-space')).toBeNull();
    expect(useUIStore.getState()).not.toHaveProperty('spaceContextEnabled');
  });

  it('sends the current Space by id at the head of the Space list, with no content', async () => {
    const user = userEvent.setup();
    renderPanel(cast);
    await waitFor(() => expect(chatApi.openChat).toHaveBeenCalled());

    conversationRuntime.setDraft('c1', 'what is on this canvas?');
    await user.click(screen.getByTestId('chat-composer-send'));

    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({
      spaces: [
        { id: 's1', name: 'Cast', kind: 'canvas' },
        { id: 's2', name: 'Storyboard', kind: 'document' },
      ],
      spaces_total: 2,
      current_space_id: 's1',
    });
    expect(sent()[0]).not.toHaveProperty('current_space');
  });
});
