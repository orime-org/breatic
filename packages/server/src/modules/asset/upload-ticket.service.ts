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

import { accountActivityRepo } from "@breatic/core";
import { AppError, env, getNodeTaskConfig, getStorageConfig, logger } from "@breatic/core";
import {
  announceDocumentUploadAsset,
  announceFocusImage,
  announceFocusImageUploading,
  assetService,
  type GrantFocusImage,
  emitSceneLookPicture,
  safeExt,
  sceneTaskService,
  uploadDeadlineByKey,
  UploadOpenFailed,
  uploadLandingService,
  uploadTicketService,
  type SceneLookTarget,
  type UploadLanding,
} from "@breatic/domain";
import { TRANSFER_KEY_DIR, TRANSFER_MEDIA_TYPE, type FocusImageTicket, type NodeTaskAction } from "@breatic/shared";

import * as assetUploadService from "@server/modules/asset/assetUpload.service.js";
import { noteIngestSideEffects } from "@server/modules/asset/ingest-side-effects.js";
import { INSUFFICIENT_STORAGE, assertStudioStorageAllowance } from "@server/modules/asset/storageQuota.service.js";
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
  /** The Document body block the bytes land in, by its `uploadId` (breatic#1574). */
  upload_id?: string | undefined;
  source?: "mini_tool" | undefined;
  tool_name?: string | undefined;
  derived?: boolean | undefined;
  purpose?: "project_cover" | "studio_avatar" | "scene_model" | "scene_look" | undefined;
  /** The model's name, on a scene model upload. */
  label?: string | undefined;
  /** The focus image a crop becomes, in the pool of the node it names on `space_id` (#1580). */
  focusImage?: FocusImageTicket | undefined;
  /** The 3D object, part and the part's starting picture, on a part picture upload (inner#1693). */
  object_id?: string | undefined;
  part?: string | undefined;
  start_map?: string | null | undefined;
}

/**
 * The pool a focus crop lands in and what it becomes there.
 * @param scope - Where the upload goes.
 * @param item - The file.
 * @returns The target, or null for an upload that is not a focus crop.
 */
function focusTargetOf(scope: TicketScope, item: TicketItem): { projectId: string; focusImage: GrantFocusImage } | null {
  if (item.focusImage === undefined || item.space_id === undefined || scope.projectId === undefined) return null;
  return { projectId: scope.projectId, focusImage: { ...item.focusImage, spaceId: item.space_id } };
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
 * Where a file's result lands once it registers: a project's cover or a
 * studio's avatar; nowhere for any other upload.
 * @param scope - Where it goes and who asked.
 * @param item - The file.
 * @returns The landing, or null.
 */
function landingOf(scope: TicketScope, item: TicketItem): UploadLanding | null {
  if (item.purpose === "project_cover" && scope.projectId !== undefined) {
    return { kind: "project_cover", projectId: scope.projectId, userId: scope.userId };
  }
  if (item.purpose === "studio_avatar") return { kind: "studio_avatar", studioId: scope.studioId };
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
    }
  | { kind: "refused"; reason: "too_large" | "storage" }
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
 * @param admitStorage - Asked once this file needs room; false refuses it.
 * @returns The outcome.
 * @throws {Error} When the ingest Worker is not configured, or a focus crop
 *   the studio already holds cannot be sent to its node.
 * @throws {NotFoundError} When a cover's or an avatar's dedup hit is not a
 *   live picture of the studio.
 * @throws {ConflictError} When a cover's dedup hit finds the project archived
 *   since its check.
 */
export async function issueUploadTicket(
  scope: TicketScope,
  item: TicketItem,
  admitStorage: () => Promise<boolean>,
): Promise<TicketOutcome> {
  const prepared = await prepareUpload(scope, item, admitStorage);
  return prepared.kind === "prepared" ? openPrepared(scope, prepared) : prepared;
}

/**
 * Everything before opening the upload: the cap, the dedup pass, the storage
 * allowance, and the grant and task row.
 * @param scope - Where it goes and who asked.
 * @param item - The file.
 * @param admitStorage - Asked once this file needs room; false refuses it.
 * @param recordUserAction - Whether this file is the batch request's first accepted file.
 * @returns The answer when the file is settled here, otherwise what opening
 *   its upload needs.
 * @throws {Error} When the ingest Worker is not configured, or a focus crop
 *   the studio already holds cannot be sent to its node.
 * @throws {NotFoundError} When a cover's or an avatar's dedup hit is not a
 *   live picture of the studio.
 * @throws {ConflictError} When a cover's dedup hit finds the project archived
 *   since its check.
 */
async function prepareUpload(
  scope: TicketScope,
  item: TicketItem,
  admitStorage: () => Promise<boolean>,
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
    // The hit is the user's latest choice of picture, so the target points at
    // it now; a hit that is not a live picture of this studio is refused.
    if (landing !== null) {
      await uploadLandingService.pointAtPicture(landing, dedupHit.assetId);
    }
    if (recordUserAction) await accountActivityRepo.recordActivity({ userId, projectId: projectId ?? null, kind: "project_action" });
    logger.info({ hash: item.client_hash, userId, studioId, projectId }, "upload_ticket_dedup_hit");
    // No bytes move, but the node now shows something it did not show before:
    // a task row is opened and settled in the same pass, pointing at the
    // node's history row for this content (written now, or the one the node
    // already holds). The project activity feed gets nothing, because its only
    // shape for this is `asset:uploaded` and nothing was uploaded. A studio's
    // avatar has no project and no node, so there is nothing to settle.
    if (projectId !== undefined) {
      await assetUploadService.settleDedupHit({
        projectId,
        hit: dedupHit,
        userId,
        metadata: { filename: item.filename, size: item.size, mimeType: item.content_type },
        row: uploadRowOf(item),
        nodeId: item.node_id,
        spaceId: item.space_id,
      });
    }
    // A part picture the studio already holds goes onto its part through the
    // same announcement a stored upload makes; nothing else would make it.
    const sceneLook = sceneLookOf(item);
    if (sceneLook !== null && projectId !== undefined && item.space_id !== undefined) {
      await emitSceneLookPicture({
        projectId, spaceId: item.space_id, target: sceneLook, picture: dedupHit.assetId, userId, uploadKey: crypto.randomUUID(),
      });
    }
    // A Document block receives a hit the way a node does: the server announces the asset and collab writes the
    // block, and a lost announcement fails the request.
    if (projectId !== undefined && item.space_id !== undefined && item.upload_id !== undefined) {
      await announceDocumentUploadAsset(
        { projectId, spaceId: item.space_id, uploadId: item.upload_id },
        { kind: dedupHit.kind, fileUrl: dedupHit.fileUrl, width: dedupHit.width, height: dedupHit.height },
      );
    }
    // A focus crop already in the studio goes straight to its pool; a lost announcement fails the request.
    const focusTarget = focusTargetOf(scope, item);
    if (focusTarget !== null) await announceFocusImage(focusTarget, { kind: dedupHit.kind, fileUrl: dedupHit.fileUrl });
    // A 3D model is reused from the Space's task list, so the hit opens that
    // row already holding the model (inner#1690).
    let sceneTaskId: string | undefined;
    if (item.purpose === "scene_model" && projectId !== undefined && item.space_id !== undefined) {
      sceneTaskId = await sceneTaskService.openDone({
        projectId,
        spaceId: item.space_id,
        startedByUserId: userId,
        label: uploadRowOf(item).label,
        assetId: dedupHit.assetId,
      });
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
    };
  }

  // Storage gate, after the dedup return: that path consumes nothing.
  if (!(await admitStorage())) return { kind: "refused", reason: "storage" };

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
        ...(item.upload_id !== undefined && { documentUploadId: item.upload_id }),
        ...(item.focusImage !== undefined && { focusImage: focusTargetOf(scope, item)?.focusImage ?? null }),
        spaceId: item.space_id ?? null,
        source: item.source ?? null,
        toolName: item.tool_name ?? null,
        // Node-free models and covers write no row on the project activity feed.
        derived: item.purpose === "project_cover" || item.purpose === "scene_model" ? true : (item.derived ?? null),
        filename: item.filename,
        assetSource: item.purpose === "scene_model" || item.purpose === "scene_look" ? null : (item.purpose ?? null),
        sceneLook: sceneLookOf(item),
        ...(landing !== null && { landing }),
      },
    },
    { budgetMs: getNodeTaskConfig().default_budget_ms, ...uploadRowOf(item) },
    recordUserAction,
  );
  // A focus crop shows as uploading in its node once its grant is open, as a node's upload shows its task row, until
  // its ending takes it out or its deadline passes; a lost notice only hides the wait, from the uploader too once the
  // bytes are sent.
  const focusOpened = focusTargetOf(scope, item);
  if (focusOpened !== null) {
    await announceFocusImageUploading(focusOpened, key).catch((err: unknown) => {
      logger.error({ err, key, userId, projectId }, "focus_image_uploading_publish_failed");
    });
  }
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
  let admitted: Promise<boolean> | undefined;
  /**
   * The studio's storage answer, asked once for the whole batch.
   * @returns Whether a file that needs room may have it.
   */
  const admit = (): Promise<boolean> =>
    (admitted ??= assertStudioStorageAllowance(scope.studioId, "upload").then(
      () => true,
      (err: unknown) => {
        if (err instanceof AppError && err.statusCode === INSUFFICIENT_STORAGE) return false;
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
