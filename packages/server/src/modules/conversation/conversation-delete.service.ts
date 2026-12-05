// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Deleting conversations: the rows and everything they own, in one
 * transaction.
 *
 * The conversation rows are domain's (`conversationRepo`, which the worker
 * also writes); their messages, attachments and memory are this service's
 * tables, so the cascade is put together here.
 */

import { db, type DbTx } from "@breatic/core";
import { conversationRepo } from "@breatic/domain";
import * as attachmentRepo from "@server/modules/conversation/conversation-attachment.repo.js";
import { cascadeDeleteMessages } from "@server/modules/conversation/conversation-message.repo.js";
import * as memoryRepo from "@server/modules/memory/memory.repo.js";

/**
 * Cascade soft-delete: mark N conversations and their owned children as
 * deleted inside the caller-provided transaction.
 *
 * Owned children (FK `onDelete: restrict`) that are cascaded:
 *   - `conversation_messages`
 *   - `conversation_attachments`
 *   - `conversation_memories`
 *   - `memory_history_entries`
 *
 * Reference-only children (FK `onDelete: set null`) are deliberately
 * NOT touched — the row does not belong to the conversation:
 *   - `project_memory_entries.source_conversation_id` belongs to the member
 *     who wrote it, in the project it was written for
 * It keeps its link as a historical breadcrumb; list queries that
 * join `conversations WHERE deleted_at IS NULL` filter deleted sources
 * naturally.
 *
 * Every UPDATE is guarded with `isNull(deletedAt)` so re-running the
 * cascade is idempotent and never overwrites an existing timestamp.
 *
 * Must be called inside a transaction — the caller owns the atomicity
 * boundary.
 * @param tx - Transaction handle from {@link db.transaction}
 * @param convIds - Conversation UUIDs to cascade (safe with 0 entries)
 * @param now - Timestamp to stamp on every affected row (defaults to `new Date()`)
 * @throws {Error} When the database rejects a read or write.
 */
export async function cascadeDeleteConversations(
  tx: DbTx,
  convIds: readonly string[],
  now: Date = new Date(),
): Promise<void> {
  if (convIds.length === 0) return;

  const ids = [...convIds];

  // Lock the parents FIRST; see `lockForDelete` for the race it closes.
  await conversationRepo.lockForDelete(tx, ids);
  await cascadeDeleteMessages(tx, ids, now);
  await attachmentRepo.softDeleteByConversations(tx, ids, now);
  await memoryRepo.softDeleteConversationProgress(tx, ids, now);
  // The conversation's own memory entries go with it; the member's Project
  // entries written from it stay, since they belong to the Project.
  await memoryRepo.softDeleteConversationEntries(tx, ids, now);
  await conversationRepo.stampDeleted(tx, ids, now);
}

/**
 * Soft-delete a conversation and its owned children atomically.
 *
 * Wraps {@link cascadeDeleteConversations} in a single-statement
 * transaction. Safe to call on an already-deleted conversation (no-op).
 * @param id - Conversation UUID to soft-delete
 * @throws {Error} When the database rejects a read or write.
 */
export async function softDeleteConversation(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await cascadeDeleteConversations(tx, [id]);
  });
}
