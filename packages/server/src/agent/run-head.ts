// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a run opens with, whether our server runs it or the user's computer does (inner#1717, inner#2487). */

import { logger, withActorAdmission } from "@breatic/core";
import { chatQueue, type QueueItem } from "@server/modules/chat-queue/chat-queue.service.js";
import * as messageRepo from "@server/modules/conversation/conversation-message.repo.js";

/**
 * Take the messages a run opens with.
 *
 * What is taken goes until what is left can open the run: one answered
 * already, and an opening whose id a row no new message can take already
 * holds (only a request built by hand can carry one), which would fail on
 * every run. Only the opening is written under its own id.
 * @param run - The run that holds the conversation.
 * @param run.userId - Whose run.
 * @param run.projectId - The project, for the logs.
 * @param run.conversationId - The conversation.
 * @param run.runId - The run.
 * @param run.accessVersion - The account epoch the run was admitted under.
 * @returns The messages, none when nothing is left to run, and the turn of
 *   each one a dead run wrote a row for and never answered.
 * @throws {AccountAccessError} When the account's access ended.
 */
export async function openableHead(run: {
  userId: string;
  projectId: string;
  conversationId: string;
  runId: string;
  accessVersion: number;
}): Promise<{ taken: QueueItem[]; unansweredRows: Map<string, number> }> {
  const { userId, projectId, conversationId, runId, accessVersion } = run;
  const queue = chatQueue();
  let taken = await withActorAdmission(userId, async () => {
    await queue.discardBefore(conversationId, userId, accessVersion);
    return queue.head(conversationId, runId);
  }, accessVersion);
  while (taken.length > 0) {
    const status = await messageRepo.takenStatus(conversationId, taken.map((t) => t.id));
    const refused = (await messageRepo.messageIdRefused(conversationId, taken[0]!.id)) ? [taken[0]!.id] : [];
    if (status.answered.size === 0 && refused.length === 0) return { taken, unansweredRows: status.unansweredRows };
    if (refused.length > 0) logger.warn({ userId, projectId, conversationId, runId, messageIds: refused }, "chat_message_id_refused");
    taken = await queue.forget(conversationId, runId, [...status.answered, ...refused]);
    if (taken.length === 0) taken = await queue.head(conversationId, runId);
  }
  return { taken, unansweredRows: new Map() };
}
