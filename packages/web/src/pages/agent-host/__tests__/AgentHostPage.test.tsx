// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The hidden page from a mount to a finished run (inner#2487): it tells the
 * server this computer is there, takes the work, puts the attached files into
 * the Project's folder, starts the program with the page's tools beside the
 * server's, and lets the run's documents go when it is over.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalAgentEvent, LocalRunEvent } from '@breatic/shared';

const release = vi.hoisted(() => vi.fn());
vi.mock('@web/pages/agent-host/space-hold', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  holdSpaces: vi.fn(() => ({ open: vi.fn(), saved: vi.fn(), release })),
}));

import { chatApi } from '@web/data/api/chat';
import { localAgentApi } from '@web/data/api/local-agent';
import AgentHostPage, { takeFile } from '@web/pages/agent-host/AgentHostPage';
import { holdSpaces } from '@web/pages/agent-host/space-hold';
import { useCurrentUserStore } from '@web/stores/current-user';

let tell: (event: LocalAgentEvent) => void;
let did: (runId: string, event: LocalRunEvent) => void;
const agentHost = {
  ready: vi.fn(async () => undefined), start: vi.fn(async () => ({ hears: false })), say: vi.fn(), stop: vi.fn(async () => undefined), answer: vi.fn(), toolResult: vi.fn(async () => undefined),
  giveBytes: vi.fn(async (_project: unknown, file: { last: boolean }) => (file.last ? 'assets/originals/a.txt' : null)), fillFileInput: vi.fn(),
  onEvent: vi.fn((listener: typeof did) => { did = listener; return () => undefined; }),
};
const localAgents = { computer: async () => ({ id: 'pc', name: 'Desk' }), chosen: async () => ({ id: 'claude', name: 'Claude Code' }), onChanged: () => () => undefined };

/** Open the page. */
function open(): void {
  render(<QueryClientProvider client={new QueryClient()}><AgentHostPage /></QueryClientProvider>);
}

beforeEach(() => {
  useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(chatApi, 'streamConfig').mockResolvedValue({ heartbeatIntervalMs: 1000, spaceReadMaxChars: 1000, spaceReadTimeoutMs: 1000 } as never);
  vi.spyOn(localAgentApi, 'listen').mockImplementation((client, onEvent) => new Promise((resolve) => {
    tell = onEvent;
    client.signal.addEventListener('abort', () => resolve());
  }));
  vi.spyOn(localAgentApi, 'take').mockResolvedValue({
    status: 'start', runId: 'r1', projectName: 'Film', turnIndex: 0, instructions: 'you are', tools: [{ name: 'get_skill', description: 'd', inputSchema: {} }],
    messages: [{ id: 'm1', text: 'look at this', files: [{ name: 'a.txt', url: 'https://cdn.test/a.txt' }] }],
  });
  vi.spyOn(localAgentApi, 'sendFrames').mockResolvedValue({ stop: false, answers: [], messages: 0 } as never);
  vi.spyOn(localAgentApi, 'finish').mockResolvedValue(undefined as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('hello')));
});

afterEach(() => {
  cleanup();
  delete (window as { breaticDesktop?: unknown }).breaticDesktop;
  vi.restoreAllMocks();
});

describe('the hidden page', () => {
  it('carries a run from the work it hears of to its end', async () => {
    (window as { breaticDesktop?: unknown }).breaticDesktop = { agentHost, localAgents };
    open();
    await waitFor(() => expect(localAgentApi.listen).toHaveBeenCalled());
    tell({ type: 'work', conversationId: 'c1', projectId: 'p1' });
    await waitFor(() => expect(agentHost.start).toHaveBeenCalled());

    const [run] = agentHost.start.mock.calls[0] as unknown as [{ project: unknown; text: string; tools: { name: string }[] }];
    expect(run.project).toEqual({ userId: 'u-9', projectId: 'p1', name: 'Film' });
    expect(run.text).toContain('assets/originals/a.txt');
    expect(run.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['get_skill', 'request_space_content', 'undo_last_step']));
    expect(new TextDecoder().decode((agentHost.giveBytes.mock.calls[0] as unknown[])[2] as Uint8Array)).toBe('hello');
    expect(holdSpaces).toHaveBeenCalledWith('p1', 1000);

    did('r1', { kind: 'done' } as LocalRunEvent);
    await waitFor(() => expect(release).toHaveBeenCalled());
    expect(localAgentApi.finish).toHaveBeenCalled();
  });

  it('gives up a file whose download breaks off', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      pull: (controller) => controller.error(new Error('the line dropped')),
    }))));
    agentHost.giveBytes.mockClear();
    await expect(takeFile(agentHost as never, { userId: 'u-9', projectId: 'p1', name: 'Film' }, { name: 'a.txt', url: 'https://cdn.test/a.txt' })).rejects.toThrow('the line dropped');
    expect((agentHost.giveBytes.mock.calls.at(-1) as unknown[])[2]).toBeNull();
  });

  it('does nothing in a browser', async () => {
    open();
    await Promise.resolve();
    expect(chatApi.streamConfig).not.toHaveBeenCalled();
  });
});
