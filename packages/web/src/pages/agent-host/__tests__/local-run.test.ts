// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One run of a local Agent as the hidden page carries it (inner#2487, design
 * 3 and 6.1): what the program does goes up as numbered batches of frames,
 * what the user says and answers comes down with their replies, and the run
 * ends once, after everything the program did is up.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalRunEvent, LocalRunMessage, LocalRunState } from '@breatic/shared';
import type { UIMessageChunk } from 'ai';

import { ApiException } from '@web/data/api/types';
import { startLocalRun, type LocalRunDeps, type LocalRunGoing } from '@web/pages/agent-host/local-run';

const PROJECT = { userId: 'u1', projectId: 'p1', name: 'Film' };

/**
 * A message as the server hands it to the program.
 * @param text - Its words.
 * @param files - What the user attached.
 * @returns The message.
 */
const message = (text: string, files: LocalRunMessage['files'] = []): LocalRunMessage => ({ id: `m-${text}`, text, files });

/** What the fakes stand in for: the server's record of the run, and the client's program. */
function world() {
  const state = { stop: false, answers: [] as LocalRunState['answers'], waiting: [] as LocalRunMessage[], down: false, over: false, hears: true, lost: 0 };
  const taken: LocalRunMessage[] = [];
  const batches: Array<{ seq: number; chunks: UIMessageChunk[]; handled: string[] }> = [];
  const endings: unknown[] = [];
  const told: string[] = [];
  const refuse = (status: number, reason?: string): never => {
    throw new ApiException({ status, message: 'x', fromServer: status !== 0, network: status === 0, reason });
  };
  const api = {
    sendFrames: vi.fn(async (_id: string, batch: { seq: number; chunks: UIMessageChunk[]; handled: string[] }): Promise<LocalRunState> => {
      if (state.down) refuse(0);
      if (state.over) refuse(409, 'run_over');
      batches.push(structuredClone(batch));
      state.answers = state.answers.filter((one) => !batch.handled.includes(one.askId));
      return { next: batch.seq + 1, stop: state.stop, answers: state.answers, waiting: state.waiting.length };
    }),
    // Kept with the run until the client says it has them.
    takeMessages: vi.fn(async (_id: string, have: readonly string[]) => {
      taken.push(...state.waiting.splice(0));
      if (state.lost > 0) {
        state.lost -= 1;
        refuse(0);
      }
      return taken.filter((one) => !have.includes(one.id));
    }),
    finish: vi.fn(async (_id: string, ending: unknown) => {
      if (state.down) refuse(0);
      endings.push(ending);
    }),
  };
  const host = {
    start: vi.fn(async (run: { text: string }) => {
      told.push(run.text);
      return { hears: state.hears };
    }),
    say: vi.fn(async (_id: string, text: string) => {
      told.push(text);
      return true;
    }),
    stop: vi.fn(async () => undefined),
    answer: vi.fn(async () => undefined),
    toolResult: vi.fn(async () => undefined),
  };
  const deps: LocalRunDeps = {
    api,
    host,
    takeFile: vi.fn(async (_project, file) => `/film/assets/originals/${file.name}`),
    tools: [{ name: 'move_node', description: 'd', inputSchema: {} }],
    callTool: vi.fn(async () => ({ text: 'moved' })),
  };
  return { state, batches, endings, told, api, host, deps };
}

/** Every frame sent so far, in order. */
const sent = (batches: ReadonlyArray<{ chunks: UIMessageChunk[] }>): UIMessageChunk[] => batches.flatMap((one) => one.chunks);

/**
 * Start a run on one message.
 * @param deps - The fakes.
 * @param messages - What it opens on.
 * @returns The run.
 */
const begin = (deps: LocalRunDeps, messages: LocalRunMessage[] = [message('hello')]): LocalRunGoing =>
  startLocalRun(deps, {
    conversationId: 'c1',
    project: PROJECT,
    taken: { status: 'start', runId: 'r1', projectName: 'Film', turnIndex: 3, messages, instructions: 'you are', history: 'before', tools: [{ name: 'get_skill', description: 'd', inputSchema: {} }] },
  });

/**
 * Tell a run what its program did, then let what follows happen.
 * @param run - The run.
 * @param events - What it did.
 */
async function hear(run: LocalRunGoing, ...events: LocalRunEvent[]): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  for (const event of events) run.heard(event);
  await vi.advanceTimersByTimeAsync(300);
}

beforeEach(() => {
  vi.useFakeTimers();
});

describe('starting', () => {
  it('starts the program on the messages, with the files put in the folder and both sets of tools', async () => {
    const { deps, host } = world();
    begin(deps, [message('cut this', [{ name: 'a.mp4', url: 'https://cdn/a.mp4' }]), message('and that')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.start).toHaveBeenCalledWith(expect.objectContaining({
      runId: 'r1', conversationId: 'c1', turnIndex: 3, project: PROJECT, instructions: 'you are', history: 'before',
      tools: [expect.objectContaining({ name: 'get_skill' }), expect.objectContaining({ name: 'move_node' })],
    }));
    const { text } = host.start.mock.calls[0]![0];
    expect(text).toContain('cut this');
    expect(text).toContain('/film/assets/originals/a.mp4');
    expect(text).toContain('and that');
  });

  it('says a file could not be had and goes on without it', async () => {
    const { deps, host } = world();
    deps.takeFile = vi.fn(async () => null);
    begin(deps, [message('cut this', [{ name: 'a.mp4', url: 'https://cdn/a.mp4' }])]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.start.mock.calls[0]![0].text).toMatch(/a\.mp4.*could not/);
  });

  it('ends the run as failed when the client refuses to start it', async () => {
    const { deps, host, endings } = world();
    host.start.mockRejectedValueOnce(new Error('no'));
    begin(deps);
    await vi.advanceTimersByTimeAsync(300);
    expect(endings).toEqual([{ exit: 'failed', reason: 'local_program_failed', said: 'no' }]);
  });
});

describe('frames', () => {
  it('turns what the program says and does into one readable reply', async () => {
    const { deps, batches } = world();
    const run = begin(deps);
    await hear(run,
      { kind: 'thinking', block: 'a', text: 'hm' },
      { kind: 'text', block: 'b', text: 'Hel' },
      { kind: 'text', block: 'b', text: 'lo' },
      { kind: 'tool', id: 't1', tool: 'command', detail: 'ls' },
      { kind: 'tool_end', id: 't1', output: 'a.txt', failed: false },
      { kind: 'text', block: 'b', text: 'done' },
    );
    const types = sent(batches).map((one) => one.type);
    expect(types).toEqual([
      'reasoning-start', 'reasoning-delta', 'reasoning-end',
      'text-start', 'text-delta', 'text-delta', 'text-end',
      'tool-input-available', 'tool-output-available',
      'text-start', 'text-delta',
    ]);
    const ids = sent(batches).flatMap((one) => (one.type === 'text-start' ? [one.id] : []));
    expect(new Set(ids).size).toBe(2);
    expect(sent(batches)).toContainEqual(expect.objectContaining({ type: 'tool-input-available', toolCallId: 't1', toolName: 'local_command', input: { detail: 'ls' } }));
  });

  it('numbers the batches from 1 and gathers what comes close together', async () => {
    const { deps, batches } = world();
    const run = begin(deps);
    await hear(run, { kind: 'text', block: 'a', text: '1' }, { kind: 'text', block: 'a', text: '2' });
    await hear(run, { kind: 'text', block: 'a', text: '3' });
    expect(batches.map((one) => one.seq)).toEqual(batches.map((_, i) => i + 1));
    expect(batches.filter((one) => one.chunks.length > 0)).toHaveLength(2);
  });

  it('does not ask a server that is down more often because the program talks on', async () => {
    const { deps, api, state } = world();
    const run = begin(deps);
    state.down = true;
    for (let i = 0; i < 10; i += 1) await hear(run, { kind: 'text', block: 'a', text: '1' });
    expect(api.sendFrames.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('sends the same batch again after the network was gone, in order and once', async () => {
    const { deps, batches, state } = world();
    const run = begin(deps);
    state.down = true;
    await hear(run, { kind: 'text', block: 'a', text: '1' });
    await hear(run, { kind: 'text', block: 'a', text: '2' });
    expect(batches).toEqual([]);
    state.down = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(batches.map((one) => one.seq)).toEqual(batches.map((_, i) => i + 1));
    expect(sent(batches).flatMap((one) => (one.type === 'text-delta' ? [one.delta] : []))).toEqual(['1', '2']);
  });

  it('cuts what piled up into batches a request can carry', async () => {
    const { deps, batches, state } = world();
    const run = begin(deps);
    state.down = true;
    const piece = 'x'.repeat(100_000);
    await hear(run, ...Array.from({ length: 12 }, (): LocalRunEvent => ({ kind: 'text', block: 'a', text: piece })));
    state.down = false;
    await vi.advanceTimersByTimeAsync(20_000);
    for (const batch of batches) expect(JSON.stringify(batch).length).toBeLessThan(1_000_000);
    expect(sent(batches).filter((one) => one.type === 'text-delta')).toHaveLength(12);
  });

  it('keeps a quiet run alive', async () => {
    const { deps, batches } = world();
    begin(deps);
    await vi.advanceTimersByTimeAsync(130_000);
    expect(batches.length).toBeGreaterThanOrEqual(2);
    expect(sent(batches)).toEqual([]);
  });
});

describe('ending', () => {
  it('finishes after the last frame is up, once', async () => {
    const { deps, batches, endings, api } = world();
    const run = begin(deps);
    await hear(run, { kind: 'text', block: 'a', text: 'bye' }, { kind: 'done' });
    await run.over;
    expect(sent(batches).at(-1)).toEqual(expect.objectContaining({ type: 'text-end' }));
    expect(endings).toEqual([{ exit: 'completed' }]);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(api.finish).toHaveBeenCalledTimes(1);
  });

  it('says the ending again until the server hears it', async () => {
    const { deps, endings, state } = world();
    const run = begin(deps);
    await hear(run, { kind: 'text', block: 'a', text: 'bye' });
    state.down = true;
    await hear(run, { kind: 'done' });
    state.down = false;
    await vi.advanceTimersByTimeAsync(10_000);
    await run.over;
    expect(endings).toEqual([{ exit: 'completed' }]);
  });

  it('passes on why the program failed', async () => {
    const { deps, endings } = world();
    const run = begin(deps);
    await hear(run, { kind: 'failed', reason: 'local_quota', said: 'limit reached', program: 'Codex' });
    expect(endings).toEqual([{ exit: 'failed', reason: 'local_quota', said: 'limit reached', program: 'Codex' }]);
  });

  it('stops the program when the user stopped the run', async () => {
    const { deps, endings, host, state } = world();
    const run = begin(deps);
    await vi.advanceTimersByTimeAsync(0);
    state.stop = true;
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    await run.over;
    expect(host.stop).toHaveBeenCalledWith('r1');
    expect(endings).toEqual([{ exit: 'stopped' }]);
  });

  it('stops the program and says nothing when the server ended the run', async () => {
    const { deps, endings, host, state } = world();
    const run = begin(deps);
    state.over = true;
    await hear(run, { kind: 'text', block: 'a', text: 'late' });
    await run.over;
    expect(host.stop).toHaveBeenCalledWith('r1');
    expect(endings).toEqual([]);
  });

  it('fails the run when the server refuses a frame, instead of sending it for ever', async () => {
    const { deps, endings, host, api } = world();
    const run = begin(deps);
    await vi.advanceTimersByTimeAsync(0);
    api.sendFrames.mockRejectedValueOnce(new ApiException({ status: 422, message: 'bad', fromServer: true }));
    await hear(run, { kind: 'text', block: 'a', text: 'x' });
    await run.over;
    expect(host.stop).toHaveBeenCalled();
    expect(endings).toEqual([expect.objectContaining({ exit: 'failed', reason: 'local_program_failed' })]);
  });
});

describe('what the user says meanwhile', () => {
  it('hands the program a message sent while it works', async () => {
    const { deps, told, state } = world();
    const run = begin(deps);
    await vi.advanceTimersByTimeAsync(0);
    state.waiting.push(message('make it blue'));
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    expect(told.at(-1)).toContain('make it blue');
  });

  it('starts a new piece of its words below the message', async () => {
    const { deps, batches, state } = world();
    const run = begin(deps);
    await hear(run, { kind: 'text', block: 'b', text: 'Before' });
    state.waiting.push(message('make it blue'));
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    await hear(run, { kind: 'text', block: 'b', text: ' and after' });
    expect(sent(batches).map(({ type }) => type)).toEqual(['text-start', 'text-delta', 'text-end', 'text-start', 'text-delta']);
  });

  it('fetches again what was lost on the way, and hands it over before the run ends', async () => {
    const { deps, api, state, told, endings } = world();
    const run = begin(deps);
    await vi.advanceTimersByTimeAsync(0);
    state.waiting.push(message('make it blue'));
    state.lost = 1;
    run.nudge();
    await hear(run, { kind: 'done' });
    expect(endings).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(told.filter((text) => text.includes('make it blue'))).toHaveLength(1);
    expect(endings).toEqual([{ exit: 'completed' }]);
    expect(api.takeMessages.mock.calls.map(([, have]) => have)).toEqual([['m-hello'], ['m-hello']]);
  });

  it('leaves it waiting for the next run when the program cannot be told', async () => {
    const { deps, api, state } = world();
    state.hears = false;
    const run = begin(deps);
    await vi.advanceTimersByTimeAsync(0);
    state.waiting.push(message('make it blue'));
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    expect(api.takeMessages).not.toHaveBeenCalled();
  });

  it('starts the program again on a message it was too late to be told, before the run ends', async () => {
    const { deps, host, state, endings, told } = world();
    host.say.mockResolvedValueOnce(false);
    const run = begin(deps);
    await vi.advanceTimersByTimeAsync(0);
    state.waiting.push(message('make it blue'));
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    await hear(run, { kind: 'done' });
    expect(host.start).toHaveBeenCalledTimes(2);
    expect(told.at(-1)).toContain('make it blue');
    expect(endings).toEqual([]);
    await hear(run, { kind: 'done' });
    expect(endings).toEqual([{ exit: 'completed' }]);
  });
});

describe('asks', () => {
  it('shows the ask, hands over the answer once and tells the server it did', async () => {
    const { deps, batches, host, state } = world();
    const run = begin(deps);
    await hear(run, { kind: 'ask', id: 'k1', title: 'read /etc', options: ['once', 'deny'] });
    expect(sent(batches)).toContainEqual({ type: 'data-local-ask', id: 'k1', data: { title: 'read /etc', options: ['once', 'deny'] } });
    state.answers = [{ askId: 'k1', option: 'once' }];
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    expect(host.answer).toHaveBeenCalledTimes(1);
    expect(host.answer).toHaveBeenCalledWith('r1', 'k1', 'once');
    expect(batches.at(-1)!.handled).toEqual(['k1']);
    expect(state.answers).toEqual([]);
  });
});

describe('tools of ours', () => {
  it('runs the call, shows it and answers the program', async () => {
    const { deps, batches, host } = world();
    deps.callTool = vi.fn(async () => ({ text: 'moved it', shown: { spaceId: 's1' } }));
    const run = begin(deps);
    await hear(run, { kind: 'call', id: 'q1', name: 'move_node', input: { node_id: 'n' } });
    expect(deps.callTool).toHaveBeenCalledWith('move_node', { node_id: 'n' }, expect.any(AbortSignal));
    expect(host.toolResult).toHaveBeenCalledWith('r1', 'q1', { text: 'moved it' });
    expect(sent(batches)).toEqual([
      { type: 'tool-input-available', toolCallId: 'q1', toolName: 'move_node', input: { node_id: 'n' } },
      { type: 'tool-output-available', toolCallId: 'q1', output: { spaceId: 's1' } },
    ]);
  });

  it('keeps what a call cost with its words, and tells the program only the words', async () => {
    const { deps, batches, host } = world();
    deps.callTool = vi.fn(async () => ({ text: 'A cat jumps.', credits: 1.5 }));
    const run = begin(deps);
    await hear(run, { kind: 'call', id: 'q1', name: 'understand_media', input: {} });
    expect(host.toolResult).toHaveBeenCalledWith('r1', 'q1', { text: 'A cat jumps.' });
    expect(sent(batches).at(-1)).toEqual({ type: 'tool-output-available', toolCallId: 'q1', output: { text: 'A cat jumps.', credits: 1.5 } });
  });

  it('hands the program a picture, which the reply does not keep', async () => {
    const { deps, batches, host } = world();
    deps.callTool = vi.fn(async () => ({ text: 'The scene.', png: 'aGk=' }));
    const run = begin(deps);
    await hear(run, { kind: 'call', id: 'q1', name: 'view_scene', input: {} });
    expect(host.toolResult).toHaveBeenCalledWith('r1', 'q1', { text: 'The scene.', png: 'aGk=' });
    expect(sent(batches).at(-1)).toEqual({ type: 'tool-output-available', toolCallId: 'q1', output: 'The scene.' });
  });

  it('keeps what a call that failed cost all the same', async () => {
    const { deps, batches, host } = world();
    deps.callTool = vi.fn(async () => ({ text: 'No answer came.', error: true, credits: 1.5 }));
    const run = begin(deps);
    await hear(run, { kind: 'call', id: 'q1', name: 'understand_media', input: {} });
    expect(host.toolResult).toHaveBeenCalledWith('r1', 'q1', { text: 'No answer came.', error: true });
    expect(sent(batches).at(-1)).toEqual({ type: 'tool-output-available', toolCallId: 'q1', output: { text: 'No answer came.', credits: 1.5, failed: true } });
  });

  it('answers a call that threw, so the program does not wait for ever', async () => {
    const { deps, batches, host } = world();
    deps.callTool = vi.fn(async () => Promise.reject(new Error('boom')));
    const run = begin(deps);
    await hear(run, { kind: 'call', id: 'q1', name: 'move_node', input: {} });
    expect(host.toolResult).toHaveBeenCalledWith('r1', 'q1', { text: expect.any(String), error: true });
    expect(sent(batches).at(-1)!.type).toBe('tool-output-error');
  });

  it('drops a call the program gave up, and the calls still out when the run stops', async () => {
    const { deps, host, state } = world();
    const signals: AbortSignal[] = [];
    deps.callTool = vi.fn((_name, _input, signal) => {
      signals.push(signal);
      return new Promise<never>(() => undefined);
    });
    const run = begin(deps);
    await hear(run, { kind: 'call', id: 'q1', name: 'move_node', input: {} }, { kind: 'call', id: 'q2', name: 'move_node', input: {} });
    await hear(run, { kind: 'call_gone', id: 'q1' });
    expect(signals.map((one) => one.aborted)).toEqual([true, false]);
    state.stop = true;
    run.nudge();
    await vi.advanceTimersByTimeAsync(300);
    expect(signals.map((one) => one.aborted)).toEqual([true, true]);
    expect(host.toolResult).not.toHaveBeenCalled();
  });
});
