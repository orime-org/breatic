// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Assigning an annotation to one of the user's Agents (inner#2413 design 3.2,
 * 3.3): the page sends that Agent the instruction with the annotation attached,
 * as the user's own message, and once the server holds it writes "I've
 * assigned this to my Agent" on the annotation.
 */
import { newId, t, type ChatAttachedChip, type ChatSpaceContext } from '@breatic/shared';

import { agentTitle, assignedSnapshot, writeAssignmentReply } from '@web/features/annotation-assign/assignment-reply';
import { chatAttachments } from '@web/stores/chat-attachments';
import { chatLive } from '@web/stores/chat-live';
import { conversationRuntime } from '@web/stores/conversation-runtime';
import { useUIStore } from '@web/stores/ui';

/** One assignment. */
export interface Assignment {
  projectId: string;
  /** The chosen Agent's conversation. */
  conversationId: string;
  /** The annotation, from `annotationChip`. */
  chip: ChatAttachedChip;
  /** The user's Spaces, read as a send from the box reads them; null when the server's limits could not be read. */
  readSpaces: () => Promise<ChatSpaceContext | null>;
}

/**
 * Assign an annotation to an Agent: open the Agent column on it, send it the
 * annotation, and write the assigned reply once the server holds the message.
 * @param assignment - What is assigned, and to whom.
 * @returns Once the message was answered and the reply landed or failed.
 */
export async function assignToAgent(assignment: Assignment): Promise<void> {
  const { projectId, conversationId, chip } = assignment;
  const snapshot = assignedSnapshot(chip);
  if (snapshot === null) return;
  const knownAs = agentTitle(projectId, conversationId) ?? null;
  // Read at the press, as a send from the box reads them.
  const spaces = await assignment.readSpaces();
  useUIStore.getState().setChatPanelCollapsed(false);
  // An Agent that cannot be opened has been said by now; one the user moved on from still gets the message.
  if ((await conversationRuntime.switchTo(projectId, conversationId)) === 'failed') return;
  if (spaces === null) {
    chatAttachments.say({ key: 'sendUnavailable' });
    return;
  }
  const messageId = newId();
  const outcome = await chatLive.send(
    { projectId, conversationId, words: t('annotation.assign.instruction'), chips: [chip], spaces, id: messageId },
    { keepDraft: true },
  );
  if (outcome === 'sent') await writeAssignmentReply({ projectId, conversationId, messageId, snapshot, kind: 'assigned', knownAs });
}
