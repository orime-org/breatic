// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The output grants of an AIGC run (inner#2072 design 4.7): opened once the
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

import { env, getStorageAdapter, getStorageConfig, idleSocketDispatcher } from "@breatic/core";
import {
  sendBytesToIngest,
  startFetchAtIngest,
  startUploadFinishAtIngest,
  uprightKeyFor,
  type CompletionWaiter,
  type HalfWidthRoll,
  type ModelStepOutput,
} from "@breatic/shared";

import { findCoverUrlOf, findLiveInStudio } from "@domain/asset/asset.repo.js";
import { instanceRunFor, resolveOwnerStudioId } from "@domain/asset/asset.service.js";
import type { StoredAsset } from "@domain/asset/backend-upload.service.js";
import { findGrantByKey } from "@domain/asset/upload-grant.repo.js";
import { openSignedUpload, signTicketFor, type UploadTicketRequest } from "@domain/asset/upload-ticket.service.js";

// The one loop that opens a run's grants, shared with the container jobs.
export { openAigcOutputs, type AigcOutputKind } from "@domain/asset/container-outputs.service.js";

/** Where one output grant stands. */
export type AigcOutputState =
  | { state: "pending" }
  | { state: "voided" }
  | { state: "registered"; stored: StoredAsset }
  /** A picture made only for the task's next call (inner#1696), at the address of its turned copy. */
  | { state: "intermediate"; url: string };

/**
 * Read where an output grant stands, and the row it registered as. Read only: a dedup hit names the row the studio
 * already held, which is the one the node points at.
 * @param storageKey - The grant's key.
 * @returns Pending, voided (a registered row since deleted reads as voided), registered with its row, or stored as an
 *   intermediate.
 */
export async function aigcOutputState(storageKey: string): Promise<AigcOutputState> {
  const grant = await findGrantByKey(storageKey);
  if (grant === null || grant.voidedAt !== null) return { state: "voided" };
  if (grant.consumedAt === null) return { state: "pending" };
  if (grant.assetSource === "intermediate") {
    return { state: "intermediate", url: (await getStorageAdapter()).publicUrl(uprightKeyFor(storageKey)) };
  }
  const asset = grant.assetId === null ? null : await findLiveInStudio(grant.studioId, grant.assetId);
  if (asset === null) return { state: "voided" };
  const coverUrl = await findCoverUrlOf(asset);
  return {
    state: "registered",
    stored: {
      assetId: asset.id,
      fileUrl: asset.fileUrl,
      kind: asset.kind,
      coverUrl,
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
  /** The planned tool's model step the output is staged on (a removal's product), written back into the ft_'s message. */
  stepOutput?: ModelStepOutput;
  /** Store the picture turned half way round (inner#1696), filed as its turned copy. */
  rollHalfWidth?: HalfWidthRoll;
}

/**
 * A planned tool's intermediate object to pull into its derived key: no grant, no asset row, no storage usage
 * (inner#2048 ingest completion design 4.15).
 */
export interface DerivedOutputStore {
  /** The derived key `modelStepObjectKey(itemIndex, stepId)`. */
  storageKey: string;
  contentType: string;
  /** The run's project, whose owner studio the ticket names. */
  projectId: string;
  /** The run's user. */
  userId: string;
  deadlineAt: number;
  /** The run's queue job. */
  waiter: CompletionWaiter;
  stepOutput: ModelStepOutput & { kind: "derived" };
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
    ...(store.stepOutput !== undefined && { stepOutput: store.stepOutput }),
    ...(store.rollHalfWidth !== undefined && { rollHalfWidth: store.rollHalfWidth }),
  });
}

/**
 * Create the ft_ instance that pulls a model step's returned link into its derived key, under a ticket signed for the
 * project's owner studio and the run's user with no grant; a repeat under the same key meets the first. A derived object
 * is neither cut a cover nor turned upright.
 * @param store - The object.
 * @param url - The vendor's link.
 * @returns Nothing, once the instance exists.
 * @throws {NotFoundError} When the project is gone.
 * @throws {UploadHttpError} When the Worker refused the request or the platform the create.
 */
export async function startDerivedOutputFetch(store: DerivedOutputStore, url: string): Promise<void> {
  const target = await signTicketFor({
    storageKey: store.storageKey,
    studioId: await resolveOwnerStudioId(store.projectId),
    userId: store.userId,
    declaredSize: getStorageConfig().upload.max_upload_bytes,
    contentType: store.contentType,
    expiresAt: Date.now() + getStorageConfig().ingest.ticket_expires_seconds * 1000,
    deadlineAt: store.deadlineAt,
  });
  const { budgetMs, retentionMs } = instanceRunFor(store.storageKey);
  await startFetchAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
    storageKey: store.storageKey,
    ticket: target.ticket,
    url,
    deadlineAt: store.deadlineAt,
    budgetMs,
    retentionMs,
    waiter: store.waiter,
    stepOutput: store.stepOutput,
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
    ...(store.rollHalfWidth !== undefined && { rollHalfWidth: store.rollHalfWidth }),
  });
}
