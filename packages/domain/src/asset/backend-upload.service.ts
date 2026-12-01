// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A backend upload whose bytes never enter our process (#181 lane ③, inner#2072
 * design 4.6): a link a user handed the Agent, pulled into R2 by an ft_
 * instance on the ingest Worker, which hashes what actually landed. A model
 * run's outputs are stored against grants opened once its vendor has
 * returned (`aigc-outputs.service.ts`).
 *
 * No pre-check for a duplicate: dedup happens where it always does, when the
 * asset is registered, with the loser's key queued for offline reclaim. The
 * grant carries everything the report handler will need and names no node.
 */

import { AccountAccessError, budgetDeadlineFrom, env, getStorageConfig, withActorAdmission, type AccountIdentity } from "@breatic/core";
import {
  startFetchAtIngest,
  terminateWorkflowInstanceAtIngest,
  workflowInstanceId,
  type CompletionWaiter,
  type StudioAssetEntity,
} from "@breatic/shared";
import { findGrantByKey } from "@domain/asset/upload-grant.repo.js";
import { issueUploadGrant } from "@domain/asset/upload-grant.service.js";
import { instanceRunFor } from "@domain/asset/asset.service.js";
import {
  signTicketFor,
  type UploadTicketRequest,
} from "@domain/asset/upload-ticket.service.js";
import { extFromUrl } from "@domain/asset/source-url.js";
import { TYPE_UNKNOWN } from "@domain/asset/user-source.js";
import { applyIngestReport, type IngestSideEffects } from "@domain/asset/ingest-report.service.js";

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

/** What every backend upload has to say about itself. */
interface BackendUploadContext {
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

/** An Agent turn's saved link once its ft_ instance is under way (inner#2072 design 4.6). */
export interface UserLinkFetch {
  storageKey: string;
  /** The task budget the pull and its grant run to. */
  deadlineAt: number;
}

/** The original grant and ticket facts, committed before its ft_ create request. */
export interface AcceptedUserLinkFetch extends UserLinkFetch {
  readonly request: UploadTicketRequest;
}

/** The fixed Agent identity asking to open a new user-link grant. */
interface UserLinkIdentity {
  readonly projectId: string;
  readonly actingUserId: string;
  readonly accountIdentity: AccountIdentity;
}

/**
 * Admit a new Agent link's grant under the same actor lock as account freeze.
 * @param url - The original user link.
 * @param who - Its original caller and fixed account identity.
 * @returns The committed grant, its deadline and original ticket facts.
 * @throws {AccountAccessError} When the original identity cannot open new work.
 * @throws {Error} When grant persistence fails.
 */
export async function acceptUserLinkFetch(url: string, who: UserLinkIdentity): Promise<AcceptedUserLinkFetch> {
  if (who.accountIdentity?.userId !== who.actingUserId || who.accountIdentity.accessVersion === undefined) throw new AccountAccessError("session_ended");
  const { upload } = getStorageConfig();
  const deadlineAt = budgetDeadlineFrom(Date.now());
  const granted = await withActorAdmission(who.actingUserId, async () => grantBackendUpload({
    projectId: who.projectId, actingUserId: who.actingUserId,
    assetSource: "agent", taskType: "url", ext: extFromUrl(url), contentType: TYPE_UNKNOWN, deadlineAt,
  }, upload.max_upload_bytes, true), who.accountIdentity.accessVersion);
  return { storageKey: granted.storageKey, request: granted.request, deadlineAt };
}

/**
 * Start only the already committed original grant; it is no longer new account work.
 * @param accepted - Its original ticket facts and unchanged deadline.
 * @param url - The original user link.
 * @param waiter - The existing process inbox registration.
 * @throws {UploadHttpError} When the original create request fails.
 */
export async function startAcceptedUserLinkFetch(accepted: AcceptedUserLinkFetch, url: string, waiter: CompletionWaiter): Promise<void> {
  await startLinkFetch(accepted.request, url, waiter);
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
  who: UserLinkIdentity,
  waiter: CompletionWaiter,
): Promise<UserLinkFetch> {
  const accepted = await acceptUserLinkFetch(url, who);
  await startAcceptedUserLinkFetch(accepted, url, waiter);
  return { storageKey: accepted.storageKey, deadlineAt: accepted.deadlineAt };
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
 * @returns Nothing, once the instance is terminated.
 * @throws {Error} When the terminate fails; the voided grant still decides
 *   what a pull that lands does.
 */
export async function abortUserLinkFetch(storageKey: string): Promise<void> {
  const outcome = await applyIngestReport({ storageKey, outcome: "aborted", reason: "aborted" });
  if (outcome.status === "registered" || outcome.status === "already_registered") return;
  await terminateWorkflowInstanceAtIngest(
    env.INGEST_BASE_URL,
    env.INGEST_SHARED_SECRET,
    await workflowInstanceId("ft", storageKey),
  );
}
