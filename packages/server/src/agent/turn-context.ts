// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a turn is given before it starts: the memory and the history.
 *
 * Assembled in one place because both chat entrances need the same thing and
 * had been building it separately — the same six lines, the same order, the
 * same three services. Two copies of an assembly is two places to change when
 * what a turn is given changes, and the only sign they had come apart would
 * be a turn behaving differently depending on which entrance it came through.
 */

import { agentInstructionsService, conversationService, memoryService } from "@server/modules";
import type { AgentRole, MemoryContext } from "@breatic/shared";
import type { ReplayRow } from "@server/agent/history-replay.js";

/** Everything a turn reads before its first token. */
export interface TurnContext {
  /** The memory entries and this conversation's progress note, loaded once for this turn. */
  memoryContext: MemoryContext;
  /** What has been said since the watermark, as stored. */
  history: ReplayRow[];
  /** The Project's instructions as stored, read with the memory (#1400). */
  projectInstructions: string | undefined;
  /** The role this conversation's Agent works in (inner#2250); none when the conversation is gone. */
  role: AgentRole | undefined;
  /** The Agent's name in the user's Agent column (inner#2322): null when it has none, undefined when the conversation is gone. */
  agentName: string | null | undefined;
  /**
   * How far the conversation is already folded into memory.
   *
   * Returned rather than looked up again by the caller: a consolidation's
   * billing key is derived from the watermark it started at, and reading it a
   * second time could read one a concurrent request had already moved.
   */
  watermark: number;
}

/**
 * Gather what this turn is given.
 * @param userId - Who is speaking.
 * @param conversationId - The conversation, already checked as this user's.
 * @param projectId - The project it belongs to.
 * @param runningTurn - The turn being run, left out of the history it builds
 * @returns The memory, the history, the watermark the turn runs against, the
 *   Project's instructions, and the Agent's role and name.
 */
export async function buildTurnContext(
  userId: string,
  conversationId: string,
  projectId: string,
  runningTurn: number,
): Promise<TurnContext> {
  // The watermark first, and the memory after it, so the memory is always at
  // least as new as the watermark it is paired with. A fold running in
  // another tab commits between these two reads: taking the memory first
  // pairs one from before the fold with a watermark from after it, and the
  // turns in between are in neither — gone from the history because the
  // watermark passed them, absent from the memory because it was read before
  // the fold wrote it. This way round the worst case is those turns in both,
  // which costs a little context and loses nothing.
  const conversation = await conversationService.getConversation(conversationId);
  const memoryContext = await memoryService.buildContext(
    userId,
    conversationId,
    projectId,
  );

  // Turns already folded into memory are not read again: the watermark is
  // where that folding got to, and everything under it is represented by the
  // memory loaded above.
  const history = await conversationService.getMessagesForLlm(
    conversationId,
    conversation?.lastConsolidatedTurn ?? 0,
    runningTurn,
  );

  const projectInstructions = await agentInstructionsService.textFor(projectId);

  return {
    memoryContext,
    history,
    projectInstructions,
    role: conversation?.role,
    agentName: conversation?.title,
    watermark: conversation?.lastConsolidatedTurn ?? 0,
  };
}
