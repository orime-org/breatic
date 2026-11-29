// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An Agent's uploaded avatar on its `conversations` row (inner#2250 design
 * 10.1): the upload it waits for and the picture it points at.
 *
 * Here rather than in the server's conversation repository because the
 * registration that lands the picture runs in whichever service pulls the
 * upload's completion message, the worker included, and the worker cannot
 * load server code. These writes touch only `avatar_pending_key` and
 * `avatar_asset_id` (and drop the emoji the picture replaces); everything
 * else on the row is the server repository's.
 *
 * `updated_at` is set to itself on every write: it means "last spoken in",
 * and the column's `$onUpdate` would move it otherwise.
 */

import { and, eq, isNull, sql } from "drizzle-orm";
import { conversations, db, type DbTx } from "@breatic/core";

/**
 * The conditions of a live conversation of this user.
 * @param conversationId - The conversation.
 * @param userId - Its owner.
 * @returns The condition.
 * @throws {never} Never.
 */
function liveOwned(conversationId: string, userId: string): ReturnType<typeof and> {
  return and(eq(conversations.id, conversationId), eq(conversations.userId, userId), isNull(conversations.deletedAt));
}

/**
 * Make an upload the avatar the conversation waits for; a later ticket
 * overwrites an earlier one.
 * @param conversationId - The conversation.
 * @param userId - Its owner.
 * @param storageKey - The upload's key.
 * @param tx - The ticket's transaction.
 * @returns False when no live conversation of this user matched.
 * @throws {Error} When the database rejects the write.
 */
export async function markAvatarPending(conversationId: string, userId: string, storageKey: string, tx: DbTx): Promise<boolean> {
  const rows = await tx
    .update(conversations)
    .set({ avatarPendingKey: storageKey, updatedAt: sql`${conversations.updatedAt}` })
    .where(liveOwned(conversationId, userId))
    .returning({ id: conversations.id });
  return rows.length > 0;
}

/**
 * Point the conversation at a registered picture while it still waits for
 * this upload, and stop waiting.
 * @param conversationId - The conversation.
 * @param userId - Its owner.
 * @param storageKey - The registering upload's key.
 * @param assetId - The registered row.
 * @param tx - The registering transaction.
 * @throws {Error} When the database rejects the write.
 */
export async function landAvatar(conversationId: string, userId: string, storageKey: string, assetId: string, tx: DbTx): Promise<void> {
  await tx
    .update(conversations)
    .set({ avatarAssetId: assetId, avatarEmoji: null, avatarPendingKey: null, updatedAt: sql`${conversations.updatedAt}` })
    .where(and(liveOwned(conversationId, userId), eq(conversations.avatarPendingKey, storageKey)));
}

/**
 * Point the conversation at a picture its studio already holds, and stop
 * waiting for any upload.
 * @param conversationId - The conversation.
 * @param userId - Its owner.
 * @param assetId - The row.
 * @param tx - The caller's transaction.
 * @returns False when no live conversation of this user matched.
 * @throws {Error} When the database rejects the write.
 */
export async function pointAvatar(conversationId: string, userId: string, assetId: string, tx: DbTx): Promise<boolean> {
  const rows = await tx
    .update(conversations)
    .set({ avatarAssetId: assetId, avatarEmoji: null, avatarPendingKey: null, updatedAt: sql`${conversations.updatedAt}` })
    .where(liveOwned(conversationId, userId))
    .returning({ id: conversations.id });
  return rows.length > 0;
}

/**
 * Stop waiting for an avatar upload, only while it is still the one waited for.
 * @param conversationId - The conversation.
 * @param storageKey - The voided upload's key.
 * @param tx - The voiding transaction.
 * @throws {Error} When the database rejects the write.
 */
export async function releaseAvatarPending(conversationId: string, storageKey: string, tx: DbTx): Promise<void> {
  await tx
    .update(conversations)
    .set({ avatarPendingKey: null, updatedAt: sql`${conversations.updatedAt}` })
    .where(and(eq(conversations.id, conversationId), eq(conversations.avatarPendingKey, storageKey)));
}

/**
 * The project of a live conversation of this user.
 * @param conversationId - The conversation.
 * @param userId - Its owner.
 * @returns The project id, or null when there is no such conversation.
 * @throws {Error} When the database cannot be read.
 */
export async function projectOf(conversationId: string, userId: string): Promise<string | null> {
  const rows = await db
    .select({ projectId: conversations.projectId })
    .from(conversations)
    .where(liveOwned(conversationId, userId))
    .limit(1);
  return rows[0]?.projectId ?? null;
}
