// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a desktop client's page and the chat ask of the server about local
 * Agents (inner#2487): the page that runs them hears of work, takes it and
 * sends up what the program does; any page answers what a program asks, and
 * moves an Agent to the computer it is on.
 */

import type {
  LocalAgentEvent,
  LocalAskOption,
  LocalComputer,
  LocalRunMessage,
  LocalRunState,
  LocalRunTaken,
  localRunFinishSchema,
  localToolCallSchema,
} from '@breatic/shared';
import type { UIMessageChunk } from 'ai';
import type { z } from 'zod';

import { apiPost, apiPut } from '@web/data/api/request';
import { sseStream } from '@web/data/stream/sse';

/** How a run ended, as its page says it. */
export type LocalRunEnding = z.infer<typeof localRunFinishSchema>;

/** What a call of one of the server's tools is made with. */
export type LocalToolCall = z.input<typeof localToolCallSchema>;

/** What such a call answers: the words the program reads, with the proposal the page is to land, or why there are none. */
export type LocalToolAnswer = { output: string; proposal?: unknown } | { error: string };

export const localAgentApi = {
  /**
   * Listen for work on this computer; being connected is what makes it online.
   * @param client - This computer and the page's runs.
   * @param client.computer - The computer.
   * @param client.runs - The runs still worked on here; the server ends every other one of this computer.
   * @param client.silentMs - How long the server may say nothing before it counts as gone.
   * @param client.signal - Ends the listening.
   * @param onEvent - Told of each event.
   * @returns When the connection is over, however it ended.
   */
  listen(client: { computer: LocalComputer; runs: readonly string[]; silentMs: number; signal: AbortSignal }, onEvent: (event: LocalAgentEvent) => void): Promise<void> {
    const query = new URLSearchParams({ computer_id: client.computer.id, computer_name: client.computer.name });
    for (const run of client.runs) query.append('run', run);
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
    return apiPost<LocalRunState, object>(`/local-agent/runs/${runId}/frames`, batch);
  },
  /**
   * Take the messages sent since a run started.
   * @param runId - The run.
   * @returns The messages.
   */
  async takeMessages(runId: string): Promise<LocalRunMessage[]> {
    return (await apiPost<{ messages: LocalRunMessage[] }, object>(`/local-agent/runs/${runId}/messages`, {})).messages;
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
    return apiPost<unknown, object>(`/local-agent/runs/${runId}/finish`, ending);
  },
  /**
   * Call one of the server's tools for a run; watching a video may take minutes.
   * @param runId - The run.
   * @param name - The tool.
   * @param call - Its arguments and what the program has read.
   * @param signal - Raised when the program gave the call up.
   * @returns What it answers.
   */
  callTool(runId: string, name: string, call: LocalToolCall, signal: AbortSignal): Promise<LocalToolAnswer> {
    return apiPost<LocalToolAnswer, object>(`/local-agent/runs/${runId}/tools/${name}`, call, { timeout: 0, signal });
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
