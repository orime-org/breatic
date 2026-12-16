// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which finished replies this page has written (inner#2413 design 3.4 steps 4
 * and 5): an assignment is found finished at every sync, and written once.
 */
import { assignedSnapshot, writeAssignmentReply } from '@web/features/annotation-assign/assignment-reply';
import { assignmentKey, type FinishedAssignment } from '@web/features/annotation-assign/finished-assignments';

/** Assignments this page has written, or skipped, a finished reply for. */
const handled = new Set<string>();

/**
 * Whether this page has written, or skipped, an assignment's finished reply.
 * @param assignment - The assignment.
 * @returns True once it has.
 */
export function finishedHandled(assignment: FinishedAssignment): boolean {
  return handled.has(assignmentKey(assignment));
}

/** One assignment found finished. */
export interface FinishedReply extends FinishedAssignment {
  projectId: string;
  conversationId: string;
  /** The Agent's title in the history it was found in. */
  knownAs: string | null;
}

/**
 * Write one assignment's finished reply, once on this page.
 * @param finished - The assignment.
 * @returns Once the reply landed, failed or was skipped.
 */
export async function writeFinishedReply(finished: FinishedReply): Promise<void> {
  const { projectId, conversationId, knownAs, messageId, chip } = finished;
  const snapshot = assignedSnapshot(chip);
  if (snapshot === null || finishedHandled(finished)) return;
  handled.add(assignmentKey(finished));
  await writeAssignmentReply({ projectId, conversationId, messageId, snapshot, kind: 'finished', knownAs });
}
