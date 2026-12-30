// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Upload dedup service (asset slice 2, #1609) — the server-side business
 * rules around instant upload dedup (spec 2026-07-04-asset-layer-v1 §4.1
 * + B.2 decision 2026-07-07: same studio + same content = the SAME URL).
 *
 * Two rules live here (routes stay translation-only):
 *   - the ticket-time dedup check: a hash lookup scoped to the PROJECT's
 *     studio (attribution #1839 — never the acting user's own) with SIZE
 *     DISTRUST, so a hash claim whose declared size differs from the ledger
 *     row is refused dedup and falls through to a real upload (spec §8:
 *     never trust the client's content claim alone);
 *   - what a hit means for the node: its history row, and the event that
 *     settles the task row this request opens — no Worker reports on an
 *     upload that never happened, so nothing else would.
 */

import {
  assetRepo,
  emitNodeTaskCounts,
  nodeHistoryService,
  nodeTaskService,
} from "@breatic/domain";
import { db, getStreamRedis, logger, projectAssetReferenceService } from "@breatic/core";
import { canvasSpaceDocName } from "@breatic/shared";
import type { NodeTaskAction, NodeTaskResult, PoseScene } from "@breatic/shared";

/** A dedup hit: the canonical asset the client should reuse. */
export interface DedupHit {
  /**
   * The existing asset's ledger row. Carried because a hit is the only thing
   * this path holds that names anything hanging off that row — a video's
   * cover, which nothing else on this path can look up.
   */
  assetId: string;
  /** The existing asset's public URL (the one the node reuses — B.2). */
  fileUrl: string;
  /** The existing asset's kind (image / video / audio / document / file). */
  kind: string;
  /**
   * What the media container read off it when it was first stored. Null for a
   * medium with no such number, and for anything stored before the container
   * ran — the node falls back to measuring what it loaded.
   */
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  /**
   * What the ledger judged the row to be, and counted its bytes at. The canvas
   * gates Understand on both, so a node this hit puts content on needs them
   * for the same reason it needs the numbers above.
   */
  mimeType: string;
  sizeBytes: number;
}

/**
 * Ticket-time dedup check: does the studio the upload is charged to already
 * hold this content? A hit skips the upload entirely.
 *
 * The hash alone decides. A picture turned upright is filed with its upright
 * copy's size and the received bytes' hash, so the size a browser declares
 * for the same file never matches the row (inner#1367 §4.6). A browser that
 * forges a hash can forge a size beside it, so comparing the two never
 * stopped one; the trust placed in the hash is the recorded upload-dedup
 * trust model, scoped to one studio.
 * @param params - The dedup claim.
 * @param params.studioId - The studio the upload is charged to (for a project,
 *   its owner studio, #1839 — never the acting user's own); its content is
 *   what is searched.
 * @param params.contentHash - Client-computed sha256 hex.
 * @returns The hit to reuse, or null when the studio holds no such content.
 */
export async function checkUploadDedup(params: {
  studioId: string;
  contentHash: string;
}): Promise<DedupHit | null> {
  const existing = await assetRepo.findByStudioAndHash(
    params.studioId,
    params.contentHash,
  );
  if (!existing) return null;
  // Nothing uploads on a hit, so a row whose media was never read is read now
  // for this upload to show (inner#2379).
  await assetRepo.askMediaReadNow(existing.id);
  return {
    assetId: existing.id,
    fileUrl: existing.fileUrl,
    kind: existing.kind,
    // Measured when this content was first stored. A hit uploads nothing, so
    // no container runs and this row is the only place these come from.
    width: existing.width,
    height: existing.height,
    durationSeconds: existing.durationSeconds,
    mimeType: existing.mimeType,
    sizeBytes: existing.sizeBytes,
  };
}

/**
 * Persist a dedup hit's SQL facts, returning the original event for publication
 * after the caller's fixed-identity admission commits (design §7).
 *
 * This request opens the task row and settles it in one pass, and no Worker
 * will report on an upload that never happened — so nothing else would
 * announce it. A failure to publish therefore fails the request: the
 * browser is still the one holding this attempt, and it writes the node's
 * failure itself (design §5.5).
 *
 * The history row is best-effort in the other direction. Its loss costs an
 * audit line, and turning that into a failed upload would cost the user the
 * content they can see is already there.
 * @param params - What was matched and where it lands.
 * @param params.projectId - The project the node lives in.
 * @param params.hit - The asset being reused.
 * @param params.userId - Who asked.
 * @param params.metadata - The picked file's facts, for the history row.
 * @param params.metadata.filename - The name the file was picked under.
 * @param params.metadata.size - The file's byte size as the browser declared it.
 * @param params.metadata.mimeType - The file's content type.
 * @param params.row - What the row's first line names, and its label.
 * @param params.row.action - The row's action.
 * @param params.row.label - The row's label.
 * @param params.nodeId - The node, when this upload has one.
 * @param params.spaceId - The space that node lives in.
 * @param params.pose - The figures of a pose image (inner#1827).
 * @returns The node announcement, or null when this hit has no node to notify.
 * @throws {Error} When the required references or task facts cannot persist.
 */
export async function persistDedupHit(params: {
  projectId: string;
  hit: DedupHit;
  userId: string;
  metadata: { filename: string; size: number; mimeType: string };
  /** What the row's first line names, and the label beside it. */
  row: { action: NodeTaskAction; label: string };
  nodeId?: string | undefined;
  spaceId?: string | undefined;
  pose?: PoseScene | undefined;
}): Promise<DedupAnnouncement | null> {
  await projectAssetReferenceService.recordProjectAssetReferences({
    projectId: params.projectId,
    assetIds: [params.hit.assetId],
    displayNames: { [params.hit.assetId]: params.metadata.filename },
  });
  // Nothing uploads on a hit, so no frame is cut and this is a video's only
  // chance to arrive with the one it already has. The node renders its poster
  // from `coverUrl`, and one that never gets it shows a modality icon for a
  // file whose first upload shows a frame. The video's own ledger row is where
  // the link lives (design §7).
  //
  // A row with no cover reads none — a video no frame could be lifted out of
  // shows the modality icon, on this node as on the first one.
  const coverUrl = await assetRepo.findCoverUrlOf({ id: params.hit.assetId, kind: params.hit.kind });
  // What the node is handed, and what the history row keeps so a restore can
  // hand it back (#2184).
  const result: NodeTaskResult = {
    content: params.hit.fileUrl,
    coverUrl,
    width: params.hit.width,
    height: params.hit.height,
    duration: params.hit.durationSeconds,
    mimeType: params.hit.mimeType,
    size: params.hit.sizeBytes,
    ...(params.pose !== undefined && { pose: params.pose }),
  };

  // The row the task points at, so the list can read this hit's result back
  // and offer Replace on it the way it does for every other finished task
  // (design §4.3). A history write that failed leaves the pointer unset; the
  // node still has its content, which came in on the event below.
  let historyEntryId: string | undefined;
  const nodeId = params.nodeId;
  if (nodeId !== undefined) {
    try {
      // Keep this best-effort write in a savepoint when admission owns the
      // outer transaction; its failure must not poison the accepted edit.
      const recorded = await db.transaction(async () => nodeHistoryService.recordUpload({
        projectId: params.projectId,
        nodeId,
        userId: params.userId,
        content: params.hit.fileUrl,
        ...(coverUrl !== null && { thumbnailUrl: coverUrl }),
        metadata: { ...params.metadata, ...(params.pose !== undefined && { pose: params.pose }) },
        media: result,
      }));
      historyEntryId = recorded.entry.id;
    } catch (err) {
      logger.warn(
        { err, projectId: params.projectId, nodeId: params.nodeId },
        "upload_ticket_dedup_history_failed",
      );
    }
  }

  // An upload with no node reads its result from this request's own answer,
  // so there is nothing to announce and nowhere to announce it.
  if (params.nodeId === undefined || params.spaceId === undefined) return null;

  // A hit is an upload that finished before it started, so it gets the same
  // row every other upload gets and reaches the node through the same door
  // (#186, design §3.4): a task the user can see on the list, settled `done`
  // in this one request, carrying the content it resolved to.
  const opened = await nodeTaskService.open({
    projectId: params.projectId,
    spaceId: params.spaceId,
    nodeId: params.nodeId,
    kind: "upload",
    action: params.row.action,
    startedByUserId: params.userId,
    budgetMs: 0,
    label: params.row.label,
  });
  const settled = await nodeTaskService.settle({
    taskId: opened.id,
    outcome: "done",
    ...(historyEntryId !== undefined && { nodeHistoryId: historyEntryId }),
  });
  return { projectId: params.projectId, spaceId: params.spaceId, nodeId: params.nodeId, counts: settled.counts, result };
}

/** The original node announcement, published only after its admitted SQL commits. */
export interface DedupAnnouncement {
  readonly projectId: string;
  readonly spaceId: string;
  readonly nodeId: string;
  readonly counts: Awaited<ReturnType<typeof nodeTaskService.settle>>["counts"];
  readonly result: NodeTaskResult;
}

/**
 * Publish the already committed dedup result through the original node event.
 * @param announcement - The committed node task counts and media facts.
 * @throws {unknown} When the original event cannot be published.
 */
export async function publishDedupHit(announcement: DedupAnnouncement): Promise<void> {
  await emitNodeTaskCounts(getStreamRedis(), canvasSpaceDocName(announcement.projectId, announcement.spaceId), announcement.nodeId, announcement.counts, announcement.result);
}

/**
 * Persist a dedup hit and publish its original event for existing direct callers.
 * @param params - The original matched asset and destination.
 * @throws {unknown} When persistence or the original event fails.
 */
export async function settleDedupHit(params: Parameters<typeof persistDedupHit>[0]): Promise<void> {
  const announcement = await persistDedupHit(params);
  if (announcement !== null) await publishDedupHit(announcement);
}

