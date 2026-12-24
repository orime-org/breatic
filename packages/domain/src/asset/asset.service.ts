// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Asset service — attribution + registration orchestration for the
 * asset layer (spec 2026-07-04-asset-layer-v1).
 *
 * ATTRIBUTION (user 2026-07-28, #1839 — supersedes the 2026-07-04 rule):
 * an asset belongs to the studio that owns the PROJECT it was produced in,
 * personal and team studios alike. Who acted does not enter into it. Dedup
 * then happens within that owner studio.
 *
 * The superseded rule sent a PERSONAL-studio project's asset to the ACTING
 * user's own personal studio ("each collaborator keeps their own"). That
 * split one concept into two models: a project owner could not see a
 * collaborator's output inside their own project, and dedup was effectively
 * off in personal projects — one domain per collaborator meant the same
 * bytes were stored once per person.
 *
 * PRODUCER is now its own column (`produced_by_user_id`) instead of being
 * implied by attribution. On a dedup hit the existing row keeps its original
 * producer: the question that column answers is "who FIRST brought this
 * content into the studio".
 *
 * TRUST MODEL (user 2026-07-28 — DECIDED, NOT TECHNICALLY CLOSED): one dedup
 * domain per studio means every editor of any project in that studio shares
 * the studio's hash namespace. Inviting someone into a studio or project is
 * an act of trust. The residual risks — content-existence probing via a hash
 * the caller already holds, cross-user dedup poisoning (the ledger keys on the
 * hash the ingest Worker computed over the bytes that landed, so this face
 * does not exist today), and quota consumption
 * — are borne by the user who issued the invitation. NOTE: the product intends to spell these out in a
 * user manual and terms of service, but NEITHER EXISTS YET — there is no
 * route, no locale copy, no document. Treat the disclosure as OUTSTANDING, not
 * done. These are ACCEPTED risks, not fixed ones — do not read "decided" as
 * "closed". The decision and its rationale live in the private engineering
 * record.
 */

import {
  coverKeyFor,
  getNodeTaskConfig,
  getStorageConfig,
  getWorkerConfig,
  NotFoundError,
  projectsRepo,
  type DbTx,
} from "@breatic/core";
import {
  registerWithDedup,
  type MediaReadState,
  type RegisterAssetInput,
} from "@domain/asset/asset.repo.js";
import { t } from "@breatic/shared";
import type { IngestRun, MediaLimits, StudioAssetEntity } from "@breatic/shared";
import { queueForReclaim } from "@domain/asset/storage-reclaim.repo.js";

/**
 * Resolve which studio owns an asset produced in `projectId` — always the
 * project's own studio, personal and team alike (#1839).
 *
 * This stayed a service function rather than collapsing into its callers
 * because it is the single place that states the attribution POLICY. The
 * body is one query today; the rule it encodes is what other code depends
 * on, and dedup scope + future billing both derive from this one answer.
 * @param projectId - Project the asset was produced in.
 * @param tx - An enclosing transaction, when the caller holds one.
 * @returns The owner studio id.
 * @throws {NotFoundError} If the project does not exist or is soft-deleted.
 */
export async function resolveOwnerStudioId(projectId: string, tx?: DbTx): Promise<string> {
  const studioId = await projectsRepo.findOwnerStudioId(projectId, tx);
  if (studioId === undefined) {
    throw new NotFoundError(t("server.project.not_found"));
  }
  return studioId;
}

/**
 * Register an asset against its owner studio, with within-studio dedup.
 * The caller passes the owner studio and the acting user: the studio owns the
 * row, the acting user is recorded as the PRODUCER (#1839).
 * @param input - Owner studio + acting user + physical asset fields.
 * @param input.ownerStudioId - The studio the asset belongs to — the upload
 *   grant's, which recorded where the key was issued (#1826 §2.2 v15).
 * @param input.actingUserId - User who uploaded / triggered generation.
 *   Stored as `produced_by_user_id`; does NOT affect which studio owns the
 *   asset. On a dedup hit the existing row's producer is kept.
 * @param input.contentHash - sha256 hex (dedup key, never in the URL).
 * @param input.storageKey - Random storage key.
 * @param input.originStorageKey - Exact original issued grant key.
 * @param input.fileUrl - Public URL embedded in Yjs.
 * @param input.sizeBytes - Byte size, as the ingest Worker measured it.
 * @param input.mimeType - MIME type.
 * @param input.kind - image | video | audio | document | file.
 * @param input.source - What the asset is (see `StudioAssetEntity["source"]`);
 *   every value counts toward storage like any other asset.
 * @param input.generationTaskId - Producing task (AI only), for cost link.
 * @param input.width - Pixel width the media container read, if any.
 * @param input.height - Pixel height the media container read, if any.
 * @param input.durationSeconds - Running time the media container read, if any.
 * @param input.coverAssetId - The cover row this one points at, set on the
 *   insert so a video is never readable without it.
 * @param input.mediaRead - Whether its media is still to be read; absent when
 *   no read is owed. A dedup hit keeps the existing row's.
 * @returns The asset entity, whether it was a dedup hit, and — only when the
 *   reclaim-queue insert failed — a `reclaimQueueFailed` flag (the
 *   registration itself still succeeded).
 *
 * On a DEDUP HIT the ledger keeps the existing row, which makes the object the
 * caller just stored redundant. Runtime never deletes it (#1826 §0 rule 1 —
 * zero delete attack surface); instead the redundant key is queued for the
 * OFFLINE reclaim job (§2.3). Doing it HERE rather than at each call site is
 * deliberate: `register` is the single place that knows a dedup happened, so
 * the browser-upload and worker-generation paths get it without either one
 * re-implementing the rule.
 */
export async function register(input: {
  ownerStudioId: string;
  actingUserId: string;
  contentHash: string;
  storageKey: string;
  originStorageKey?: string;
  fileUrl: string;
  sizeBytes: number;
  mimeType: string;
  kind: StudioAssetEntity["kind"];
  source: StudioAssetEntity["source"];
  generationTaskId?: string;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  coverAssetId?: string | null;
  mediaRead?: MediaReadState;
}): Promise<{
  asset: StudioAssetEntity;
  deduped: boolean;
  /**
   * True when the dedup loser could NOT be queued for offline reclaim. The
   * registration still SUCCEEDED — this only tells the application layer it may
   * want to warn (the library layer cannot log). The object simply waits for
   * the offline sweep instead of arriving on its work list.
   */
  reclaimQueueFailed?: true;
}> {
  const studioId = input.ownerStudioId;
  const repoInput: RegisterAssetInput = {
    studioId,
    producedByUserId: input.actingUserId,
    contentHash: input.contentHash,
    storageKey: input.storageKey,
    fileUrl: input.fileUrl,
    sizeBytes: input.sizeBytes,
    mimeType: input.mimeType,
    kind: input.kind,
    source: input.source,
    width: input.width ?? null,
    height: input.height ?? null,
    durationSeconds: input.durationSeconds ?? null,
    coverAssetId: input.coverAssetId ?? null,
    ...(input.mediaRead !== undefined && { mediaRead: input.mediaRead }),
    ...(input.generationTaskId !== undefined && {
      generationTaskId: input.generationTaskId,
    }),
  };
  const result = await registerWithDedup(repoInput);
  if (!result.deduped) return result;
  // A replay of the same registration reaches here too: it dedups against the
  // row its own earlier call wrote, so the two keys are one object. Queueing
  // it would hand the reclaim job the object the ledger row is pointing at.
  if (result.asset.storageKey === input.storageKey) return result;
  // The stored object lost dedup → hand it to the offline reclaim job. Only
  // INSERTs; the physical object is untouched. Idempotent on storage_key, so a
  // retried report never queues it twice.
  //
  // NEVER fails the registration (Gate-2 R5 H10). This queue is bookkeeping for
  // an OFFLINE job; the ledger row — the thing callers actually depend on — is
  // already committed by the time we get here. Letting an insert failure throw
  // would make callers treat a fully successful upload / generation as failed
  // (422 to the browser, markFailed + no charge in the worker) over a row no
  // user ever sees. This library layer must not log (that is the application's
  // job, AGENTS.md#library-packages-do-not-log), so the failure surfaces as a flag the caller can
  // warn on; worst case the redundant object waits for the offline sweep that
  // already has to handle orphans from crashes.
  try {
    await queueForReclaim({
      storageKey: input.storageKey,
      originStorageKey: input.originStorageKey,
      contentHash: input.contentHash,
      studioId,
      keptStorageKey: result.asset.storageKey,
      // The asset's own source, so the offline job can tell a
      // worker-produced duplicate from a browser-uploaded one
      // (R5: mapping everything non-'ai' to 'upload' mislabelled worker
      // covers, which are 'cover').
      source: input.source,
    });
    return result;
  } catch {
    return { ...result, reclaimQueueFailed: true };
  }
}

/**
 * Classify an upload into the coarse asset kind the ledger stores.
 *
 * Matches on the MIME **top-level type** rather than an allow-list of
 * subtypes: `image/*` / `video/*` / `audio/*` is exactly what the media-type
 * registry means by those families, and a narrow subtype list silently
 * mis-files every format not enumerated — it dropped avif / heic / bmp / tiff
 * back to 'file' (#1825), and the same trap bit Firefox's .ogv (#1824). A new
 * codec must not need a code change.
 *
 * The type it reads is the one the browser declared and our server signed into
 * the ticket. Nothing on this path opens the bytes to check.
 * @param contentType - The declared MIME content type.
 * @returns `image`, `video`, `audio`, `document` (text / PDF), or `file`.
 */
export function detectAssetKind(
  contentType: string,
): "image" | "video" | "audio" | "document" | "file" {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (contentType.startsWith("text/") || contentType === "application/pdf") {
    return "document";
  }
  return "file";
}

/**
 * What the ingest Worker turns a picture upright under, read from
 * `config/storage.yaml` (inner#1367). The Worker reads no configuration of
 * its own, so every finish and fetch carries these.
 * @returns The quality and the size ceiling for an upright copy.
 */
export function mediaLimits(): MediaLimits {
  const { upload, ingest } = getStorageConfig();
  return {
    uprightJpegQuality: ingest.upright_jpeg_quality,
    // An upright copy is the same picture re-encoded, so it is held to the
    // same ceiling the received bytes were.
    uprightMaxBytes: upload.max_upload_bytes,
  };
}

/** What an ingest Workflow instance is handed besides its deadline (inner#2072 design 4.6). */
export type InstanceRun = Omit<IngestRun, "deadlineAt"> & { retentionMs: number; budgetMs: number };

/**
 * What the up_ or ft_ instance of one object is handed besides its deadline:
 * the run, how long its completion message is kept, and the task budget the
 * reads after its first message (deferred media, waveform) are each held to
 * from their own start, since the Worker reads no configuration (inner#1367).
 * @param storageKey - The object's key.
 * @returns The run.
 */
export function instanceRunFor(storageKey: string): InstanceRun {
  return {
    coverKey: coverKeyFor(storageKey),
    limits: mediaLimits(),
    retentionMs: getWorkerConfig().completion_retention_ms,
    budgetMs: getNodeTaskConfig().default_budget_ms,
  };
}
