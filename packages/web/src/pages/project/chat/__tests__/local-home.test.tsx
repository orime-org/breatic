// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Where a local Agent runs, as this page works it out, and what the + button does there (inner#2487). */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { localAgentApi } from '@web/data/api/local-agent';
import { useLocalHome } from '@web/pages/project/chat/local-home';
import { useAttachFiles } from '@web/pages/project/chat/use-attach-files';
import { toast } from '@web/lib/toast';
import * as attach from '@web/stores/attach-to-chat';
import { useChatAttachments, type TrayItem } from '@web/stores/chat-attachments';
import { chatWaiting } from '@web/stores/chat-waiting';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { installLocalAgents, THIS_COMPUTER, uninstallLocalAgents } from '@web/test-utils/local-agents-bridge';

const PROJECT = { userId: '', projectId: 'p1', name: 'Film' };

/** Hold a conversation of an Agent. */
function hold(profile: Record<string, unknown>): void {
  useConversationRuntime.setState({ conversations: { c1: { title: null, profile } } } as never);
}

const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;

/** Read where the Agent runs. */
const home = (): ReturnType<typeof renderHook<ReturnType<typeof useLocalHome>, unknown>> => {
  const client = new QueryClient();
  return renderHook(() => useLocalHome('p1', 'Film', 'c1'), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

let agents: ReturnType<typeof installLocalAgents>;
beforeEach(() => {
  agents = installLocalAgents();
  chatWaiting.clearAll();
});
afterEach(() => {
  uninstallLocalAgents();
  vi.restoreAllMocks();
  useConversationRuntime.setState({ conversations: {}, listByProject: {} });
});

describe('where a local Agent runs', () => {
  it('is nothing for an online Agent', () => {
    hold({ runsOn: 'online', computerId: null, computerName: null });
    expect(home().result.current).toBeNull();
  });

  it('is here, with the program, in the client on its computer', async () => {
    agents.chosen = { id: 'claude', name: 'Claude Code' };
    hold({ runsOn: 'local', computerId: THIS_COMPUTER.id, computerName: THIS_COMPUTER.name });
    const { result } = home();
    await waitFor(() => expect(result.current).toMatchObject({ here: true, elsewhereFrom: undefined, program: { name: 'Claude Code' } }));
  });

  it('is elsewhere in the client on another computer, which it can move to', async () => {
    hold({ runsOn: 'local', computerId: 'other', computerName: 'Studio Mac' });
    const { result } = home();
    await waitFor(() => expect(result.current).toMatchObject({ here: false, computerName: 'Studio Mac', elsewhereFrom: THIS_COMPUTER, program: undefined }));
  });

  it('is elsewhere in a browser, with nowhere to move it', () => {
    uninstallLocalAgents();
    hold({ runsOn: 'local', computerId: THIS_COMPUTER.id, computerName: THIS_COMPUTER.name });
    expect(home().result.current).toMatchObject({ here: false, elsewhereFrom: undefined, online: undefined });
  });

  it('follows the last sync when another page moved it', async () => {
    hold({ runsOn: 'local', computerId: 'other', computerName: 'Studio Mac' });
    chatWaiting.fromSync('c1', { pending: [], awaiting: false, blocked: false, ownKey: null, capNote: null, computer: { ...THIS_COMPUTER, online: true } });
    const { result } = home();
    await waitFor(() => expect(result.current).toMatchObject({ here: true, computerName: THIS_COMPUTER.name, online: true }));
  });
});

describe('moving it', () => {
  it('shows the new computer once the server has it', async () => {
    hold({ runsOn: 'local', computerId: 'other', computerName: 'Studio Mac' });
    const move = vi.spyOn(localAgentApi, 'moveTo').mockResolvedValue({});
    expect(await conversationRuntime.moveToComputer('p1', 'c1', THIS_COMPUTER)).toBe(true);
    expect(move).toHaveBeenCalledWith('c1', THIS_COMPUTER);
    expect(useConversationRuntime.getState().conversations.c1?.profile).toMatchObject({ computerId: THIS_COMPUTER.id, computerName: THIS_COMPUTER.name });
  });

  it('leaves it where it is when the server refuses', async () => {
    hold({ runsOn: 'local', computerId: 'other', computerName: 'Studio Mac' });
    vi.spyOn(localAgentApi, 'moveTo').mockRejectedValue(new Error('busy'));
    expect(await conversationRuntime.moveToComputer('p1', 'c1', THIS_COMPUTER)).toBe(false);
    expect(useConversationRuntime.getState().conversations.c1?.profile).toMatchObject({ computerId: 'other' });
  });
});

describe('files for an Agent that runs here', () => {
  const file = new File(['x'], 'cut.psd', { type: 'image/vnd.adobe.photoshop' });
  /** What is above the box. */
  const tray = (): readonly TrayItem[] => useChatAttachments.getState().byConversation.c1 ?? [];
  beforeEach(() => {
    vi.spyOn(attach, 'openTray').mockResolvedValue({ conversationId: 'c1', limits: { maxItems: 5, maxChars: 10_000 } });
    useChatAttachments.setState({ byConversation: {} });
  });

  it('go into the project folder whatever they are, and are named from there', async () => {
    agents.folder = { path: '/Users/me/Film', shown: '~/Film', missing: false, made: true };
    vi.mocked(agents.bridge.giveFiles).mockResolvedValue(['/Users/me/Film/assets/originals/cut-1a2b.psd']);
    const { result } = renderHook(() => useAttachFiles('p1', PROJECT), { wrapper });
    expect(result.current.accept).toBe('');
    act(() => result.current.attach([file]));
    await waitFor(() => expect(tray()).toMatchObject([{ name: 'cut.psd', status: 'ready', chip: { data_snapshot: { file: 'assets/originals/cut-1a2b.psd' } } }]));
  });

  it('are taken out again when they could not be copied', async () => {
    vi.mocked(agents.bridge.giveFiles).mockRejectedValue(new Error('disk full'));
    const { result } = renderHook(() => useAttachFiles('p1', PROJECT), { wrapper });
    act(() => result.current.attach([file]));
    await waitFor(() => expect(agents.bridge.giveFiles).toHaveBeenCalled());
    await waitFor(() => expect(tray()).toEqual([]));
  });

  it('say that the folder is missing when that is why', async () => {
    const said = vi.spyOn(toast, 'error');
    agents.folder = { path: '/Users/me/Film', shown: '~/Film', missing: true, made: true };
    vi.mocked(agents.bridge.giveFiles).mockRejectedValue(new Error('the project folder is missing'));
    const { result } = renderHook(() => useAttachFiles('p1', PROJECT), { wrapper });
    act(() => result.current.attach([file]));
    await waitFor(() => expect(said).toHaveBeenCalledWith('The project folder is not there. It may have been moved or deleted.'));
  });
});
