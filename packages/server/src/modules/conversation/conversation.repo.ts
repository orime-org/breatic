// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Conversation repository — data access for the conversations table.
 *
 * Messages live in their own table; see conversation-message.repo.ts.
 *
 * Every read/write filters on `deleted_at IS NULL` — soft-deleted
 * conversations are invisible to the rest of the app. Cascade deletion
 * of owned children lives in {@link cascadeDeleteConversations}.
 */

import { and, eq, lt, asc, desc, isNull, inArray, sql, type SQL } from "drizzle-orm";
import { db, type ActivityCursor } from "@breatic/core";
import {
  conversations,
  conversationAttachments,
  conversationMemories,
  memoryHistoryEntries,
  studioAssets,
} from "@breatic/core";
import type { DbTx } from "@breatic/core";
import { cascadeDeleteMessages } from "@server/modules/conversation/conversation-message.repo.js";
import { softDeleteConversationEntries } from "@server/modules/memory/memory.repo.js";
import { CONVERSATION_TITLE_MAX_CHARS } from "@breatic/shared";
import type { AgentAvatar, AgentAvatarColor, AgentRole, AgentRolePresetKey, ConversationEntity } from "@breatic/shared";

/**
 * Transaction handle type, inferred from {@link db.transaction}'s callback.
 *
 * Used by {@link cascadeDeleteConversations} so the helper can be reused
 * across different transactions (single-conversation soft delete vs.
 * project-scoped cascade) without the helper owning its own transaction.
 */
// Re-exported so the 5 server repos/services that compose a caller-
// provided `tx` keep importing DbTx from here (it now lives in core).
export type { DbTx };

type ConversationRow = typeof conversations.$inferSelect;

/**
 * The Agent's picture a row stands for: an uploaded picture over an emoji over
 * the default (inner#2250).
 * @param row - The row.
 * @param pictureUrl - The address of its uploaded picture, when it has a live one.
 * @returns The avatar.
 * @throws {never} Never.
 */
function avatarOf(row: ConversationRow, pictureUrl: string | null): AgentAvatar {
  if (pictureUrl !== null) return { kind: "image", url: pictureUrl };
  if (row.avatarEmoji !== null) return { kind: "emoji", emoji: row.avatarEmoji };
  return { kind: "default" };
}

/**
 * The Agent's role a row stands for; the migration's CHECKs keep the two
 * columns from both holding and the preset among the known keys.
 * @param row - The row.
 * @returns The role.
 * @throws {never} Never.
 */
function roleOf(row: ConversationRow): AgentRole {
  if (row.rolePreset !== null) return { kind: "preset", key: row.rolePreset as AgentRolePresetKey };
  if (row.rolePrompt !== null) return { kind: "custom", prompt: row.rolePrompt };
  return { kind: "general" };
}

/**
 * Convert a Drizzle row to a ConversationEntity.
 * @param row - Raw `conversations` table row from a Drizzle select
 * @param pictureUrl - The address of its uploaded avatar, from the joined asset row
 * @returns The mapped domain entity (keeps `$inferSelect` out of callers)
 * @throws {never} Never.
 */
function toEntity(row: ConversationRow, pictureUrl: string | null = null): ConversationEntity {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    projectId: row.projectId,
    lastConsolidatedTurn: row.lastConsolidatedTurn,
    agentModel: row.agentModel,
    sortOrder: row.sortOrder,
    avatar: avatarOf(row, pictureUrl),
    role: roleOf(row),
    // The migration's CHECK keeps the column inside the palette.
    avatarColor: row.avatarColor as AgentAvatarColor,
    uploadingAvatar: row.avatarPendingKey !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

/** What every read here selects: the row, and the address of its uploaded avatar for {@link toEntity}. */
const withPicture = { row: conversations, pictureUrl: studioAssets.fileUrl };

/**
 * The join to a conversation's uploaded avatar, when it has a live one.
 * @returns The join condition.
 * @throws {never} Never.
 */
function pictureJoin(): SQL | undefined {
  return and(eq(studioAssets.id, conversations.avatarAssetId), isNull(studioAssets.deletedAt));
}

/** What a new conversation is created with (inner#2250). */
export interface NewConversation {
  userId: string;
  projectId: string;
  /** The model it starts on (#1363): the owner's last pick, or the default. */
  agentModel: string;
  /** Its place in the owner's order. */
  sortOrder: number;
  avatarColor: AgentAvatarColor;
  /** The name chosen in the new-Agent dialog; absent leaves it to the first message. */
  title?: string | undefined;
  avatarEmoji?: string | undefined;
  role?: AgentRole | undefined;
}

/**
 * The role columns for a role: a default role's key, the user's own words, or
 * neither for the general Agent.
 * @param role - The role.
 * @returns The two columns.
 * @throws {never} Never.
 */
function roleColumns(role: AgentRole): { rolePreset: string | null; rolePrompt: string | null } {
  if (role.kind === "preset") return { rolePreset: role.key, rolePrompt: null };
  if (role.kind === "custom") return { rolePreset: null, rolePrompt: role.prompt };
  return { rolePreset: null, rolePrompt: null };
}

/**
 * Create a new conversation.
 *
 * Without a title it has no name yet: one arrives later, from the first thing
 * said in it or from its owner. A placeholder stored in the column would be
 * indistinguishable from a title someone chose.
 * @param fields - What it is created with
 * @param tx - The transaction holding the owner's order ({@link lockOrder})
 * @returns The newly created conversation entity
 * @throws {Error} When the database rejects the insert.
 */
export async function createConversation(fields: NewConversation, tx?: DbTx): Promise<ConversationEntity> {
  const { title, avatarEmoji, role, ...rest } = fields;
  const rows = await (tx ?? db)
    .insert(conversations)
    .values({
      ...rest,
      ...(title === undefined ? {} : { title: [...title].slice(0, CONVERSATION_TITLE_MAX_CHARS).join("") }),
      ...(avatarEmoji === undefined ? {} : { avatarEmoji }),
      ...(role === undefined ? {} : roleColumns(role)),
    })
    .returning();
  return toEntity(rows[0]!);
}

/** One live conversation's place in its owner's order, as {@link lockOrder} reads it. */
export interface OrderedConversation {
  id: string;
  sortOrder: number;
  avatarColor: AgentAvatarColor;
}

/**
 * Lock every one of a user's conversations in a project and read the live
 * ones in their order, top first (inner#2250 design 7, the move lock).
 *
 * The lock's condition names only the owner and the project, which no writer
 * changes, so a row is never skipped by the re-check after a wait; deleted
 * rows are locked too and left out of the answer. Rows are locked by id, so
 * two lockers take them in one order. The order is read by a second statement,
 * after every lock is held, so a conversation a concurrent create committed
 * while this one waited is in it.
 * @param tx - The transaction the locks live as long as
 * @param userId - Their owner
 * @param projectId - Their project
 * @returns The live conversations, by `sort_order` then id
 * @throws {Error} When the database cannot be read.
 */
export async function lockOrder(tx: DbTx, userId: string, projectId: string): Promise<OrderedConversation[]> {
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.userId, userId), eq(conversations.projectId, projectId)))
    .orderBy(conversations.id)
    .for("update");
  const rows = await tx
    .select({ id: conversations.id, sortOrder: conversations.sortOrder, avatarColor: conversations.avatarColor })
    .from(conversations)
    .where(and(...liveInProject(userId, projectId)))
    .orderBy(asc(conversations.sortOrder), asc(conversations.id));
  return rows.map((r) => ({ ...r, avatarColor: r.avatarColor as AgentAvatarColor }));
}

/**
 * Number the given conversations 0, 1, 2… in the order given. `updated_at`
 * stays: moving an Agent is not using it.
 * @param tx - The transaction holding {@link lockOrder}
 * @param ids - Every live conversation of the set, top first
 * @throws {Error} When the database rejects the write.
 */
export async function rewriteOrder(tx: DbTx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  await tx.execute(sql`
    UPDATE conversations c SET sort_order = (v.ord - 1)::int, updated_at = c.updated_at
    FROM unnest(ARRAY[${list}]::uuid[]) WITH ORDINALITY AS v(id, ord)
    WHERE c.id = v.id AND c.sort_order IS DISTINCT FROM (v.ord - 1)::int
  `);
}

/**
 * Record the model a live conversation is answered by (#1363).
 *
 * `updated_at` is left where it is: it orders the list as "last used", and
 * picking a model is not using the conversation.
 * @param id - Conversation UUID.
 * @param agentModel - The model.
 * @param options - How the write is made.
 * @param options.tx - The transaction to run inside, when the caller has one.
 * @param options.ifStill - What the caller read, when the write applies only
 *   while the conversation still holds it, so a pick saved since then stands.
 * @param options.ifStill.agentModel - The model the caller read.
 */
export async function setAgentModel(
  id: string,
  agentModel: string,
  options: { tx?: DbTx; ifStill?: { agentModel: string | null } } = {},
): Promise<void> {
  const { tx, ifStill } = options;
  await (tx ?? db)
    .update(conversations)
    .set({ agentModel, updatedAt: sql`${conversations.updatedAt}` })
    .where(
      and(
        eq(conversations.id, id),
        isNull(conversations.deletedAt),
        ifStill === undefined ? undefined : sql`${conversations.agentModel} IS NOT DISTINCT FROM ${ifStill.agentModel}`,
      ),
    );
}

/**
 * Get a conversation by ID (excludes soft-deleted).
 * @param id - Conversation UUID to look up
 * @returns The conversation entity, or null if not found or soft-deleted
 */
export async function getConversation(id: string): Promise<ConversationEntity | null> {
  const rows = await db.select(withPicture).from(conversations).leftJoin(studioAssets, pictureJoin())
    .where(and(eq(conversations.id, id), isNull(conversations.deletedAt)))
    .limit(1);
  return rows[0] ? toEntity(rows[0].row, rows[0].pictureUrl) : null;
}

/**
 * One page of a user's conversations, and whether the list goes on past it.
 *
 * The flag travels with the rows rather than being worked out from their
 * count, because the count cannot tell a page that filled the window from one
 * that happened to be the last.
 */
export interface ConversationPage {
  conversations: ConversationEntity[];
  hasMore: boolean;
}

/**
 * The position a page of conversations continues from.
 *
 * A position rather than a count of rows to skip: this list is in the user's
 * own order, which moves while they page through it (a new Agent goes on top,
 * one is dragged). Counting rows then lands somewhere else than where the
 * last page ended -- a conversation comes back twice, or one is stepped over
 * and cannot be reached at all. Both columns are needed because both are in
 * the order.
 */
export interface ConversationCursor {
  sortOrder: number;
  id: string;
}

/**
 * List active (non-deleted) conversations for a user in their own order,
 * optionally scoped to a single project.
 * @param userId - Conversations are user-owned; this is the auth boundary.
 * @param opts - Optional project scope and pagination window
 * @param opts.projectId - When set, restricts to conversations belonging
 *   to that project. ChatPanel passes the active space's project id so
 *   it doesn't have to client-side-filter a paginated response (which
 *   silently dropped the target when it sat past page boundary).
 * @param opts.limit - How many conversations this page holds
 * @param opts.after - Where the previous page stopped; omitted for the first
 * @returns The page, and whether the list goes on past it
 */
export async function listConversations(
  userId: string,
  opts: { projectId?: string; limit: number; after?: ConversationCursor },
): Promise<ConversationPage> {
  const { projectId, limit, after } = opts;
  const conditions = [eq(conversations.userId, userId), isNull(conversations.deletedAt)];
  if (projectId !== undefined) {
    conditions.push(eq(conversations.projectId, projectId));
  }
  if (after !== undefined) {
    // Everything ordered after the row the last page ended on, compared as a
    // pair: rows sharing an order (from before a move rewrote it) are told
    // apart by id rather than repeated or skipped as a block.
    conditions.push(sql`(${conversations.sortOrder}, ${conversations.id}) > (${after.sortOrder}::int, ${after.id}::uuid)`);
  }
  // One past the page, which is the only way to answer "is there more" without
  // a second query. A full page is not evidence of more and a short one is not
  // evidence of the end -- both are what a page exactly the size of the
  // remainder looks like.
  const rows = await db.select(withPicture).from(conversations).leftJoin(studioAssets, pictureJoin())
    .where(and(...conditions))
    // Two keys, and the second is not decoration: it is what makes the order
    // total, and a cursor into an order that is not stable points at nothing
    // in particular.
    .orderBy(asc(conversations.sortOrder), asc(conversations.id))
    .limit(limit + 1);
  return {
    conversations: rows.slice(0, limit).map((r) => toEntity(r.row, r.pictureUrl)),
    hasMore: rows.length > limit,
  };
}

/** One of a user's conversations, with how many turns it holds and where a page after it starts. */
export interface ConversationWithTurns {
  conversation: ConversationEntity;
  /** The highest turn index among its live messages; 0 when it has none. */
  turns: number;
  /** `updated_at` as text, at the precision the column stores, for a cursor. */
  cursorAt: string;
}

/**
 * The conditions of a user's live conversations in one project.
 * @param userId - Their owner.
 * @param projectId - The project.
 * @returns The conditions, for a `where`.
 */
function liveInProject(userId: string, projectId: string): SQL[] {
  return [
    eq(conversations.userId, userId),
    eq(conversations.projectId, projectId),
    isNull(conversations.deletedAt),
  ];
}

/**
 * One page of a user's live conversations in a project, newest update first,
 * each with how many turns it holds (inner#1469).
 * @param userId - Their owner.
 * @param projectId - The project.
 * @param opts - The page.
 * @param opts.limit - How many the page holds.
 * @param opts.after - Where the previous page stopped: the last row's
 *   `updated_at` as text (in the cursor's `createdAt`) and its id.
 * @returns The page, and whether the list goes on past it.
 */
export async function listWithTurnCounts(
  userId: string,
  projectId: string,
  opts: { limit: number; after?: ActivityCursor },
): Promise<{ rows: ConversationWithTurns[]; hasMore: boolean }> {
  const { limit, after } = opts;
  const conditions = liveInProject(userId, projectId);
  if (after !== undefined) {
    // The text cursor, not a Date: the column keeps microseconds.
    conditions.push(
      sql`(${conversations.updatedAt}, ${conversations.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
    );
  }
  const rows = await db
    .select({
      row: conversations,
      pictureUrl: studioAssets.fileUrl,
      cursorAt: sql<string>`${conversations.updatedAt}::text`,
      // Written out rather than interpolated: drizzle renders a column bare
      // inside a subquery, where `id` would name the message's own id.
      turns: sql<number>`(
        SELECT coalesce(max(m.turn_index), 0)::int FROM conversation_messages m
        WHERE m.conversation_id = conversations.id AND m.deleted_at IS NULL
      )`,
    })
    .from(conversations)
    .leftJoin(studioAssets, pictureJoin())
    .where(and(...conditions))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(limit + 1);
  return {
    rows: rows.slice(0, limit).map((r) => ({ conversation: toEntity(r.row, r.pictureUrl), turns: r.turns, cursorAt: r.cursorAt })),
    hasMore: rows.length > limit,
  };
}

/**
 * How many live conversations a user has in a project.
 * @param userId - Their owner.
 * @param projectId - The project.
 * @returns The count.
 */
export async function countInProject(userId: string, projectId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(conversations)
    .where(and(...liveInProject(userId, projectId)));
  return rows[0]?.count ?? 0;
}

/**
 * Take the right to create this user's first conversation in this project.
 *
 * Held until the surrounding transaction ends. Two tabs opening the same empty
 * project both ask "is there a conversation here?", both hear no, and both
 * create one — leaving the user looking at a list with two empty conversations
 * in it. This makes the ask-then-create pair one indivisible step per (user,
 * project); the second caller waits, then finds the first one's conversation.
 *
 * An advisory lock rather than a row lock, because at this moment there is no
 * row to lock — that is the whole problem. The two ids are hashed into the
 * lock's two integer halves; a collision between unrelated pairs costs a brief
 * wait and nothing else, since the lock guards a check that is repeated inside
 * it anyway.
 * @param tx - Transaction handle; the lock lives as long as it does
 * @param userId - Owner the lock is scoped to
 * @param projectId - Project the lock is scoped to
 */
export async function lockChatCreation(
  tx: DbTx,
  userId: string,
  projectId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${projectId}))`,
  );
}

/**
 * The conversation this user spoke in most recently in this project.
 *
 * `updated_at` is set when something is said and left alone by a rename, a
 * move or a profile change, so it already means "last spoken in, or created
 * if never spoken in". The list is in the user's own order instead
 * (inner#2250), and the page scrolls to this one wherever it sits.
 *
 * The id is the final ordering key so the answer never wobbles between two
 * conversations sharing a timestamp — without it, the same user refreshing
 * twice could land somewhere different each time.
 * @param userId - Owner whose conversations to consider
 * @param projectId - Project to look in
 * @param tx - Optional transaction handle, so the caller can read inside the
 *   same transaction that holds the creation lock
 * @returns The most recently used conversation, or null when there is none
 */
export async function findMostRecentlyUsed(
  userId: string,
  projectId: string,
  tx?: DbTx,
): Promise<ConversationEntity | null> {
  const rows = await (tx ?? db).select(withPicture).from(conversations).leftJoin(studioAssets, pictureJoin())
    .where(and(...liveInProject(userId, projectId)))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(1);

  return rows[0] ? toEntity(rows[0].row, rows[0].pictureUrl) : null;
}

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
 */
export async function cascadeDeleteConversations(
  tx: DbTx,
  convIds: readonly string[],
  now: Date = new Date(),
): Promise<void> {
  if (convIds.length === 0) return;

  const ids = [...convIds];

  // Lock the parents FIRST. An append holds this same row FOR UPDATE while it
  // computes a turn index and inserts, and it touches a different table — so
  // without this, the delete stamps the messages that exist at that instant,
  // the append then inserts a live one, and the conversation ends up deleted
  // with a live message under it. Measured at 39 of 40 attempts, because the
  // delete's own parent UPDATE parks behind the append's lock and therefore
  // lands after it. Taking the lock up front makes the two serialise: the
  // append either finishes first and gets stamped with the rest, or finds the
  // conversation gone and refuses.
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(inArray(conversations.id, ids))
    .orderBy(conversations.id)
    .for("update");

  await cascadeDeleteMessages(tx, ids, now);

  await tx
    .update(conversationAttachments)
    .set({ deletedAt: now })
    .where(
      and(
        inArray(conversationAttachments.conversationId, ids),
        isNull(conversationAttachments.deletedAt),
      ),
    );

  await tx
    .update(conversationMemories)
    .set({ deletedAt: now })
    .where(
      and(
        inArray(conversationMemories.conversationId, ids),
        isNull(conversationMemories.deletedAt),
      ),
    );

  await tx
    .update(memoryHistoryEntries)
    .set({ deletedAt: now })
    .where(
      and(
        inArray(memoryHistoryEntries.conversationId, ids),
        isNull(memoryHistoryEntries.deletedAt),
      ),
    );

  // The conversation's own memory entries go with it; the member's Project
  // entries written from it stay, since they belong to the Project.
  await softDeleteConversationEntries(tx, ids, now);

  await tx
    .update(conversations)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        inArray(conversations.id, ids),
        isNull(conversations.deletedAt),
      ),
    );
}

/**
 * Soft-delete a conversation and its owned children atomically.
 *
 * Wraps {@link cascadeDeleteConversations} in a single-statement
 * transaction. Safe to call on an already-deleted conversation (no-op).
 * @param id - Conversation UUID to soft-delete
 */
export async function softDeleteConversation(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await cascadeDeleteConversations(tx, [id]);
  });
}

/**
 * Give a conversation a name, but only if it has none.
 *
 * One statement, because "does it have one?" and "give it one" asked
 * separately are two moments with room between them: a user who names a new
 * conversation and then speaks in it sends two requests, and whichever order
 * the database commits them in, the answer must be the same -- the name they
 * chose. The condition is in the `WHERE`, so the write either happens against
 * a conversation that still has no name or does not happen at all.
 * @param id - Conversation UUID to name
 * @param title - The name to give it; cut to what the column stores
 * @returns The name it goes by now, or null when it is not there any more
 */
export async function nameIfUnnamed(id: string, title: string): Promise<string | null> {
  const cut = [...title].slice(0, CONVERSATION_TITLE_MAX_CHARS).join("");
  // `updated_at` set to itself for the same reason as in `updateTitle`:
  // naming a conversation is not using it.
  const [named] = await db
    .update(conversations)
    .set({ title: cut, updatedAt: sql`${conversations.updatedAt}` })
    .where(
      and(
        eq(conversations.id, id),
        isNull(conversations.deletedAt),
        isNull(conversations.title),
      ),
    )
    .returning({ title: conversations.title });
  if (named) return named.title;
  // Nothing was written, so either it has a name already or it is gone. One
  // more read tells the caller which, and what that name is.
  const held = await getConversation(id);
  return held?.title ?? null;
}

/** What an edit of an Agent changes; a field left out stays as it is (inner#2250). */
export interface ProfilePatch {
  title?: string | undefined;
  /** An emoji, or null for the default avatar; either drops an uploaded picture and any upload on its way. */
  avatarEmoji?: string | null | undefined;
  role?: AgentRole | undefined;
}

/**
 * Change a conversation's name, emoji or role. No-op when the conversation is
 * soft-deleted -- filtering on `isNull(deletedAt)` means concurrent deletion
 * wins.
 * @param id - Conversation UUID
 * @param patch - What changes; the title is cut to what the column stores
 * @returns The conversation as it now stands, or null when it is gone
 * @throws {Error} When the database rejects the write.
 */
export async function updateProfile(id: string, patch: ProfilePatch): Promise<ConversationEntity | null> {
  const { title, avatarEmoji, role } = patch;
  // `updated_at` is what decides which conversation an open lands on, and
  // editing one is not using it. Set to itself, and that is load-bearing: the
  // column carries `$onUpdate`, which drizzle applies to every update that
  // does not name the column.
  const updated = await db
    .update(conversations)
    .set({
      updatedAt: sql`${conversations.updatedAt}`,
      // Counted in characters, because that is what the column counts:
      // `slice` counts UTF-16 code units and could cut between the halves of
      // one character.
      ...(title === undefined ? {} : { title: [...title].slice(0, CONVERSATION_TITLE_MAX_CHARS).join("") }),
      ...(avatarEmoji === undefined ? {} : { avatarEmoji, avatarAssetId: null, avatarPendingKey: null }),
      ...(role === undefined ? {} : roleColumns(role)),
    })
    .where(and(eq(conversations.id, id), isNull(conversations.deletedAt)))
    .returning({ id: conversations.id });
  return updated.length === 0 ? null : getConversation(id);
}

/**
 * A user's live conversations in a project, each with whether a turn was
 * answered after the newest turn the user has seen (inner#2250).
 * @param userId - Their owner
 * @param projectId - The project
 * @returns Each conversation's id and whether it holds a new result
 * @throws {Error} When the database cannot be read.
 */
export async function readMarks(userId: string, projectId: string): Promise<Array<{ id: string; unread: boolean }>> {
  return db
    .select({
      id: conversations.id,
      // Written out rather than interpolated, as in `listWithTurnCounts`.
      unread: sql<boolean>`coalesce((
        SELECT max(m.turn_index) FROM conversation_messages m
        WHERE m.conversation_id = conversations.id AND m.role = 'assistant' AND m.deleted_at IS NULL
      ), 0) > ${conversations.readTurnIndex}`,
    })
    .from(conversations)
    .where(and(...liveInProject(userId, projectId)));
}

/**
 * Mark a conversation read up to its newest answered turn, and say whether
 * that moved the mark. Never moves it back; `updated_at` stays.
 * @param id - Conversation UUID
 * @returns True when the mark moved
 * @throws {Error} When the database rejects the write.
 */
export async function markReadToNewestAnswer(id: string): Promise<boolean> {
  const newest = sql`coalesce((
    SELECT max(m.turn_index) FROM conversation_messages m
    WHERE m.conversation_id = conversations.id AND m.role = 'assistant' AND m.deleted_at IS NULL
  ), 0)`;
  const moved = await db
    .update(conversations)
    .set({ readTurnIndex: sql`${newest}`, updatedAt: sql`${conversations.updatedAt}` })
    .where(and(eq(conversations.id, id), isNull(conversations.deletedAt), sql`${newest} > ${conversations.readTurnIndex}`))
    .returning({ id: conversations.id });
  return moved.length > 0;
}

/**
 * Move the consolidation watermark forward, and say whether it moved.
 *
 * The comparison is the concurrency control. A fold reads the entries and
 * the watermark, and writes its operations against what it read; two tabs on
 * one conversation each fold from the same watermark. Moving only from the
 * watermark the fold read means the second one writes nothing, so the same
 * turns are never folded into entries twice, and never backwards. It is what
 * makes "everything under the watermark is in memory" hold without a lock.
 *
 * `updated_at` is left where it is, and that is load-bearing. It orders the
 * list and decides which conversation an open lands on, and what it means
 * there is "last used" — consolidating memory is bookkeeping this user
 * never asked for and cannot see. Touching it would lift a conversation they
 * have not opened in weeks to the top of their list.
 * @param id - Conversation UUID to update.
 * @param from - The watermark the caller read.
 * @param turn - The watermark to move to.
 * @param tx - The transaction to run inside, when the caller has one.
 * @returns True when this call moved it; false when it was no longer where the caller read it.
 */
export async function advanceConsolidatedTurn(
  id: string,
  from: number,
  turn: number,
  tx?: DbTx,
): Promise<boolean> {
  const moved = await (tx ?? db)
    .update(conversations)
    .set({ lastConsolidatedTurn: turn, updatedAt: sql`${conversations.updatedAt}` })
    .where(
      and(
        eq(conversations.id, id),
        isNull(conversations.deletedAt),
        eq(conversations.lastConsolidatedTurn, from),
        lt(conversations.lastConsolidatedTurn, turn),
      ),
    )
    .returning({ id: conversations.id });
  return moved.length > 0;
}
