// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The output grants of an AIGC run (#1532 design 4.7): opened once the
 * vendor has returned, one per output the task writes and in output order, so
 * the ft_ or up_ instance that stores output i writes it into grant i and our
 * side registers each against its grant. Filed as the task's generation and
 * announced by the worker, like every backend upload (`derived`).
 *
 * A link output is pulled by an ft_ instance under a ticket declaring the
 * output's type; inline bytes are written into the grant through the ingest
 * upload and finished by an up_ instance. Both name the generation's queue job
 * as their waiter, so the pull loop registers the message and wakes the job.
 */

import { coverKeyFor, env, getStorageConfig, idleSocketDispatcher } from "@breatic/core";
import {
  sendBytesToIngest,
  startFetchAtIngest,
  startUploadFinishAtIngest,
  type CompletionWaiter,
  type MiniToolJobOutput,
} from "@breatic/shared";

import { findCoverOf, findLiveInStudio } from "@domain/asset/asset.repo.js";
import { instanceRunFor } from "@domain/asset/asset.service.js";
import type { StoredAsset } from "@domain/asset/backend-upload.service.js";
import { findGrantByKey } from "@domain/asset/upload-grant.repo.js";
import { issueUploadGrant } from "@domain/asset/upload-grant.service.js";
import { openSignedUpload, signTicketFor, type UploadTicketRequest } from "@domain/asset/upload-ticket.service.js";

/** One output a run writes: the node type it lands on and what it is stored as. */
export interface AigcOutputKind {
  taskType: string;
  ext: string;
  contentType: string;
}

/**
 * Open the grants of one AIGC run.
 * @param params - The run.
 * @param params.projectId - The project that owns the outputs.
 * @param params.actingUserId - Who started the run.
 * @param params.taskId - The task, which the grants are filed under.
 * @param params.deadlineAt - The task's deadline, which the grants last until.
 * @param params.outputs - One entry per output, in output order.
 * @returns One grant per output, in the same order; a video's names its cover key.
 */
export async function openAigcOutputs(params: {
  projectId: string;
  actingUserId: string;
  taskId: string;
  deadlineAt: number;
  outputs: readonly AigcOutputKind[];
}): Promise<MiniToolJobOutput[]> {
  const { upload } = getStorageConfig();
  const opened: MiniToolJobOutput[] = [];
  for (const output of params.outputs) {
    const { key } = await issueUploadGrant({
      projectId: params.projectId,
      actingUserId: params.actingUserId,
      declaredSize: upload.max_upload_bytes,
      taskType: output.taskType,
      ext: output.ext,
      expiresAt: new Date(params.deadlineAt),
      context: { assetSource: "ai", generationTaskId: params.taskId, derived: true },
    });
    opened.push({
      storageKey: key,
      contentType: output.contentType,
      ...(output.taskType === "video" && { coverKey: coverKeyFor(key) }),
    });
  }
  return opened;
}

/** Where one output grant stands. */
export type AigcOutputState = { state: "pending" } | { state: "voided" } | { state: "registered"; stored: StoredAsset };

/**
 * Read where an output grant stands, and the row it registered as. Read only: a dedup hit names the row the studio
 * already held, which is the one the node points at.
 * @param storageKey - The grant's key.
 * @returns Pending, voided (a registered row since deleted reads as voided), or registered with its row.
 */
export async function aigcOutputState(storageKey: string): Promise<AigcOutputState> {
  const grant = await findGrantByKey(storageKey);
  if (grant === null || grant.voidedAt !== null) return { state: "voided" };
  if (grant.consumedAt === null) return { state: "pending" };
  const asset = grant.assetId === null ? null : await findLiveInStudio(grant.studioId, grant.assetId);
  if (asset === null) return { state: "voided" };
  const cover = asset.kind === "video" ? await findCoverOf(asset.id) : null;
  return {
    state: "registered",
    stored: {
      assetId: asset.id,
      fileUrl: asset.fileUrl,
      kind: asset.kind,
      coverUrl: cover?.fileUrl ?? null,
      width: asset.width,
      height: asset.height,
      durationSeconds: asset.durationSeconds,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
    },
  };
}

/** One output handed to storage: its grant, its declared type, the job its message wakes and the task's deadline. */
export interface AigcOutputStore {
  storageKey: string;
  contentType: string;
  waiter: CompletionWaiter;
  deadlineAt: number;
}

/**
 * What an output's ticket is signed from: the grant's studio and user, the type the output is stored as.
 * @param store - The output.
 * @param declaredSize - The byte size when known, the ceiling otherwise.
 * @returns The ticket request.
 * @throws {Error} When the grant is gone.
 */
async function ticketFor(store: AigcOutputStore, declaredSize: number): Promise<UploadTicketRequest> {
  const grant = await findGrantByKey(store.storageKey);
  if (grant === null) throw new Error(`no grant for ${store.storageKey}`);
  return {
    storageKey: store.storageKey,
    studioId: grant.studioId,
    userId: grant.userId,
    declaredSize,
    contentType: store.contentType,
    expiresAt: Date.now() + getStorageConfig().ingest.ticket_expires_seconds * 1000,
    deadlineAt: store.deadlineAt,
  };
}

/**
 * Create the ft_ instance that pulls a link output into its grant; a repeat under the same key meets the first.
 * @param store - The output.
 * @param url - The vendor's link.
 * @returns Nothing, once the instance exists.
 * @throws {Error} When the grant is gone.
 * @throws {UploadHttpError} When the Worker refused the request or the platform the create.
 */
export async function startAigcOutputFetch(store: AigcOutputStore, url: string): Promise<void> {
  const target = await signTicketFor(await ticketFor(store, getStorageConfig().upload.max_upload_bytes));
  await startFetchAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
    ...instanceRunFor(store.storageKey),
    storageKey: store.storageKey,
    ticket: target.ticket,
    url,
    waiter: store.waiter,
    deadlineAt: store.deadlineAt,
  });
}

/**
 * Write inline output bytes into their grant through the ingest upload, then create the up_ instance that finishes
 * them. A part is cut once its bytes stop moving, which Node judges on the socket.
 * @param store - The output.
 * @param bytes - The bytes the vendor answered.
 * @returns Nothing, once the instance exists.
 * @throws {Error} When the grant is gone.
 * @throws {UploadOpenFailed} When the upload could not be opened; the grant is already voided.
 * @throws {UploadHttpError} When the Worker refused a part or the finish.
 * @throws {unknown} The transport's own failure when nothing answered.
 */
export async function startAigcOutputUpload(store: AigcOutputStore, bytes: Blob): Promise<void> {
  const opened = await openSignedUpload(await ticketFor(store, bytes.size));
  const uploadIdleTimeoutMs = getStorageConfig().upload.upload_idle_timeout_seconds * 1000;
  const held = await sendBytesToIngest(
    bytes,
    { ...opened, dispatcher: idleSocketDispatcher(uploadIdleTimeoutMs) },
    { uploadIdleTimeoutMs },
    undefined,
    store.deadlineAt,
  );
  await startUploadFinishAtIngest(env.INGEST_BASE_URL, held, env.INGEST_SHARED_SECRET, {
    ...instanceRunFor(store.storageKey),
    deadlineAt: store.deadlineAt,
    waiter: store.waiter,
  });
}
