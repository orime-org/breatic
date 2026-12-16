// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which assignments a conversation's stored history shows finished (inner#2413
 * design 3.4): the turn the assigning message is in has ended, and it ended
 * normally.
 */
import { isToolUIPart } from 'ai';
import {
  UNFINISHED_TURN_DATA_PARTS,
  USER_MESSAGE_DATA_PART,
  chipOfPart,
  type ChatAttachedChip,
} from '@breatic/shared';

import type { StoredUiMessage } from '@web/data/api/chat';

/** An assignment whose turn ended normally. */
export interface FinishedAssignment {
  /** The id the assigning message was sent under. */
  messageId: string;
  /** The annotation it carried. */
  chip: ChatAttachedChip;
}

/** What the last sync said about the conversation. */
export interface SyncState {
  running: boolean;
  awaiting: boolean;
}

/**
 * Whether an attachment is an annotation an assignment sent.
 * @param chip - The attachment.
 * @returns True for an assigned annotation.
 */
function isAssigned(chip: ChatAttachedChip): boolean {
  return chip.type === 'annotation' && chip.data_snapshot.assigned === true;
}

/**
 * The assignments a stored message carries: its own attachments for a user
 * message, the messages a reply took in for a reply.
 * @param message - The stored message.
 * @returns Each assigning message's id and its annotation.
 */
function assignmentsIn(message: StoredUiMessage): FinishedAssignment[] {
  if (message.role === 'user') {
    return message.parts.flatMap((part) => {
      const chip = chipOfPart(part);
      return chip !== undefined && isAssigned(chip) ? [{ messageId: message.id, chip }] : [];
    });
  }
  return message.parts.flatMap((part) => {
    if (part.type !== USER_MESSAGE_DATA_PART) return [];
    const data = (part as { data?: { id?: unknown; chips?: unknown } }).data;
    if (typeof data?.id !== 'string' || !Array.isArray(data.chips)) return [];
    const id = data.id;
    return (data.chips as ChatAttachedChip[]).filter(isAssigned).map((chip) => ({ messageId: id, chip }));
  });
}

/**
 * What tells one assignment from another: one message may carry several
 * annotations, when assignments were taken back and sent again together.
 * @param assignment - The assignment.
 * @returns Its key.
 */
export function assignmentKey(assignment: FinishedAssignment): string {
  return `${assignment.messageId}:${assignment.chip.id}`;
}

/**
 * Every assignment a list of messages carries, each once.
 * @param messages - The messages.
 * @returns Each assigning message's id and its annotation, in the order they appear.
 */
export function assignmentsOf(messages: readonly StoredUiMessage[]): FinishedAssignment[] {
  const found = new Map<string, FinishedAssignment>();
  for (const assignment of messages.flatMap(assignmentsIn)) found.set(assignmentKey(assignment), assignment);
  return [...found.values()];
}

/**
 * Whether a turn's replies show it ended normally: it has a reply, its last
 * reply carries no mark of an unfinished turn, and no card in it was closed
 * by a new message.
 * @param replies - The turn's stored replies, oldest first.
 * @returns True when it ended normally.
 */
function endedNormally(replies: StoredUiMessage[]): boolean {
  const last = replies.at(-1);
  if (last === undefined) return false;
  if (last.parts.some((part) => UNFINISHED_TURN_DATA_PARTS.has(part.type))) return false;
  return !replies.some((reply) =>
    reply.parts.some(
      (part) => isToolUIPart(part) && (part.output as { repliedInChat?: unknown } | undefined)?.repliedInChat === true,
    ),
  );
}

/**
 * The assignments in a conversation's history whose turn ended normally.
 *
 * A turn is judged only once it is settled: the sync says the conversation
 * neither runs nor waits on a card, or a later turn is already stored.
 * @param messages - The stored history, oldest first.
 * @param sync - What the last sync said.
 * @returns Each finished assignment once, in the order they appear.
 */
export function finishedAssignments(messages: readonly StoredUiMessage[], sync: SyncState): FinishedAssignment[] {
  const turns = new Map<number, StoredUiMessage[]>();
  for (const message of messages) {
    const turn = message.metadata?.turnIndex;
    if (typeof turn === 'number') turns.set(turn, [...(turns.get(turn) ?? []), message]);
  }
  const newest = Math.max(...turns.keys());
  const idle = !sync.running && !sync.awaiting;
  return assignmentsOf(
    [...turns].flatMap(([turn, list]) =>
      (idle || turn < newest) && endedNormally(list.filter((m) => m.role === 'assistant')) ? list : [],
    ),
  );
}
