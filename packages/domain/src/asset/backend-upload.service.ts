// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Sending what the backend produced to R2 (#181, lanes ② and ③).
 *
 * A generation leaves its output in one of two places: in our own process, as
 * the bytes of a file an upstream answered inline or ffmpeg wrote, or behind a
 * temporary link the provider handed back. Both end up in R2 the same way the
 * browser's files do — through the ingest Worker, which hashes what actually
 * landed — because the hash is what the ledger keys on and a second way of
 * computing it is a second answer to the same question.
 *
 * Neither lane pre-checks for a duplicate. The browser computes a hash before
 * it uploads because doing so can save the upload entirely; here the bytes are
 * already at hand or already remote, so a local hash would buy nothing and
 * dedup happens where it always does — when the asset is registered, with the
 * loser's key queued for offline reclaim.
 *
 * The grant is what carries everything the report handler will need. Neither
 * lane names a node: the worker settles its own task row and writes its own
 * history, and a grant naming a node would have the report handler do both a
 * second time.
 */

import { budgetDeadlineFrom, env, getStorageConfig, idleSocketDispatcher } from "@breatic/core";
import {
  fetchUrlToIngest,
  finishUploadAtIngest,
  sendBytesToIngest,
  assertBeforeDeadline,
  startFetchAtIngest,
  terminateWorkflowInstanceAtIngest,
  workflowInstanceId,
  type CompletionWaiter,
  type StudioAssetEntity,
} from "@breatic/shared";
import { findGrantByKey } from "@domain/asset/upload-grant.repo.js";
import { issueUploadGrant } from "@domain/asset/upload-grant.service.js";
import { ingestRunFor, instanceRunFor } from "@domain/asset/asset.service.js";
import {
  openSignedUpload,
  signTicketFor,
  type UploadTicketRequest,
} from "@domain/asset/upload-ticket.service.js";
import { extFromUrl } from "@domain/asset/source-url.js";
import { TYPE_UNKNOWN } from "@domain/asset/user-source.js";
import {
  applyIngestReport,
  INGEST_SIDE_EFFECT_EVENTS,
  type IngestReportOutcome,
  type IngestSideEffects,
} from "@domain/asset/ingest-report.service.js";

/**
 * A backend upload that reached the ledger.
 *
 * A backend lane has no node listening: whatever it stored is what a node
 * will point at, so an answer without a url is the upload having failed.
 */
export type StoredAsset = {
  /** The ledger row these bytes landed on. */
  assetId: string;
  /** Where the stored object is readable. */
  fileUrl: string;
  /** The kind the server filed it under. */
  kind: string;
  /**
   * The cover filed against this row, for a video. A backend lane has no node
   * to hear it through, so this is where it reads one.
   */
  coverUrl: string | null;
  /**
   * What the media container measured. A backend lane has no node listening,
   * so this is where whatever it puts on one reads them.
   */
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  /**
   * What the ledger judged this file to be, and counted its bytes at. The
   * canvas gates Understand on both, so a node a backend lane puts content on
   * needs them for the same reason it needs the numbers above.
   */
  mimeType: string | null;
  sizeBytes: number | null;
} & IngestSideEffects;

/**
 * Read a registration as a stored asset, or fail the upload.
 *
 * Only the two outcomes that name a row can be one. Everything else — a
 * refusal, a void, a report that lost its race — leaves a backend lane with
 * nothing to put on a node, which is the upload having failed.
 * @param outcome - What registering these bytes decided.
 * @param what - Names the upload in the error.
 * @returns The stored row, and whatever the caller has to write down.
 * @throws {Error} When nothing was registered.
 */
function landed(outcome: IngestReportOutcome, what: string): StoredAsset {
  if (
    outcome.status !== "registered" &&
    outcome.status !== "already_registered"
  ) {
    throw new Error(`${what} came back with no url`);
  }
  return {
    assetId: outcome.assetId,
    fileUrl: outcome.fileUrl,
    kind: outcome.kind,
    coverUrl: outcome.coverUrl,
    width: outcome.width,
    height: outcome.height,
    durationSeconds: outcome.durationSeconds,
    mimeType: outcome.mimeType,
    sizeBytes: outcome.sizeBytes,
    ...sideEffectsOf(outcome),
  };
}

/**
 * Every side-effect flag registration raised, read off the list that names
 * them all, so a flag added there reaches the backend callers that log it.
 * @param outcome - What registration answered.
 * @returns The flags that are set.
 */
function sideEffectsOf(outcome: IngestSideEffects): IngestSideEffects {
  const raised: IngestSideEffects = {};
  for (const flag of Object.keys(INGEST_SIDE_EFFECT_EVENTS) as (keyof IngestSideEffects)[]) {
    if (outcome[flag] === true) raised[flag] = true;
  }
  return raised;
}

/** What every backend upload has to say about itself. */
export interface BackendUploadContext {
  /** Project the output belongs to; it decides the owner studio. */
  projectId: string;
  /** Who this is attributed to. */
  actingUserId: string;
  /** What the resulting asset is: a generation's output, a video's cover, or a link the agent saved. */
  assetSource: Extract<StudioAssetEntity["source"], "ai" | "cover" | "agent">;
  /** The generation that produced these bytes, when one did. */
  generationTaskId?: string;
  /** The key's task segment, which also decides its extension. */
  taskType: string;
  /** The dotted extension the object is stored under. */
  ext: string;
  /** What the object is served as. */
  contentType: string;
  /**
   * When the task these bytes belong to runs out, in epoch ms (inner#1367).
   * Every call of the upload is bounded by it and by nothing of its own.
   */
  deadlineAt: number;
}

/**
 * Issue the grant for something the backend produced, and say what its ticket
 * is signed from.
 *
 * `derived` is set on the grant so the report handler writes no activity row:
 * the worker announces the generation itself, and a second row would report
 * one act twice.
 * @param ctx - What this upload is and who it belongs to.
 * @param declaredSize - The byte size, when it is known; the ceiling on the
 *   number of parts otherwise.
 * @param typeFromSource - Whether the Worker takes the type off the source
 *   rather than storing what the ticket signs; set for a link nobody here has
 *   seen into.
 * @returns The key this upload writes to and what its ticket is signed from.
 * @throws {NotFoundError} When the project does not exist or is soft-deleted.
 */
async function grantBackendUpload(
  ctx: BackendUploadContext,
  declaredSize: number,
  typeFromSource = false,
): Promise<{ storageKey: string; request: UploadTicketRequest }> {
  const { ingest } = getStorageConfig();
  const expiresAt = Date.now() + ingest.ticket_expires_seconds * 1000;
  const { key, studioId } = await issueUploadGrant({
    projectId: ctx.projectId,
    actingUserId: ctx.actingUserId,
    declaredSize,
    taskType: ctx.taskType,
    ext: ctx.ext,
    expiresAt: new Date(expiresAt),
    context: {
      assetSource: ctx.assetSource,
      ...(ctx.generationTaskId !== undefined && {
        generationTaskId: ctx.generationTaskId,
      }),
      derived: true,
    },
  });

  return {
    storageKey: key,
    request: {
      storageKey: key,
      studioId,
      userId: ctx.actingUserId,
      declaredSize,
      contentType: ctx.contentType,
      ...(typeFromSource && { typeFromSource: true }),
      expiresAt,
      deadlineAt: ctx.deadlineAt,
    },
  };
}

/**
 * Send bytes we are holding to R2 through the ingest Worker (lane ②).
 *
 * A `Blob` rather than a buffer, so a caller whose bytes are on disk can hand
 * over a file-backed one and have each part read as it is sent; callers already
 * holding the bytes wrap them at their own call site, where that copy was
 * going to happen anyway.
 * @param bytes - What to store.
 * @param ctx - What this upload is and who it belongs to.
 * @returns The registered asset, as the report handler filed it.
 * @throws {DeadlinePassed} When the task's deadline has already come.
 * @throws {NotFoundError} When the project does not exist or is soft-deleted.
 * @throws {UploadOpenFailed} When the upload could not be opened; the grant is
 *   already settled as aborted.
 * @throws {UploadHttpError} When the Worker refuses a part or the finish.
 * @throws {Error} When the report filed nothing.
 * @throws {unknown} The transport's own failure when nothing answered.
 */
export async function uploadBytesToStorage(
  bytes: Blob,
  ctx: BackendUploadContext,
): Promise<StoredAsset> {
  assertBeforeDeadline(ctx.deadlineAt);
  // A part is cut once its bytes stop moving for the idle window, which Node
  // reads off the socket.
  const uploadIdleTimeoutMs = getStorageConfig().upload.upload_idle_timeout_seconds * 1000;
  const { storageKey, request } = await grantBackendUpload(ctx, bytes.size);
  const opened = await openSignedUpload(request);
  const held = await sendBytesToIngest(
    bytes,
    { ...opened, dispatcher: idleSocketDispatcher(uploadIdleTimeoutMs) },
    { uploadIdleTimeoutMs },
    undefined,
    ctx.deadlineAt,
  );
  const measured = await finishUploadAtIngest(
    opened.uploadUrl,
    held,
    env.INGEST_SHARED_SECRET,
    ingestRunFor(storageKey, ctx.deadlineAt),
  );
  return landed(
    await applyIngestReport({
      storageKey,
      outcome: "completed",
      ...measured,
    }),
    `the upload for project ${ctx.projectId}`,
  );
}

/**
 * Have the Worker pull a provider's URL into R2 (lane ③).
 *
 * The bytes never reach this process. What is declared as the size is the cap
 * an upload is allowed to reach, since a link says nothing about its length,
 * and it becomes the part ceiling the Worker holds the transfer to.
 * @param sourceUrl - The provider's temporary link.
 * @param ctx - What this upload is and who it belongs to.
 * @returns The registered asset, as the report handler filed it.
 * @throws {DeadlinePassed} When the task's deadline has already come.
 * @throws {NotFoundError} When the project does not exist or is soft-deleted.
 * @throws {UploadHttpError} When the Worker could not store the source.
 * @throws {Error} When the report filed nothing.
 * @throws {unknown} The transport's own failure when nothing answered.
 */
export async function transferUrlToStorage(
  sourceUrl: string,
  ctx: BackendUploadContext,
): Promise<StoredAsset> {
  assertBeforeDeadline(ctx.deadlineAt);
  const { upload } = getStorageConfig();
  const granted = await grantBackendUpload(ctx, upload.max_upload_bytes);
  const measured = await fetchUrlToIngest(
    sourceUrl,
    await signTicketFor(granted.request),
    env.INGEST_SHARED_SECRET,
    ingestRunFor(granted.storageKey, ctx.deadlineAt),
  );
  return landed(
    await applyIngestReport({
      storageKey: granted.storageKey,
      outcome: "completed",
      ...measured,
    }),
    `the transfer of ${sourceUrl}`,
  );
}

/** An Agent turn's saved link once its ft_ instance is under way (#1532 design 4.6). */
export interface UserLinkFetch {
  storageKey: string;
  /** The task budget the pull and its grant run to. */
  deadlineAt: number;
}

/**
 * Start pulling a link a user handed the Agent into storage (design 4.2, 4.6):
 * open the grant, sign its ticket and create the ft_ instance with the turn's
 * inbox as the waiter. The pull runs on Cloudflare; the turn waits for the
 * `fetch_finished` message and registers it with `settleMeasuredUpload`.
 * @param url - The link.
 * @param who - The project and the user.
 * @param who.projectId - The project that owns the asset.
 * @param who.actingUserId - The user.
 * @param waiter - The turn's inbox.
 * @returns The storage key and the deadline.
 * @throws {NotFoundError} When the project does not exist or is soft-deleted.
 * @throws {UploadHttpError} When the Worker refused the request or the platform the create.
 */
export async function startUserLinkFetch(
  url: string,
  who: { projectId: string; actingUserId: string },
  waiter: CompletionWaiter,
): Promise<UserLinkFetch> {
  const { upload } = getStorageConfig();
  // The grant this opens runs out where any upload's does: two hours on.
  const deadlineAt = budgetDeadlineFrom(Date.now());
  const granted = await grantBackendUpload(
    {
      ...who,
      assetSource: "agent",
      taskType: "url",
      ext: extFromUrl(url),
      contentType: TYPE_UNKNOWN,
      deadlineAt,
    },
    upload.max_upload_bytes,
    true,
  );
  await startLinkFetch(granted.request, url, waiter);
  return { storageKey: granted.storageKey, deadlineAt };
}

/**
 * Create the ft_ instance again under the same storage key, when its final
 * check found none before the deadline: the grant stands, so its ticket is
 * signed again and the instance id, computed from the key, is the same.
 * @param storageKey - The grant's key.
 * @param url - The link.
 * @param waiter - The turn's inbox.
 * @param deadlineAt - The grant's deadline.
 * @returns Nothing, once the instance exists.
 * @throws {Error} When the grant is gone.
 * @throws {UploadHttpError} When the Worker refused the request or the platform the create.
 */
export async function recreateUserLinkFetch(
  storageKey: string,
  url: string,
  waiter: CompletionWaiter,
  deadlineAt: number,
): Promise<void> {
  const grant = await findGrantByKey(storageKey);
  if (grant === null) throw new Error(`no grant for ${storageKey}`);
  const { ingest } = getStorageConfig();
  await startLinkFetch(
    {
      storageKey,
      studioId: grant.studioId,
      userId: grant.userId,
      declaredSize: grant.declaredSize,
      contentType: TYPE_UNKNOWN,
      typeFromSource: true,
      expiresAt: Date.now() + ingest.ticket_expires_seconds * 1000,
      deadlineAt,
    },
    url,
    waiter,
  );
}

/**
 * Sign a link's ticket and create its ft_ instance.
 * @param request - What the ticket is signed from.
 * @param url - The link.
 * @param waiter - The turn's inbox.
 * @returns Nothing, once the instance exists.
 */
async function startLinkFetch(request: UploadTicketRequest, url: string, waiter: CompletionWaiter): Promise<void> {
  const target = await signTicketFor(request);
  await startFetchAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
    storageKey: request.storageKey,
    ticket: target.ticket,
    url,
    waiter,
    deadlineAt: request.deadlineAt,
    ...instanceRunFor(request.storageKey),
  });
}

/**
 * Stop a saved link the turn no longer waits for: void the grant first, so a
 * pull that still lands registers nothing, then terminate its ft_ instance.
 * A grant already registered keeps its asset and its instance.
 * @param storageKey - The grant's key.
 * @returns Nothing; a terminate that fails leaves the voided grant deciding.
 */
export async function abortUserLinkFetch(storageKey: string): Promise<void> {
  const outcome = await applyIngestReport({ storageKey, outcome: "aborted", reason: "aborted" });
  if (outcome.status === "registered" || outcome.status === "already_registered") return;
  await terminateWorkflowInstanceAtIngest(
    env.INGEST_BASE_URL,
    env.INGEST_SHARED_SECRET,
    await workflowInstanceId("ft", storageKey),
  ).catch(() => undefined);
}
