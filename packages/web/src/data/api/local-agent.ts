// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a desktop client's page and the chat ask of the server about local
 * Agents (inner#2487): the page that runs them hears of work, takes it and
 * sends up what the program does; any page answers what a program asks, and
 * moves an Agent to the computer it is on.
 */

import {
  asStorable,
  type LocalAgentEvent,
  type LocalAskOption,
  type LocalComputer,
  type LocalRunMessage,
  type LocalRunState,
  type LocalRunTaken,
  type localRunFinishSchema,
  type localToolCallSchema,
} from '@breatic/shared';
import type { UIMessageChunk } from 'ai';
import type { z } from 'zod';

import { apiPost, apiPut } from '@web/data/api/request';
import { sseStream } from '@web/data/stream/sse';
import { bodyOrTransfer } from '@web/data/upload/transfer-body';

/** How a run ended, as its page says it. */
export type LocalRunEnding = z.infer<typeof localRunFinishSchema>;

/** What a call of one of the server's tools is made with. */
export type LocalToolCall = z.input<typeof localToolCallSchema>;

/** What such a call answers: the words the program reads, with the proposal the page is to land, or why there are none; and the credits it cost. */
export type LocalToolAnswer = ({ output: string; proposal?: unknown } | { error: string }) & { credits?: number };

export const localAgentApi = {
  /**
   * Listen for work on this computer.
   * @param client - This computer and the page's runs.
   * @param client.computer - The computer.
   * @param client.connection - An id of the page's own for this connection.
   * @param client.runs - The runs still worked on here; the server ends every other one of this computer.
   * @param client.mended - Whether the user changed what may have made runs fail.
   * @param client.silentMs - How long the server may say nothing before it counts as gone.
   * @param client.signal - Ends the listening.
   * @param onEvent - Told of each event.
   * @returns When the connection is over, however it ended.
   */
  listen(client: { computer: LocalComputer; connection: string; runs: readonly string[]; mended: boolean; silentMs: number; signal: AbortSignal }, onEvent: (event: LocalAgentEvent) => void): Promise<void> {
    const query = new URLSearchParams({ computer_id: client.computer.id, computer_name: client.computer.name, connection: client.connection });
    for (const run of client.runs) query.append('run', run);
    if (client.mended) query.set('mended', '1');
    return sseStream<LocalAgentEvent>({
      url: `/local-agent/events?${query.toString()}`,
      method: 'GET',
      parseEvent: (data) => JSON.parse(data) as LocalAgentEvent,
      onEvent,
      onError: (err) => console.warn('[agent-host] the connection for work ended', err),
      signal: client.signal,
      silentMs: client.silentMs,
    });
  },
  /**
   * Say this computer is still there; one that stops saying so is offline.
   * @param computerId - The computer.
   * @param connection - The connection it listens on.
   * @returns When it is noted.
   */
  present(computerId: string, connection: string): Promise<unknown> {
    return apiPost<unknown, object>('/local-agent/presence', { computer_id: computerId, connection });
  },
  /**
   * Take an Agent's waiting work.
   * @param conversationId - The Agent.
   * @param computerId - This computer.
   * @returns The run, or that one goes on already or nothing waits.
   */
  take(conversationId: string, computerId: string): Promise<LocalRunTaken> {
    return apiPost<LocalRunTaken, object>('/local-agent/runs', { conversation_id: conversationId, computer_id: computerId });
  },
  /**
   * Send a run's next frames; none keep it alive.
   * @param runId - The run.
   * @param batch - The batch: its number from 1, its frames, and the answers the program has been handed.
   * @param batch.seq - Its number.
   * @param batch.chunks - Its frames.
   * @param batch.handled - The answers handed over.
   * @returns What to do next.
   */
  sendFrames(runId: string, batch: { seq: number; chunks: UIMessageChunk[]; handled: string[] }): Promise<LocalRunState> {
    return apiPost<LocalRunState, object>(`/local-agent/runs/${runId}/frames`, asStorable(batch));
  },
  /**
   * Take the messages sent since a run started.
   * @param runId - The run.
   * @param have - The messages of the run the page has; every other one comes, again when its answer was lost.
   * @returns The messages.
   */
  async takeMessages(runId: string, have: readonly string[]): Promise<LocalRunMessage[]> {
    return (await apiPost<{ messages: LocalRunMessage[] }, object>(`/local-agent/runs/${runId}/messages`, { have })).messages;
  },
  /**
   * Answer what a run's program asks.
   * @param runId - The run.
   * @param askId - The ask.
   * @param option - The answer.
   * @returns When it is taken.
   */
  answer(runId: string, askId: string, option: LocalAskOption): Promise<unknown> {
    return apiPost<unknown, object>(`/local-agent/runs/${runId}/answers`, { ask_id: askId, option });
  },
  /**
   * Say how a run ended.
   * @param runId - The run.
   * @param ending - How.
   * @returns When it is recorded.
   */
  finish(runId: string, ending: LocalRunEnding): Promise<unknown> {
    return apiPost<unknown, object>(`/local-agent/runs/${runId}/finish`, asStorable(ending));
  },
  /**
   * Call one of the server's tools for a run; watching a video may take
   * minutes. What the program has read of a Space can be larger than a request
   * may be, so it may go up as a transfer.
   * @param run - The run.
   * @param run.runId - Its id.
   * @param run.projectId - Its Project.
   * @param name - The tool.
   * @param call - Its arguments and what the program has read.
   * @param signal - Raised when the program gave the call up.
   * @returns What it answers.
   */
  async callTool({ runId, projectId }: { runId: string; projectId: string }, name: string, call: LocalToolCall, signal: AbortSignal): Promise<LocalToolAnswer> {
    const body = await bodyOrTransfer(projectId, asStorable(call), { signal });
    return apiPost<LocalToolAnswer, object>(`/local-agent/runs/${runId}/tools/${name}`, body, { timeout: 0, signal });
  },
  /**
   * Move an Agent to a computer.
   * @param conversationId - The Agent.
   * @param computer - The computer.
   * @returns When it is moved.
   */
  moveTo(conversationId: string, computer: LocalComputer): Promise<unknown> {
    return apiPut<unknown, object>(`/local-agent/conversations/${conversationId}/computer`, { computer });
  },
};
