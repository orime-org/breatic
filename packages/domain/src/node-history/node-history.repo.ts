// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Node history repository — data access for the node_history table.
 *
 * Each entry represents a content change on a canvas node: successful
 * or failed AIGC generation, or manual user upload. Queried by nodeId
 * ordered by created_at desc.
 */

import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { db, inList } from "@breatic/core";
import { nodeHistory, projects, studios } from "@breatic/core";
import { redactText, type AssetMediaFacts, type DraftInfo, type NodeHistoryEntity, type NodeMediaNumbers, type PoseScene } from "@breatic/shared";

/**
 * Read successful history provenance in immutable-id order for backfill.
 * @param cursor - The last emitted history identity, or the first page.
 * @param limit - The configured bounded batch size.
 * @returns Live successful rows, retaining text rows for provenance reporting.
 * @throws {Error} When the database read fails.
 */
export async function scanSuccessfulMediaHistory(cursor: string | null, limit: number): Promise<NodeHistoryEntity[]> {
  const rows = await db.select().from(nodeHistory).where(and(
    eq(nodeHistory.status, "success"), isNull(nodeHistory.deletedAt), cursor === null ? undefined : gt(nodeHistory.id, cursor),
  )).orderBy(nodeHistory.id).limit(limit);
  return rows.map((row) => toEntity(row));
}

/** What one copied node holds, for its history. */
export interface NodeCopy {
  nodeId: string;
  /** A medium's address, or a text node's words. */
  content: string;
  thumbnailUrl?: string;
  metadata?: { draft?: DraftInfo; pose?: PoseScene };
  /** The media numbers it landed with; none for words. */
  media?: NodeMediaNumbers;
}

/**
 * Convert a Drizzle row to a NodeHistoryEntity.
 * @param row - The raw Drizzle row selected from the `node_history` table.
 * @param operatorName - Operator display name from the studios join, if any.
 *   Defaults to `null` — the write paths do not join, only `listByNode` does.
 * @returns The mapped `NodeHistoryEntity`.
 */
function toEntity(
  row: typeof nodeHistory.$inferSelect,
  operatorName: string | null = null,
): NodeHistoryEntity {
  return {
    id: row.id,
    projectId: row.projectId,
    nodeId: row.nodeId,
    userId: row.userId,
    operatorName,
    entryType: row.entryType as "generation" | "upload" | "snapshot",
    status: row.status as "success" | "failed",
    content: row.content,
    thumbnailUrl: row.thumbnailUrl,
    errorMessage: row.errorMessage,
    taskId: row.taskId,
    metadata: (row.metadata ?? {}),
    mediaWidth: row.mediaWidth,
    mediaHeight: row.mediaHeight,
    duration: row.durationSeconds,
    mimeType: row.mimeType,
    size: row.sizeBytes,
    createdAt: row.createdAt,
  };
}

/**
 * The column values for a result's media numbers (#2184).
 * @param media - The numbers the result landed on the node with.
 * @returns The five columns.
 */
function mediaColumns(media: NodeMediaNumbers): {
  mediaWidth: number | null;
  mediaHeight: number | null;
  durationSeconds: number | null;
  mimeType: string | null;
  sizeBytes: number | null;
} {
  return {
    mediaWidth: media.width,
    mediaHeight: media.height,
    durationSeconds: media.duration,
    mimeType: media.mimeType,
    sizeBytes: media.size,
  };
}

/**
 * Record a failed generation. A failed row holds no content, so the
 * one-row-per-content index never applies to it; a success row goes
 * through one of the `*IfAbsent` writers, which resolve onto the row already
 * holding that content, or, on a node with no history yet, through
 * {@link createFirstRows}.
 * @param data - Entry fields.
 * @param data.projectId - ID of the project owning the node.
 * @param data.nodeId - ID of the canvas node this entry records a change for.
 * @param data.userId - ID of the user who triggered the generation.
 * @param data.errorMessage - Failure reason surfaced to the frontend.
 * @param data.taskId - ID of the task that failed.
 * @param data.metadata - Arbitrary entry metadata (model, params, etc.).
 * @returns The inserted entity
 */
export async function createFailure(data: {
  projectId: string;
  nodeId: string;
  userId: string;
  errorMessage: string;
  taskId: string;
  metadata?: Record<string, unknown>;
}): Promise<NodeHistoryEntity> {
  const rows = await db
    .insert(nodeHistory)
    .values({
      projectId: data.projectId,
      nodeId: data.nodeId,
      userId: data.userId,
      entryType: "generation",
      status: "failed",
      // Shown in the node's history: no secret in it (inner#2244).
      errorMessage: redactText(data.errorMessage),
      taskId: data.taskId,
      metadata: data.metadata ?? {},
    })
    .returning();
  return toEntity(rows[0]!);
}

/**
 * Find the live successful row a node's history holds for this content — the
 * row the partial UNIQUE from migration 0087 (project_id, node_id,
 * md5(content)) WHERE status='success' AND content IS NOT NULL AND deleted_at
 * IS NULL lets stand. The predicate repeats the index's word for word, so a
 * success insert that conflicted on content always finds what it hit.
 * @param projectId - ID of the project owning the node.
 * @param nodeId - ID of the canvas node.
 * @param content - The content to look up (URL or text).
 * @returns The live success row holding this content, or null when none does.
 */
async function findLiveSuccessByContent(
  projectId: string,
  nodeId: string,
  content: string,
): Promise<typeof nodeHistory.$inferSelect | null> {
  const rows = await db
    .select()
    .from(nodeHistory)
    .where(
      and(
        eq(nodeHistory.projectId, projectId),
        eq(nodeHistory.nodeId, nodeId),
        sql`md5(${nodeHistory.content}) = md5(${content})`,
        eq(nodeHistory.status, "success"),
        isNotNull(nodeHistory.content),
        isNull(nodeHistory.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The live row holding a content among the results of its run, when no row of the node holds it by itself: a run whose
 * one node takes every result keeps one row for the whole set (inner#2467).
 * @param projectId - The project owning the node.
 * @param nodeId - The node.
 * @param content - The content looked for.
 * @returns The set's row, or null.
 */
async function findLiveSetHolding(
  projectId: string,
  nodeId: string,
  content: string,
): Promise<typeof nodeHistory.$inferSelect | null> {
  const cell = JSON.stringify([{ status: "done", result: { content } }]);
  const rows = await db
    .select()
    .from(nodeHistory)
    .where(
      and(
        eq(nodeHistory.projectId, projectId),
        eq(nodeHistory.nodeId, nodeId),
        eq(nodeHistory.status, "success"),
        isNull(nodeHistory.deletedAt),
        sql`${nodeHistory.metadata} -> 'results' @> ${cell}::text::jsonb`,
      ),
    )
    .limit(1);
  if (rows[0] === undefined || (await findLiveSuccessByContent(projectId, nodeId, content)) !== null) return null;
  return rows[0];
}

/**
 * Which of these nodes have a live successful row.
 * @param projectId - The project owning the nodes.
 * @param nodeIds - The nodes.
 * @returns Those with one.
 * @throws {Error} When the database read fails.
 */
export async function findNodesWithSuccess(projectId: string, nodeIds: readonly string[]): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ nodeId: nodeHistory.nodeId })
    .from(nodeHistory)
    .where(
      and(
        eq(nodeHistory.projectId, projectId),
        inList(nodeHistory.nodeId, nodeIds),
        eq(nodeHistory.status, "success"),
        isNull(nodeHistory.deletedAt),
      ),
    );
  return new Set(rows.map((row) => row.nodeId));
}

/** Rows of one insert: each binds a dozen parameters, and a statement takes at most 65,535. */
const COPIES_PER_INSERT = 1000;

/**
 * Write the first rows of nodes that have none, in the order given. A content named twice for one node is kept once.
 * @param projectId - The project owning the nodes.
 * @param userId - Who made the copies.
 * @param copies - What each node holds: an upload with its media numbers, or a text node's words with none.
 * @throws {Error} When the database write fails.
 */
export async function createFirstRows(projectId: string, userId: string, copies: readonly NodeCopy[]): Promise<void> {
  for (let at = 0; at < copies.length; at += COPIES_PER_INSERT) {
    await db
      .insert(nodeHistory)
      .values(copies.slice(at, at + COPIES_PER_INSERT).map((copy, index) => ({
        projectId,
        nodeId: copy.nodeId,
        userId,
        entryType: copy.media === undefined ? "snapshot" : "upload",
        status: "success",
        content: copy.content,
        thumbnailUrl: copy.thumbnailUrl ?? null,
        metadata: copy.metadata ?? {},
        // The list pages by this instant, and `now()` is one instant for the whole statement.
        createdAt: sql`now() + ${at + index} * interval '1 microsecond'`,
        ...(copy.media !== undefined && mediaColumns(copy.media)),
      })))
      .onConflictDoNothing();
  }
}

/**
 * Turn a success insert that wrote nothing into the row that blocked it.
 * @param row - The row the follow-up lookup found, if any.
 * @returns The row.
 * @throws {Error} When no row was found — the insert conflicted on an index,
 *   so a live row holding it must exist; reaching this means the lookup and
 *   the index disagree.
 */
function conflictedRow(
  row: typeof nodeHistory.$inferSelect | null,
): typeof nodeHistory.$inferSelect {
  if (!row) {
    throw new Error("node_history insert conflicted but no live row matches it");
  }
  return row;
}

/**
 * Idempotently record a successful AIGC generation. Two partial unique indexes
 * can block the insert: (task_id, node_id) from migration 0036 — double-live
 * executions and a billed-redelivery re-record of one task — and content per
 * node from migration 0087 — a result this node's history already holds. The
 * insert names neither (`ON CONFLICT DO NOTHING`), so either one resolves to
 * the row already there, which is returned untouched.
 *
 * A billed task is recorded when its `node_tasks.node_history_id` is set: a
 * result identical to one the node already holds points at that row and writes
 * none of its own.
 * @param data - Generation fields.
 * @param data.projectId - ID of the project owning the node.
 * @param data.nodeId - ID of the canvas node the generation targets.
 * @param data.userId - ID of the user who triggered the generation.
 * @param data.content - Reference to the generated content (e.g. asset URL).
 * @param data.thumbnailUrl - Thumbnail URL for previews, if available.
 * @param data.taskId - ID of the task that produced this result.
 * @param data.resultIndex - The result's place in its run; 0 for a run of one result.
 * @param data.metadata - Arbitrary generation metadata (model, cost, params, etc.).
 * @param data.media - The media numbers the result landed on the node with.
 * @returns The inserted entity, or the pre-existing one on conflict.
 * @throws {Error} When the insert conflicted yet no live row matches it.
 */
export async function createGenerationSuccessIfAbsent(data: {
  projectId: string;
  nodeId: string;
  userId: string;
  content: string;
  thumbnailUrl?: string;
  taskId: string;
  /** The result's place in its run; 0 for a run of one result. */
  resultIndex?: number;
  metadata?: Record<string, unknown>;
  media: NodeMediaNumbers;
}): Promise<NodeHistoryEntity> {
  const resultIndex = data.resultIndex ?? 0;
  const inserted = await db
    .insert(nodeHistory)
    .values({
      projectId: data.projectId,
      nodeId: data.nodeId,
      userId: data.userId,
      entryType: "generation",
      status: "success",
      content: data.content,
      thumbnailUrl: data.thumbnailUrl ?? null,
      taskId: data.taskId,
      resultIndex,
      metadata: data.metadata ?? {},
      ...mediaColumns(data.media),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return toEntity(inserted[0]);
  const byTask = await db
    .select()
    .from(nodeHistory)
    .where(
      and(
        eq(nodeHistory.taskId, data.taskId),
        eq(nodeHistory.nodeId, data.nodeId),
        eq(nodeHistory.resultIndex, resultIndex),
        eq(nodeHistory.entryType, "generation"),
        eq(nodeHistory.status, "success"),
        isNull(nodeHistory.deletedAt),
      ),
    )
    .limit(1);
  return toEntity(
    conflictedRow(
      byTask[0] ??
        (await findLiveSuccessByContent(data.projectId, data.nodeId, data.content)),
    ),
  );
}

/**
 * Write the credits a task was billed on its generation rows, and clear the `billing: "pending"` they carried while
 * the task waited on its cost (inner#1743).
 * @param taskId - The task.
 * @param credits - What it was billed, or, with `resultIndex`, what that one result was billed.
 * @param resultIndex - The one result's place in its run (inner#2037); every row of the task when absent.
 * @param nodeId - The one node whose rows these are, on a mini-tool run writing several (inner#2082); every node's when
 *   absent.
 */
export async function updateGenerationCredits(taskId: string, credits: number, resultIndex?: number, nodeId?: string): Promise<void> {
  await db
    .update(nodeHistory)
    .set({ metadata: sql`(coalesce(${nodeHistory.metadata}, '{}'::jsonb) - 'billing') || jsonb_build_object('credits', ${credits}::numeric)` })
    .where(
      and(
        eq(nodeHistory.taskId, taskId),
        ...(resultIndex === undefined ? [] : [eq(nodeHistory.resultIndex, resultIndex)]),
        ...(nodeId === undefined ? [] : [eq(nodeHistory.nodeId, nodeId)]),
        eq(nodeHistory.entryType, "generation"),
        eq(nodeHistory.status, "success"),
        isNull(nodeHistory.deletedAt),
      ),
    );
}

/**
 * Idempotently record a successful upload. Two partial unique indexes can
 * block the insert: the granted storage key from migration 0071 — a report
 * that arrives twice (#173) — and content per node from migration 0087 —
 * content this node's history already holds, keyless or under another key
 * (#2186). The insert names neither (`ON CONFLICT DO NOTHING`); the row that
 * blocked it is looked up by the key first, then by content.
 *
 * A later arrival may carry a thumbnail the row lacks: a container that timed
 * out once still lets the upload land, and asking again can answer a frame.
 * So a conflict fills an empty thumbnail in, and never clears one.
 * @param data - Upload fields.
 * @param data.projectId - ID of the project owning the node.
 * @param data.nodeId - ID of the canvas node the upload targets.
 * @param data.userId - ID of the user who uploaded.
 * @param data.content - Canonical URL of the registered asset.
 * @param data.thumbnailUrl - Cover URL for a video; the asset's own URL for an image.
 * @param data.storageKey - The granted storage key, when this upload has one.
 * @param data.metadata - Filename, byte size and mime type.
 * @param data.media - The media numbers the upload landed on the node with.
 * @returns The stored entry plus whether this call is the one that wrote it —
 *   true only when a new row went in.
 * @throws {Error} When the insert conflicted yet no live row matches it.
 */
export async function createUploadSuccessIfAbsent(data: {
  projectId: string;
  nodeId: string;
  userId: string;
  content: string;
  thumbnailUrl?: string;
  storageKey?: string;
  metadata?: Record<string, unknown>;
  media: NodeMediaNumbers;
}): Promise<{ entry: NodeHistoryEntity; inserted: boolean }> {
  const set = await findLiveSetHolding(data.projectId, data.nodeId, data.content);
  if (set !== null) return { entry: toEntity(set), inserted: false };
  const rows = await db
    .insert(nodeHistory)
    .values({
      projectId: data.projectId,
      nodeId: data.nodeId,
      userId: data.userId,
      entryType: "upload",
      status: "success",
      content: data.content,
      thumbnailUrl: data.thumbnailUrl ?? null,
      uploadStorageKey: data.storageKey ?? null,
      metadata: data.metadata ?? {},
      ...mediaColumns(data.media),
    })
    .onConflictDoNothing()
    .returning();
  if (rows[0]) return { entry: toEntity(rows[0]), inserted: true };

  const byKey =
    data.storageKey === undefined
      ? []
      : await db
          .select()
          .from(nodeHistory)
          .where(
            and(
              eq(nodeHistory.uploadStorageKey, data.storageKey),
              eq(nodeHistory.entryType, "upload"),
              isNull(nodeHistory.deletedAt),
            ),
          )
          .limit(1);
  const existing = conflictedRow(
    byKey[0] ??
      (await findLiveSuccessByContent(data.projectId, data.nodeId, data.content)),
  );
  if (existing.thumbnailUrl !== null || data.thumbnailUrl === undefined) {
    return { entry: toEntity(existing), inserted: false };
  }
  // Only fills an empty cover: the IS NULL guard leaves a cover another
  // arrival wrote in the meantime alone.
  const filled = await db
    .update(nodeHistory)
    .set({ thumbnailUrl: data.thumbnailUrl })
    .where(and(eq(nodeHistory.id, existing.id), isNull(nodeHistory.thumbnailUrl)))
    .returning();
  return { entry: toEntity(filled[0] ?? existing), inserted: false };
}

/**
 * Record a successful snapshot — a copy of what a node holds that somebody
 * asked to keep (#2175). Content already in this node's history is not kept
 * twice (#2186): the partial UNIQUE from migration 0087 blocks the insert and
 * the row already holding it is returned untouched.
 * @param data - Snapshot fields.
 * @param data.projectId - ID of the project owning the node.
 * @param data.nodeId - ID of the canvas node the snapshot is of.
 * @param data.userId - ID of the user who asked for it.
 * @param data.content - What the node held.
 * @returns The inserted entity, or the pre-existing one holding this content.
 * @throws {Error} When the insert conflicted yet no live row matches it.
 */
export async function createSnapshotSuccessIfAbsent(data: {
  projectId: string;
  nodeId: string;
  userId: string;
  content: string;
}): Promise<NodeHistoryEntity> {
  const inserted = await db
    .insert(nodeHistory)
    .values({
      projectId: data.projectId,
      nodeId: data.nodeId,
      userId: data.userId,
      entryType: "snapshot",
      status: "success",
      content: data.content,
      metadata: {},
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return toEntity(inserted[0]);
  return toEntity(
    conflictedRow(await findLiveSuccessByContent(data.projectId, data.nodeId, data.content)),
  );
}

/**
 * List history entries for a node, ordered by most recent first.
 * @param projectId - Project UUID
 * @param nodeId - Canvas node ID — a v4 UUID minted client-side by
 *   `@breatic/shared` `newId()`, stored as text (e.g.
 *   "550e8400-e29b-41d4-a716-446655440000")
 * @param opts - Pagination and filter
 * @param opts.limit - Maximum rows to return; capped at 100. Defaults to 20.
 * @param opts.offset - Number of rows to skip for pagination. Defaults to 0.
 * @param opts.status - Optional filter to only `"success"` or `"failed"` entries.
 * @returns The page of entries plus the total count matching the filter.
 */
export async function listByNode(
  projectId: string,
  nodeId: string,
  opts: {
    limit?: number;
    offset?: number;
    status?: "success" | "failed";
  } = {},
): Promise<{ entries: NodeHistoryEntity[]; total: number }> {
  const limit = Math.min(opts.limit ?? 20, 100);
  const offset = opts.offset ?? 0;

  const whereClause = opts.status
    ? and(
        eq(nodeHistory.projectId, projectId),
        eq(nodeHistory.nodeId, nodeId),
        eq(nodeHistory.status, opts.status),
        isNull(nodeHistory.deletedAt),
      )
    : and(
        eq(nodeHistory.projectId, projectId),
        eq(nodeHistory.nodeId, nodeId),
        isNull(nodeHistory.deletedAt),
      );

  // Operator display names live on the personal studio (`users` is the pure
  // auth table), so the join targets studios(type='personal') by the row's
  // userId — the same pointer-model join the activity feed uses (renames
  // propagate; #1619). `null` when the studio was deleted.
  const [rows, countResult] = await Promise.all([
    db
      .select({ row: nodeHistory, operatorName: studios.name })
      .from(nodeHistory)
      .leftJoin(
        studios,
        and(
          eq(studios.createdByUserId, nodeHistory.userId),
          eq(studios.type, "personal"),
          isNull(studios.deletedAt),
        ),
      )
      .where(whereClause)
      .orderBy(desc(nodeHistory.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(nodeHistory)
      .where(whereClause),
  ]);

  return {
    entries: rows.map((r) => toEntity(r.row, r.operatorName)),
    total: countResult[0]?.count ?? 0,
  };
}

/**
 * Get a single history entry by ID (excludes soft-deleted).
 * @param id - UUID of the history entry to fetch.
 * @returns The `NodeHistoryEntity`, or null if not found or soft-deleted.
 */
export async function getById(id: string): Promise<NodeHistoryEntity | null> {
  const rows = await db
    .select()
    .from(nodeHistory)
    .where(and(eq(nodeHistory.id, id), isNull(nodeHistory.deletedAt)))
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
}

/**
 * Every Project not deleted whose history holds an address, archived ones
 * included: a file can be on its nodes with no Project media relation, which
 * began later than history did (inner#2379).
 * @param content - The address.
 * @returns Each Project and its Studio, in no particular order.
 * @throws {Error} When the database read fails.
 */
export async function listProjectsHoldingContent(content: string): Promise<Array<{ id: string; studioId: string }>> {
  return db.selectDistinct({ id: projects.id, studioId: projects.studioId }).from(nodeHistory)
    .innerJoin(projects, eq(projects.id, nodeHistory.projectId))
    .where(and(eq(nodeHistory.content, content), eq(nodeHistory.status, "success"), isNull(nodeHistory.deletedAt), isNull(projects.deletedAt)));
}

/**
 * Fill what a late media read found into a Project's history rows holding the
 * file's address, and into the file's cell in every row that keeps the results
 * of a run of several, each number only where there is none, so restoring
 * one puts it back on the node.
 * @param projectId - The Project.
 * @param content - The address.
 * @param media - What the read found.
 * @returns Nothing, once written.
 * @throws {Error} When the database write fails.
 */
export async function fillEmptyMedia(
  projectId: string,
  content: string,
  media: AssetMediaFacts,
): Promise<void> {
  await db.update(nodeHistory).set({
    thumbnailUrl: sql`COALESCE(${nodeHistory.thumbnailUrl}, ${media.coverUrl}::text)`,
    mediaWidth: sql`COALESCE(${nodeHistory.mediaWidth}, ${media.width}::integer)`,
    mediaHeight: sql`COALESCE(${nodeHistory.mediaHeight}, ${media.height}::integer)`,
    durationSeconds: sql`COALESCE(${nodeHistory.durationSeconds}, ${media.duration}::numeric)`,
  }).where(and(
    eq(nodeHistory.projectId, projectId), eq(nodeHistory.content, content), eq(nodeHistory.status, "success"), isNull(nodeHistory.deletedAt),
  ));

  const facts = sql`jsonb_build_object('coverUrl', ${media.coverUrl}::text, 'width', ${media.width}::integer, 'height', ${media.height}::integer, 'duration', ${media.duration}::numeric)`;
  await db.update(nodeHistory).set({
    metadata: sql`jsonb_set(${nodeHistory.metadata}, '{results}', (
      SELECT jsonb_agg(CASE WHEN cell->'result'->>'content' = ${content} THEN jsonb_set(cell, '{result}', cell->'result' || (
        SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(${facts})
        WHERE value <> 'null'::jsonb AND coalesce(cell->'result'->key, 'null'::jsonb) = 'null'::jsonb
      )) ELSE cell END ORDER BY place)
      FROM jsonb_array_elements(${nodeHistory.metadata}->'results') WITH ORDINALITY AS cells(cell, place)
    ))`,
  }).where(and(
    // Not found by the content of a node's rows: a set one node takes whole has one row, whose content is its first result (inner#2467).
    eq(nodeHistory.projectId, projectId),
    sql`${nodeHistory.metadata} @> jsonb_build_object('results', jsonb_build_array(jsonb_build_object('result', jsonb_build_object('content', ${content}::text))))`,
  ));
}
