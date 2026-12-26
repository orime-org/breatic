// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The hidden page's round (inner#2487, design 3): it listens for work once a
 * program is chosen, takes each Agent's work one run at a time and several
 * Agents' at once, and renews itself when a new version of the web app is out
 * and nothing runs.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopProgramState, LocalAgentEvent, LocalRunTaken } from '@breatic/shared';

import { openAgentHost, type AgentHostDeps } from '@web/pages/agent-host/agent-host';

const COMPUTER = { id: 'pc', name: 'My Mac' };

/** The fakes and what they saw. */
function world() {
  const lines: Array<{ connection: string; runs: readonly string[]; mended: boolean; tell: (event: LocalAgentEvent) => void; drop: () => void }> = [];
  const runs: Array<{ conversationId: string; runId: string; end: () => void; nudge: ReturnType<typeof vi.fn>; heard: ReturnType<typeof vi.fn> }> = [];
  const waiting = new Map<string, number>();
  const view = { chosen: { id: 'claude', name: 'Claude Code' } as { id: string; name: string } | null, outdated: false, program: { state: 'signed_out', methods: [] } as DesktopProgramState };
  let changed: (program?: string) => void = () => undefined;
  let fromClient: Parameters<AgentHostDeps['agentHost']['onEvent']>[0] = () => undefined;
  const take = vi.fn(async (conversationId: string): Promise<LocalRunTaken> => {
    const left = waiting.get(conversationId) ?? 0;
    if (left === 0) return { status: 'idle' };
    waiting.set(conversationId, left - 1);
    return { status: 'start', runId: `${conversationId}-${String(left)}`, projectName: 'Film', turnIndex: 0, messages: [], instructions: '', tools: [] };
  });
  const deps: AgentHostDeps = {
    api: {
      listen: vi.fn((client, tell) => new Promise<void>((resolve) => {
        lines.push({ connection: client.connection, runs: client.runs, mended: client.mended, tell, drop: resolve });
        client.signal.addEventListener('abort', () => resolve());
      })),
      take,
      present: vi.fn(async () => undefined),
    },
    localAgents: {
      computer: async () => COMPUTER,
      chosen: async () => view.chosen,
      programState: async () => view.program,
      onChanged: (listener) => {
        changed = listener;
        return () => undefined;
      },
    },
    agentHost: {
      ready: vi.fn(async () => undefined),
      onEvent: (listener) => {
        fromClient = listener;
        return () => undefined;
      },
    },
    silentMs: 45_000,
    beatMs: 5_000,
    startRun: vi.fn(({ conversationId, taken }) => {
      let end = (): void => undefined;
      const over = new Promise<void>((resolve) => { end = resolve; });
      const going = { conversationId, runId: taken.runId, end, nudge: vi.fn(), heard: vi.fn() };
      runs.push(going);
      return { runId: taken.runId, over, nudge: going.nudge, heard: going.heard };
    }),
    outdated: async () => view.outdated,
    renew: vi.fn(),
  };
  return { deps, lines, runs, waiting, take, view, change: (program?: string) => changed(program), client: (...args: Parameters<typeof fromClient>) => fromClient(...args) };
}

/** Let everything that is ready happen. */
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

/**
 * News of an Agent's work.
 * @param conversationId - The Agent.
 * @returns The event.
 */
const work = (conversationId: string): LocalAgentEvent => ({ type: 'work', conversationId, projectId: 'p1' });

beforeEach(() => {
  vi.useFakeTimers();
});

describe('listening', () => {
  it('ends what an earlier page left running before it listens', async () => {
    const { deps, lines } = world();
    openAgentHost(deps);
    await settle();
    expect(deps.agentHost.ready).toHaveBeenCalledBefore(vi.mocked(deps.api.listen));
    expect(lines).toHaveLength(1);
  });

  it('is not online until a program is chosen', async () => {
    const { deps, lines, view, change } = world();
    view.chosen = null;
    openAgentHost(deps);
    await settle();
    expect(lines).toHaveLength(0);
    view.chosen = { id: 'codex', name: 'Codex' };
    change();
    await settle();
    expect(lines).toHaveLength(1);
  });

  it('listens again after the connection ends, naming the runs it still works on', async () => {
    const { deps, lines, waiting } = world();
    waiting.set('c1', 1);
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    await settle();
    lines[0]!.drop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines[1]!.runs).toEqual(['c1-1']);
  });

  it('does not listen again while a run is being taken, or the server would end it as unknown', async () => {
    const { deps, lines, take } = world();
    let answer: (taken: LocalRunTaken) => void = () => undefined;
    take.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    await settle();
    lines[0]!.drop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines).toHaveLength(1);
    answer({ status: 'start', runId: 'r9', projectName: 'Film', turnIndex: 0, messages: [], instructions: '', tools: [] });
    await settle();
    expect(lines[1]!.runs).toEqual(['r9']);
  });

  it('is told again what waits when taking it failed on the way', async () => {
    const { deps, lines, take } = world();
    take.mockRejectedValueOnce(new Error('network'));
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines).toHaveLength(2);
  });
});

describe('being there', () => {
  it('says so for as long as it listens, on the connection it listens on', async () => {
    const { deps, lines } = world();
    openAgentHost(deps);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(vi.mocked(deps.api.present).mock.calls).toEqual([['pc', lines[0]!.connection], ['pc', lines[0]!.connection]]);
    lines[0]!.drop();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(lines[1]!.connection).not.toBe(lines[0]!.connection);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vi.mocked(deps.api.present).mock.lastCall).toEqual(['pc', lines[1]!.connection]);
    expect(deps.api.present).toHaveBeenCalledTimes(3);
  });

  it('asks again what waits once the user has mended what stopped an Agent', async () => {
    const { deps, lines, change, view } = world();
    openAgentHost(deps);
    await settle();
    // The program or a folder was chosen.
    change();
    await settle();
    expect(lines).toHaveLength(2);
    // Another program moves on, and the chosen one is still being signed in to.
    change('codex');
    change('claude');
    await settle();
    expect(lines).toHaveLength(2);
    view.program = { state: 'ready' };
    change('claude');
    await settle();
    expect(lines).toHaveLength(3);
  });
});

describe('what waits after a failure', () => {
  it('says that the user mended something until the server has heard it, and never of its own accord', async () => {
    const { deps, lines, change } = world();
    openAgentHost(deps);
    await settle();
    lines[0]!.drop();
    await vi.advanceTimersByTimeAsync(5_000);
    change();
    await settle();
    // The connection ends before the server answers on it.
    lines[2]!.drop();
    await vi.advanceTimersByTimeAsync(5_000);
    lines[3]!.tell({ type: 'ready' });
    lines[3]!.drop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lines.map((one) => one.mended)).toEqual([false, false, true, true, false]);
  });
});

describe('working', () => {
  it('runs several Agents at once and one Agent once', async () => {
    const { deps, lines, runs, waiting } = world();
    waiting.set('c1', 2).set('c2', 1);
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    lines[0]!.tell(work('c2'));
    lines[0]!.tell(work('c1'));
    await settle();
    expect(runs.map((one) => one.conversationId)).toEqual(['c1', 'c2']);
  });

  it('takes work it heard of during a run once that run is over', async () => {
    const { deps, lines, runs, waiting } = world();
    waiting.set('c1', 2);
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    await settle();
    lines[0]!.tell(work('c1'));
    await settle();
    expect(runs).toHaveLength(1);
    runs[0]!.end();
    await settle();
    expect(runs).toHaveLength(2);
  });

  it('hands each run what the server and its program say of it', async () => {
    const { deps, lines, runs, waiting, client } = world();
    waiting.set('c1', 1).set('c2', 1);
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    lines[0]!.tell(work('c2'));
    await settle();
    lines[0]!.tell({ type: 'signal', runId: 'c2-1' });
    client('c1-1', { kind: 'done' });
    expect(runs[1]!.nudge).toHaveBeenCalledTimes(1);
    expect(runs[0]!.nudge).not.toHaveBeenCalled();
    expect(runs[0]!.heard).toHaveBeenCalledWith({ kind: 'done' });
    expect(runs[1]!.heard).not.toHaveBeenCalled();
  });
});

describe('a new version of the web app', () => {
  it('renews an idle page', async () => {
    const { deps, view } = world();
    openAgentHost(deps);
    await settle();
    view.outdated = true;
    await vi.advanceTimersByTimeAsync(200_000);
    expect(deps.renew).toHaveBeenCalledTimes(1);
  });

  it('lets what runs finish, takes nothing new, then renews', async () => {
    const { deps, lines, runs, waiting, view } = world();
    waiting.set('c1', 1).set('c2', 1);
    openAgentHost(deps);
    await settle();
    lines[0]!.tell(work('c1'));
    await settle();
    view.outdated = true;
    await vi.advanceTimersByTimeAsync(200_000);
    expect(deps.renew).not.toHaveBeenCalled();
    lines.at(-1)!.tell(work('c2'));
    await settle();
    expect(runs).toHaveLength(1);
    runs[0]!.end();
    await settle();
    expect(deps.renew).toHaveBeenCalledTimes(1);
  });
});
