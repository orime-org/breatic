// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Answering one browser upload with an opened upload, a dedup hit or a
 * refusal (#173, inner#1303 §7).
 *
 * One upload and a batch of them run the same steps per file — the upload cap,
 * the dedup pass, the storage allowance, the grant and its task row, then
 * opening the upload at the ingest Worker with the shared secret. The browser
 * gets the upload id and the first token and never the ticket, so each ticket
 * opens exactly one upload (inner#1595). The storage allowance is asked
 * through the caller, because a batch asks it once for every file that needs
 * room and a single upload throws its refusal straight to the user.
 */

import { AccountAccessError, accountActivityRepo, withActorAdmission, type AccountIdentity } from "@breatic/core";
import { env, getNodeTaskConfig, getStorageConfig, logger, TierLimitReachedError } from "@breatic/core";
import {
  announceSpaceUploadAsset,
  assetRepo,
  assetService,
  emitSceneLookPicture,
  safeExt,
  sceneTaskService,
  uploadDeadlineByKey,
  UploadOpenFailed,
  uploadLandingService,
  uploadTicketService,
  type SceneLookTarget,
  type SpaceUploadTarget,
  type UploadLanding,
} from "@breatic/domain";
import { TRANSFER_KEY_DIR, TRANSFER_MEDIA_TYPE, type NodeTaskAction, type PoseScene, type TierLimitReached } from "@breatic/shared";

import * as assetUploadService from "@server/modules/asset/assetUpload.service.js";
import { noteIngestSideEffects } from "@server/modules/asset/ingest-side-effects.js";
import { assertStudioStorageAllowance } from "@server/modules/asset/storageQuota.service.js";
import { openUpload } from "@server/modules/asset/upload-opening.js";
import { publishSpaceTasksQuietly } from "@server/modules/task/publish-counts.js";

/** One file the browser wants to upload. */
export interface TicketItem {
  filename: string;
  content_type: string;
  size: number;
  client_hash: string;
  node_id?: string | undefined;
  space_id?: string | undefined;
  /** The Space placeholder the bytes land in, by its `uploadId`: a Document body block or a Timeline upload clip. */
  upload_id?: string | undefined;
  /** Which Space type holds that placeholder; present exactly when `upload_id` is (inner#1709). */
  upload_target?: SpaceUploadTarget | undefined;
  source?: "mini_tool" | undefined;
  tool_name?: string | undefined;
  derived?: boolean | undefined;
  purpose?: "project_cover" | "studio_avatar" | "conversation_avatar" | "scene_model" | "scene_look" | undefined;
  /** The conversation whose Agent avatar this is, on a `conversation_avatar` upload (inner#2250). */
  conversation_id?: string | undefined;
  /** The model's name, on a scene model upload. */
  label?: string | undefined;
  /** The 3D object, part and the part's starting picture, on a part picture upload (inner#1693). */
  object_id?: string | undefined;
  part?: string | undefined;
  start_map?: string | null | undefined;
  /** The figures of a pose image, on a node's picture upload (inner#1827). */
  pose?: PoseScene | undefined;
}

/**
 * The part a picture upload is for, when it is one.
 * @param item - The file.
 * @returns The object, part and starting picture, or null.
 */
function sceneLookOf(item: TicketItem): SceneLookTarget | null {
  if (item.purpose !== "scene_look" || item.object_id === undefined || item.part === undefined) return null;
  return { objectId: item.object_id, part: item.part, startMap: item.start_map ?? null };
}

/**
 * Where a file's result lands once it registers: a project's cover, a
 * studio's avatar or an Agent's avatar; nowhere for any other upload.
 * @param scope - Where it goes and who asked.
 * @param item - The file.
 * @returns The landing, or null.
 */
function landingOf(scope: TicketScope, item: TicketItem): UploadLanding | null {
  if (item.purpose === "project_cover" && scope.projectId !== undefined) {
    return { kind: "project_cover", projectId: scope.projectId, userId: scope.userId };
  }
  if (item.purpose === "studio_avatar") return { kind: "studio_avatar", studioId: scope.studioId };
  if (item.purpose === "conversation_avatar" && item.conversation_id !== undefined) {
    return { kind: "conversation_avatar", conversationId: item.conversation_id, userId: scope.userId };
  }
  return null;
}

/** The file name every transfer grant records. */
const TRANSFER_FILENAME = "body.transfer";

/**
 * The largest transfer file a ticket is signed for: the largest of the
 * per-route caps, since the ticket does not yet know which route it serves.
 * @returns The ceiling in bytes, signature line included.
 */
export function transferTicketMaxBytes(): number {
  return Math.max(...Object.values(getStorageConfig().transfer.route_max_bytes));
}

/** Where the file is going and who asked, already checked by the caller. */
export interface TicketScope {
  userId: string;
  accountIdentity: AccountIdentity;
  studioId: string;
  /** Absent for a studio's own picture, which belongs to no project. */
  projectId?: string | undefined;
}

/** How one file is answered. */
export type TicketOutcome =
  | {
      kind: "ticket";
      /** R2's id for the upload our server opened. */
      uploadId: string;
      /** The session token the first part carries. */
      token: string;
      storageKey: string;
      uploadUrl: string;
      assetKind: ReturnType<typeof assetService.detectAssetKind>;
      partSize: number;
      totalParts: number;
      taskId: string | undefined;
    }
  | {
      kind: "alreadyExists";
      assetId: string;
      /** A 3D model's task row, opened already done; absent elsewhere. */
      taskId?: string | undefined;
      fileUrl: string;
      assetKind: string;
      width: number | null;
      height: number | null;
      /** The media facts a Space stores beside the address, as a finished upload's result carries them (inner#2171). */
      coverUrl: string | null;
      durationSeconds: number | null;
      mimeType: string;
      sizeBytes: number;
    }
  | { kind: "refused"; reason: "too_large" }
  | { kind: "refused"; reason: "storage"; full: TierLimitReached }
  | {
      /**
       * The grant and task row were opened and are already settled as
       * aborted; the Worker did not open the upload.
       */
      kind: "openFailed";
      reason: string;
      taskId: string | undefined;
    };

/** A file answered with an opened upload. */
export type IssuedTicket = Extract<TicketOutcome, { kind: "ticket" }>;

/** A file whose grant and task row are open, waiting for its upload to open. */
interface Prepared {
  kind: "prepared";
  request: Parameters<typeof uploadTicketService.openSignedUpload>[0];
  assetKind: ReturnType<typeof assetService.detectAssetKind>;
  taskId: string | undefined;
}

/**
 * What an upload's task row says: a browser tool's export is shown as that
 * tool, every other upload by its file name.
 * @param item - The file.
 * @returns The row's action and label.
 */
function uploadRowOf(item: TicketItem): { action: NodeTaskAction; label: string } {
  if (item.purpose === "scene_model") return { action: "scene_import", label: item.label ?? item.filename };
  return item.source === "mini_tool" && item.tool_name !== undefined
    ? { action: "mini_tool", label: item.tool_name }
    : { action: "upload", label: item.filename };
}

/**
 * Fail when the ingest Worker is not configured. Without the secret the
 * Worker would reject every ticket we sign; without the base URL the browser
 * has nowhere to send its parts. Neither is anything the user did, so this is
 * our own misconfiguration and reads as a 500.
 * @throws {Error} When either setting is missing.
 */
function assertIngestConfigured(): void {
  if (!env.INGEST_SHARED_SECRET || !env.INGEST_BASE_URL) {
    logger.error(
      { hasSecret: Boolean(env.INGEST_SHARED_SECRET), hasBaseUrl: Boolean(env.INGEST_BASE_URL) },
      "upload_ticket_ingest_unconfigured",
    );
    throw new Error("ingest Worker is not configured: INGEST_BASE_URL and INGEST_SHARED_SECRET are both required");
  }
}

/**
 * Answer a transfer file (inner#1006). It never becomes an asset and never
 * counts toward storage, so neither the dedup ledger nor the storage
 * allowance is asked; its grant has no node and no space, so no task row.
 * The size cap is the route schema's.
 * @param scope - Where it goes and who asked.
 * @param size - The whole transfer file's size, signature line included.
 * @returns The opened upload.
 * @throws {Error} When the ingest Worker is not configured.
 * @throws {UploadOpenFailed} When the upload could not be opened; its grant is
 *   already settled as aborted.
 */
export async function issueTransferTicket(scope: TicketScope, size: number): Promise<IssuedTicket> {
  const { userId, studioId, projectId } = scope;
  assertIngestConfigured();

  const expiresAt = Date.now() + getStorageConfig().ingest.ticket_expires_seconds * 1000;
  const { key, taskId } = await openUpload(
    {
      ...(projectId !== undefined ? { projectId } : { studioId }),
      actingUserId: userId,
      declaredSize: size,
      taskType: TRANSFER_KEY_DIR,
      ext: ".transfer",
      expiresAt: new Date(expiresAt),
      context: {
        nodeId: null,
        spaceId: null,
        derived: true,
        filename: TRANSFER_FILENAME,
        assetSource: "transfer",
      },
    },
    { budgetMs: getNodeTaskConfig().default_budget_ms, action: "upload", label: TRANSFER_FILENAME },
    scope.accountIdentity,
  );
  const deadlineAt = await uploadDeadlineByKey(key);
  let opened;
  try {
    opened = await uploadTicketService.openSignedUpload({
      storageKey: key,
      studioId,
      userId,
      declaredSize: size,
      contentType: TRANSFER_MEDIA_TYPE,
      expiresAt,
      deadlineAt,
    });
  } catch (err) {
    // A transfer has no node to show a failed row on: the error goes on to
    // the error handler, which logs it once and answers 500. What settling
    // the grant raised is written down here, where it is known.
    if (err instanceof UploadOpenFailed && err.settled !== undefined) {
      noteIngestSideEffects(key, err.settled);
    }
    throw err;
  }
  logger.info({ key, uploadId: opened.uploadId, userId, size }, "transfer_ticket_issued");

  return {
    kind: "ticket",
    uploadId: opened.uploadId,
    token: opened.token,
    storageKey: key,
    uploadUrl: opened.uploadUrl,
    assetKind: assetService.detectAssetKind(TRANSFER_MEDIA_TYPE),
    partSize: opened.partSize,
    totalParts: opened.totalParts,
    taskId,
  };
}

/**
 * Answer one file: refuse it over the cap, settle it when the studio already
 * holds the content, refuse it when the caller's storage check says no, and
 * otherwise open its grant and row and then its upload.
 * @param scope - Where it goes and who asked.
 * @param item - The file.
 * @param admitStorage - Asked once this file needs room; a reached ceiling refuses it.
 * @returns The outcome.
 * @throws {Error} When the ingest Worker is not configured.
 * @throws {NotFoundError} When a cover's or an avatar's dedup hit is not a
 *   live picture of the studio.
 * @throws {ConflictError} When a cover's dedup hit finds the project archived
 *   since its check.
 */
export async function issueUploadTicket(
  scope: TicketScope,
  item: TicketItem,
  admitStorage: () => Promise<TierLimitReached | null>,
): Promise<TicketOutcome> {
  const prepared = await prepareUpload(scope, item, admitStorage);
  return prepared.kind === "prepared" ? openPrepared(scope, prepared) : prepared;
}

/**
 * Everything before opening the upload: the cap, the dedup pass, the storage
 * allowance, and the grant and task row.
 * @param scope - Where it goes and who asked.
 * @param item - The file.
 * @param admitStorage - Asked once this file needs room; a reached ceiling refuses it.
 * @param recordUserAction - Whether this file is the batch request's first accepted file.
 * @returns The answer when the file is settled here, otherwise what opening
 *   its upload needs.
 * @throws {Error} When the ingest Worker is not configured.
 * @throws {NotFoundError} When a cover's or an avatar's dedup hit is not a
 *   live picture of the studio.
 * @throws {ConflictError} When a cover's dedup hit finds the project archived
 *   since its check.
 */
async function prepareUpload(
  scope: TicketScope,
  item: TicketItem,
  admitStorage: () => Promise<TierLimitReached | null>,
  recordUserAction = true,
): Promise<TicketOutcome | Prepared> {
  const { userId, studioId, projectId } = scope;
  const { upload, ingest } = getStorageConfig();
  if (item.size > upload.max_upload_bytes) {
    logger.info({ size: item.size, cap: upload.max_upload_bytes, userId }, "upload_ticket_rejected_over_cap");
    return { kind: "refused", reason: "too_large" };
  }

  // Dedup: the owner studio already holding this content skips the upload
  // entirely — no key, no grant, no ticket.
  const landing = landingOf(scope, item);
  const dedupHit = await assetUploadService.checkUploadDedup({ studioId, contentHash: item.client_hash });
  if (dedupHit) {
    if (scope.accountIdentity?.userId !== userId || scope.accountIdentity.accessVersion === undefined) throw new AccountAccessError("session_ended");
    const accepted = await withActorAdmission(userId, async () => {
      // The hit is the user's latest choice of picture, so the target points at
      // it now; a hit that is not a live picture of this studio is refused.
      if (landing !== null) {
        await uploadLandingService.pointAtPicture(landing, dedupHit.assetId);
      }
      if (recordUserAction) await accountActivityRepo.recordActivity({ userId, projectId: projectId ?? null, kind: "project_action" });
      logger.info({ hash: item.client_hash, userId, studioId, projectId }, "upload_ticket_dedup_hit");
      const coverUrl = await assetRepo.findCoverUrlOf({ id: dedupHit.assetId, kind: dedupHit.kind });
      let announcement: assetUploadService.DedupAnnouncement | null = null;
      // No bytes move, but the node now shows something it did not show before:
      // a task row is opened and settled in the same pass, pointing at the
      // node's history row for this content (written now, or the one the node
      // already holds). The project activity feed gets nothing, because its only
      // shape for this is `asset:uploaded` and nothing was uploaded. A studio's
      // avatar has no project and no node, so there is nothing to settle.
      if (projectId !== undefined) {
        announcement = await assetUploadService.persistDedupHit({
          projectId,
          hit: dedupHit,
          userId,
          metadata: { filename: item.filename, size: item.size, mimeType: item.content_type },
          row: uploadRowOf(item),
          nodeId: item.node_id,
          spaceId: item.space_id,
          pose: item.pose,
        });
      }
      let sceneTaskId: string | undefined;
      if (item.purpose === "scene_model" && projectId !== undefined && item.space_id !== undefined) {
        sceneTaskId = await sceneTaskService.openDone({ projectId, spaceId: item.space_id, startedByUserId: userId, label: uploadRowOf(item).label, assetId: dedupHit.assetId });
      }
      return { announcement, coverUrl, sceneTaskId };
    }, scope.accountIdentity.accessVersion);
    const { announcement, coverUrl, sceneTaskId } = accepted;
    if (announcement != null) await assetUploadService.publishDedupHit(announcement);
    // Publish only after the fixed-identity SQL decision committed.
    const sceneLook = sceneLookOf(item);
    if (sceneLook !== null && projectId !== undefined && item.space_id !== undefined) {
      await emitSceneLookPicture({
        projectId, spaceId: item.space_id, target: sceneLook, picture: dedupHit.fileUrl, userId, uploadKey: crypto.randomUUID(),
      });
    }
    // A Space placeholder receives a hit the way a node does: the server announces the asset and collab writes the
    // placeholder, and a lost announcement fails the request.
    if (projectId !== undefined && item.space_id !== undefined && item.upload_id !== undefined && item.upload_target !== undefined) {
      await announceSpaceUploadAsset(
        { target: item.upload_target, projectId, spaceId: item.space_id, uploadId: item.upload_id },
        {
          id: dedupHit.assetId, kind: dedupHit.kind, fileUrl: dedupHit.fileUrl, mimeType: dedupHit.mimeType,
          width: dedupHit.width, height: dedupHit.height, durationSeconds: dedupHit.durationSeconds,
        },
        coverUrl,
      );
    }
    // A 3D model is reused from the Space's task list, so the hit opens that
    // row already holding the model (inner#1690).
    if (sceneTaskId !== undefined && projectId !== undefined && item.space_id !== undefined) {
      await publishSpaceTasksQuietly(projectId, item.space_id);
    }
    return {
      kind: "alreadyExists",
      assetId: dedupHit.assetId,
      taskId: sceneTaskId,
      fileUrl: dedupHit.fileUrl,
      assetKind: dedupHit.kind,
      width: dedupHit.width,
      height: dedupHit.height,
      coverUrl,
      durationSeconds: dedupHit.durationSeconds,
      mimeType: dedupHit.mimeType,
      sizeBytes: dedupHit.sizeBytes,
    };
  }

  // Storage gate, after the dedup return: that path consumes nothing.
  const full = await admitStorage();
  if (full !== null) return { kind: "refused", reason: "storage", full };

  // Both settings have to be present before a byte is authorised.
  assertIngestConfigured();

  const assetKind = assetService.detectAssetKind(item.content_type);
  // One rule for what may go in a key, shared with the lane that takes an
  // address. A separator or a query character spliced in makes publicUrl point
  // at a key R2 does not hold, and every read of that asset 404s.
  const ext = safeExt(item.filename);

  const expiresAt = Date.now() + ingest.ticket_expires_seconds * 1000;
  // The grant, and the task row this upload is on whatever node it lands on,
  // opened before the ticket that starts it (#186, design §4.6.5). Nothing
  // schedules a deadline: the row carries its own budget, and whoever opens
  // this node's task list is what judges it against the clock.
  const { key, taskId } = await openUpload(
    {
      ...(projectId !== undefined ? { projectId } : { studioId }),
      actingUserId: userId,
      declaredSize: item.size,
      taskType: assetKind,
      ext,
      expiresAt: new Date(expiresAt),
      context: {
        nodeId: item.node_id ?? null,
        ...(item.upload_id !== undefined && { spaceUploadId: item.upload_id, spaceUploadTarget: item.upload_target ?? null }),
        spaceId: item.space_id ?? null,
        source: item.source ?? null,
        toolName: item.tool_name ?? null,
        // Node-free models and covers write no row on the project activity feed.
        derived: item.purpose === "project_cover" || item.purpose === "scene_model" ? true : (item.derived ?? null),
        filename: item.filename,
        assetSource: item.purpose === "scene_model" || item.purpose === "scene_look" ? null : (item.purpose ?? null),
        sceneLook: sceneLookOf(item),
        pose: item.pose ?? null,
        ...(landing !== null && { landing }),
      },
    },
    { budgetMs: getNodeTaskConfig().default_budget_ms, ...uploadRowOf(item) },
    scope.accountIdentity,
    recordUserAction,
  );
  // The upload's two hours, read off the row or the grant just opened
  // (inner#1367). The ticket carries it; every session token the Worker
  // issues for this upload, and every call it makes for it, end there.
  const deadlineAt = await uploadDeadlineByKey(key);

  return {
    kind: "prepared",
    request: {
      storageKey: key,
      studioId,
      userId,
      declaredSize: item.size,
      contentType: item.content_type,
      expiresAt,
      deadlineAt,
    },
    assetKind,
    taskId,
  };
}

/**
 * Open a prepared file's upload at the ingest Worker, under its task's
 * deadline. A failure is already settled by the opener; it is answered as
 * `openFailed` so the node shows its one failed row and the user can retry.
 * @param scope - Who asked.
 * @param prepared - The file's grant, row and ticket request.
 * @returns The opened upload, or `openFailed`.
 * @throws {unknown} Anything other than an `UploadOpenFailed`.
 */
async function openPrepared(scope: TicketScope, prepared: Prepared): Promise<TicketOutcome> {
  const { request, assetKind, taskId } = prepared;
  const key = request.storageKey;
  let opened;
  try {
    opened = await uploadTicketService.openSignedUpload(request);
  } catch (err) {
    if (!(err instanceof UploadOpenFailed)) throw err;
    logger.error(
      {
        err: err.cause,
        settleError: err.settleError,
        key,
        userId: scope.userId,
        projectId: scope.projectId,
        reason: err.reason,
      },
      "upload_open_failed",
    );
    if (err.settled !== undefined) noteIngestSideEffects(key, err.settled);
    return { kind: "openFailed", reason: err.reason, taskId };
  }
  logger.info(
    { key, uploadId: opened.uploadId, kind: assetKind, totalParts: opened.totalParts, userId: scope.userId },
    "upload_ticket_issued",
  );

  return {
    kind: "ticket",
    uploadId: opened.uploadId,
    token: opened.token,
    storageKey: key,
    uploadUrl: opened.uploadUrl,
    assetKind,
    partSize: opened.partSize,
    totalParts: opened.totalParts,
    taskId,
  };
}

/** What every file of one batch shares: one browser tool's export, onto one Space. */
export interface TicketBatchContext {
  spaceId: string;
  toolName: string;
}

/**
 * Answer every file of one browser tool's export, in order. Files the studio
 * already holds settle as hits whatever its storage; the storage allowance is
 * asked once, at the first file that needs room, and refusing it refuses every
 * file that needs room. Every grant and row is opened first, one file after
 * another, then every upload is opened at once; a file whose upload did not
 * open is answered `openFailed` on its own.
 * @param scope - Where they go and who asked; `projectId` is required.
 * @param context - What they share.
 * @param items - The files, each on its own node.
 * @returns One outcome per file, in the order given.
 * @throws {AppError} Any storage refusal other than being full, and the errors {@link issueUploadTicket} throws.
 */
export async function issueUploadTicketBatch(
  scope: TicketScope & { projectId: string },
  context: TicketBatchContext,
  items: readonly TicketItem[],
): Promise<TicketOutcome[]> {
  let admitted: Promise<TierLimitReached | null> | undefined;
  /**
   * The studio's storage answer, asked once for the whole batch.
   * @returns The ceiling a file that needs room is refused for, or null while there is room.
   */
  const admit = (): Promise<TierLimitReached | null> =>
    (admitted ??= assertStudioStorageAllowance(scope.studioId, "upload", scope.userId).then(
      () => null,
      (err: unknown) => {
        if (err instanceof TierLimitReachedError) return err.reached;
        throw err;
      },
    ));
  const prepared: (TicketOutcome | Prepared)[] = [];
  let actionRecorded = false;
  for (const item of items) {
    prepared.push(
      await prepareUpload(
        scope,
        { ...item, space_id: context.spaceId, source: "mini_tool", tool_name: context.toolName },
        admit,
        !actionRecorded,
      ),
    );
    const outcome = prepared.at(-1);
    if (outcome && outcome.kind !== "refused") actionRecorded = true;
  }
  return Promise.all(
    prepared.map((file) => (file.kind === "prepared" ? openPrepared(scope, file) : file)),
  );
}
