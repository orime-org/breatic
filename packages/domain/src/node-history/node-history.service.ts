// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Node history service — business logic for per-node content timeline.
 *
 * Delegates persistence to the repo. Provides helpers used by the
 * Worker (on task completion/failure) and the upload endpoint.
 */

import * as repo from "@domain/node-history/node-history.repo.js";
import { NotFoundError } from "@breatic/core";
import { t } from "@breatic/shared";
import type { DraftInfo, NodeHistoryEntity, NodeMediaNumbers, NodeResultCell, PoseScene } from "@breatic/shared";

/**
 * Record a successful AIGC generation.
 *
 * Called by Worker after a task completes and its result has been
 * persisted to permanent storage.
 * @param opts - Fields describing the successful generation.
 * @param opts.projectId - ID of the project owning the node.
 * @param opts.nodeId - ID of the canvas node the generation targets.
 * @param opts.userId - ID of the user who triggered the generation.
 * @param opts.content - Reference to the generated content (e.g. asset URL).
 * @param opts.thumbnailUrl - Thumbnail URL for previews, if available.
 * @param opts.taskId - ID of the task that produced this result.
 * @param opts.resultIndex - The result's place in its run; 0 for a run of one result.
 * @param opts.metadata - Generation metadata.
 * @param opts.metadata.model - Model identifier that produced the result.
 * @param opts.metadata.credits - Credits charged for the generation. Not the
 *   dollars the service charged us: the row's chip is labelled in credits.
 * @param opts.metadata.billing - Set while the task waits on its cost (inner#1743).
 * @param opts.metadata.durationMs - How long the run took from its first start, in milliseconds.
 * @param opts.metadata.params - Provider/tool parameters used for the generation.
 * @param opts.metadata.results - A run of several results' cells as the node carries them, which a restore of this
 *   row writes back (inner#2037); absent for a run of one result.
 * @param opts.metadata.resultIndex - This row's cell in `results`.
 * @param opts.media - The media numbers the result landed on the node with
 *   (#2184).
 * @returns The row holding this result — new, or the one already there for
 *   this task or this content.
 */
export async function recordGenerationSuccess(opts: {
  projectId: string;
  nodeId: string;
  userId: string;
  content: string;
  thumbnailUrl?: string;
  taskId: string;
  /** The result's place in its run (inner#2037); 0 for a run of one result. */
  resultIndex?: number;
  metadata: {
    model?: string;
    credits?: number;
    billing?: "pending";
    durationMs?: number;
    params?: Record<string, unknown>;
    results?: NodeResultCell[];
    resultIndex?: number;
  };
  media: NodeMediaNumbers;
}): Promise<NodeHistoryEntity> {
  return repo.createGenerationSuccessIfAbsent({
    projectId: opts.projectId,
    nodeId: opts.nodeId,
    userId: opts.userId,
    content: opts.content,
    thumbnailUrl: opts.thumbnailUrl,
    taskId: opts.taskId,
    resultIndex: opts.resultIndex,
    metadata: opts.metadata,
    media: opts.media,
  });
}

/**
 * Write the credits a task waiting on its cost was billed on its generation rows (inner#1743).
 * @param taskId - The task.
 * @param credits - What it was billed, or, with `resultIndex`, what that one result was billed.
 * @param resultIndex - The one result's place in its run (inner#2037); every row of the task when absent.
 * @param nodeId - The one node whose rows these are, on a mini-tool run writing several (inner#2082); every node's when
 *   absent.
 */
export async function updateGenerationCredits(taskId: string, credits: number, resultIndex?: number, nodeId?: string): Promise<void> {
  await repo.updateGenerationCredits(taskId, credits, resultIndex, nodeId);
}

/**
 * Record a failed AIGC generation.
 *
 * Called by Worker when a task fails. The error message is surfaced
 * to the frontend for debugging and user feedback.
 * @param opts - Fields describing the failed generation.
 * @param opts.projectId - ID of the project owning the node.
 * @param opts.nodeId - ID of the canvas node the generation targeted.
 * @param opts.userId - ID of the user who triggered the generation.
 * @param opts.errorMessage - Human-readable failure reason surfaced to the frontend.
 * @param opts.taskId - ID of the task that failed.
 * @param opts.metadata - Optional generation metadata.
 * @param opts.metadata.model - Model identifier that was attempted.
 * @param opts.metadata.params - Provider/tool parameters used for the attempt.
 * @returns The created `NodeHistoryEntity`.
 */
export async function recordGenerationFailure(opts: {
  projectId: string;
  nodeId: string;
  userId: string;
  errorMessage: string;
  taskId: string;
  metadata?: {
    model?: string;
    params?: Record<string, unknown>;
  };
}): Promise<NodeHistoryEntity> {
  return repo.createFailure({
    projectId: opts.projectId,
    nodeId: opts.nodeId,
    userId: opts.userId,
    errorMessage: opts.errorMessage,
    taskId: opts.taskId,
    metadata: opts.metadata ?? {},
  });
}

/**
 * Record a manual user upload that replaces node content.
 *
 * Called after the file is persisted to storage and registered in the ledger.
 * A report that arrives twice writes one row, not one per arrival, and content
 * this node's history already holds writes none (#2186).
 * @param opts - Fields describing the uploaded content.
 * @param opts.projectId - ID of the project owning the node.
 * @param opts.nodeId - ID of the canvas node the upload replaces content on.
 * @param opts.userId - ID of the user who uploaded the file.
 * @param opts.content - Reference to the uploaded content (e.g. asset URL).
 * @param opts.thumbnailUrl - Thumbnail URL for previews, if available.
 * @param opts.storageKey - The granted storage key, when this upload has one.
 *   Omitted by the first-pass dedup hit, which moves no bytes and holds no grant.
 * @param opts.metadata - Optional upload metadata.
 * @param opts.metadata.filename - Original filename of the upload.
 * @param opts.metadata.size - Size of the uploaded file in bytes.
 * @param opts.metadata.mimeType - MIME type of the uploaded file.
 * @param opts.metadata.draft - The draft the content is, for a pasted copy of one (inner#2410, inner#2425).
 * @param opts.metadata.pose - The figures of a pose image (inner#1827), brought back with it by a restore.
 * @param opts.media - The media numbers the upload landed on the node with (#2184).
 * @returns The stored entry plus whether this call is the one that wrote it.
 *   The flag is false on a replay and when the node's history already holds
 *   this content; the project activity feed, which has no key of its own,
 *   writes only when it is true.
 */
export async function recordUpload(opts: {
  projectId: string;
  nodeId: string;
  userId: string;
  content: string;
  thumbnailUrl?: string;
  storageKey?: string;
  metadata?: {
    filename?: string;
    size?: number;
    mimeType?: string;
    draft?: DraftInfo;
    pose?: PoseScene;
  };
  media: NodeMediaNumbers;
}): Promise<{ entry: NodeHistoryEntity; inserted: boolean }> {
  return repo.createUploadSuccessIfAbsent({
    projectId: opts.projectId,
    nodeId: opts.nodeId,
    userId: opts.userId,
    content: opts.content,
    ...(opts.thumbnailUrl !== undefined && { thumbnailUrl: opts.thumbnailUrl }),
    ...(opts.storageKey !== undefined && { storageKey: opts.storageKey }),
    metadata: opts.metadata ?? {},
    media: opts.media,
  });
}

/**
 * Record a copy of what a node holds right now, because somebody asked to
 * keep it (#2175).
 *
 * A text node's words live in the canvas document, where the next edit
 * replaces them. This row is what a user comes back to when they want the
 * version they had. Words this node's history already holds are not kept a
 * second time (#2186); the row holding them is returned.
 * @param opts - Whose node, and what it held.
 * @param opts.projectId - Owning project.
 * @param opts.nodeId - The node this is a copy of.
 * @param opts.userId - Who asked for it.
 * @param opts.content - What the node held.
 * @returns The row holding this content — new, or the one already there.
 */
export async function recordSnapshot(opts: {
  projectId: string;
  nodeId: string;
  userId: string;
  content: string;
}): Promise<NodeHistoryEntity> {
  return repo.createSnapshotSuccessIfAbsent({
    projectId: opts.projectId,
    nodeId: opts.nodeId,
    userId: opts.userId,
    content: opts.content,
  });
}

/**
 * Record what a paste's copies hold: an upload for a medium, a snapshot for words. A node with no history yet, as every
 * new copy is, gets its rows in bulk; one that has some (a replacement writes on the node it changes) goes through the
 * writers that know what it already holds.
 * @param opts - Whose copies, and what they hold.
 * @param opts.projectId - Owning project.
 * @param opts.userId - Who made them.
 * @param opts.copies - Each copy, in the order they are to be listed, oldest first.
 * @throws {Error} When the history cannot be read or written.
 */
export async function recordCopies(opts: { projectId: string; userId: string; copies: readonly repo.NodeCopy[] }): Promise<void> {
  const { projectId, userId, copies } = opts;
  if (copies.length === 0) return;
  const known = await repo.findNodesWithSuccess(projectId, [...new Set(copies.map((copy) => copy.nodeId))]);
  await repo.createFirstRows(projectId, userId, copies.filter((copy) => !known.has(copy.nodeId)));
  for (const { media, ...copy } of copies.filter((each) => known.has(each.nodeId))) {
    if (media === undefined) await recordSnapshot({ projectId, userId, nodeId: copy.nodeId, content: copy.content });
    else await recordUpload({ projectId, userId, ...copy, media });
  }
}

/**
 * List history entries for a node, paginated, most recent first.
 * @param projectId - Project UUID
 * @param nodeId - Node ID (from Canvas)
 * @param opts - Pagination and optional status filter
 * @param opts.limit - Maximum rows to return; capped at 100. Defaults to 20.
 * @param opts.offset - Number of rows to skip for pagination. Defaults to 0.
 * @param opts.status - Optional filter to only `"success"` or `"failed"` entries.
 * @returns The page of entries plus the total count matching the filter.
 */
export async function listByNode(
  projectId: string,
  nodeId: string,
  opts: { limit?: number; offset?: number; status?: "success" | "failed" } = {},
): Promise<{ entries: NodeHistoryEntity[]; total: number }> {
  return repo.listByNode(projectId, nodeId, opts);
}

/**
 * Get a single history entry by ID.
 * @param id - UUID of the history entry to fetch.
 * @returns The `NodeHistoryEntity`.
 * @throws {NotFoundError} if the entry does not exist.
 */
export async function getById(id: string): Promise<NodeHistoryEntity> {
  const entry = await repo.getById(id);
  if (!entry) {
    throw new NotFoundError(t("server.canvas.history_entry_not_found"));
  }
  return entry;
}
