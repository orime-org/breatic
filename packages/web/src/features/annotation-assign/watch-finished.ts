// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * After each sync of the conversation on screen, write the finished reply of
 * every assignment in it whose turn ended normally (inner#2413 design 3.4).
 * Only a conversation that carries an assignment not yet written is read, and
 * only when what it shows or where it stands changed since it was last read.
 */
import { chatApi } from '@web/data/api/chat';
import { assignmentsOf, finishedAssignments } from '@web/features/annotation-assign/finished-assignments';
import { finishedHandled, writeFinishedReply } from '@web/features/annotation-assign/finished-reply';
import { watchChatSyncs } from '@web/stores/chat-live';
import { sessionMessages } from '@web/stores/chat-sessions';

/**
 * Start watching; the Project page holds it while it is open.
 * @returns Stops watching.
 */
export function watchFinishedAssignments(): () => void {
  const lastRead = new Map<string, string>();
  return watchChatSyncs(({ projectId, conversationId, running, awaiting }) => {
    const shown = sessionMessages(conversationId);
    if (assignmentsOf(shown).every((a) => finishedHandled(a.messageId))) return;
    const key = `${String(shown.length)}:${shown.at(-1)?.id ?? ''}:${String(running)}:${String(awaiting)}`;
    if (lastRead.get(conversationId) === key) return;
    lastRead.set(conversationId, key);
    void chatApi.readConversation(conversationId).then(
      (read) => {
        for (const found of finishedAssignments(read.messages, { running, awaiting })) {
          void writeFinishedReply({ projectId, conversationId, messageId: found.messageId, chip: found.chip });
        }
      },
      // Read again at the next sync.
      () => lastRead.delete(conversationId),
    );
  });
}
