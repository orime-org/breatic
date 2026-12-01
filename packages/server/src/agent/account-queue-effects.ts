// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { db, getAccountAccessConfig, lockActorAccess, readAccountAccess } from "@breatic/core";
import { listAccountConversationIds } from "@server/modules/conversation/conversation.repo.js";
import { chatQueue } from "@server/modules/chat-queue/chat-queue.service.js";

/**
 * Discard only queue records below the committed cutoff in bounded actor transactions.
 * @param userId - The original operation's actor.
 * @param cutoffVersion - Its immutable exclusive cutoff.
 * @throws {Error} When authority, SQL owners or any original Redis queue cannot be confirmed.
 */
export async function discardAccountAgentQueuesBefore(userId: string, cutoffVersion: number): Promise<void> {
  let afterId: string | undefined;
  const limit = getAccountAccessConfig().scan_batch;
  for (;;) {
    const page = await db.transaction(async (tx) => {
      await lockActorAccess(userId, tx);
      const access = await readAccountAccess(userId, tx);
      if (access.accessVersion !== null && access.accessVersion < cutoffVersion) throw new Error("Account cutoff has not committed");
      const ids = await listAccountConversationIds(userId, { afterId, limit, tx });
      for (const id of ids) await chatQueue().discardBefore(id, userId, cutoffVersion);
      return ids;
    });
    if (page.length < limit) return;
    afterId = page.at(-1);
  }
}
