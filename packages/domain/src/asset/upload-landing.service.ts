// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A project's cover and a studio's avatar, pointed at by the backend once
 * their upload registers (breatic#1532 design 4.6a, F13).
 *
 * The ticket makes its upload the one the target waits for; the registration
 * of that upload points the target at the registered row only while the
 * target still waits for it, in the transaction that consumes the grant. A
 * later ticket, a ticket that found the picture already stored, or a removed
 * avatar all replace the wait, so whatever registers afterwards changes
 * nothing: the user's last choice stands. The user's action is recorded as
 * account activity when the ticket is issued; registration records none.
 */

import {
  accountActivityRepo,
  assetRepo,
  ConflictError,
  db,
  NotFoundError,
  projectEditsRepo,
  type DbTx,
} from "@breatic/core";
import { t } from "@breatic/shared";
import { resolveOwnerStudioId } from "@domain/asset/asset.service.js";
import type { PictureLanding, UploadGrant } from "@domain/asset/upload-grant.repo.js";
import * as projectRepo from "@domain/project/project.repo.js";
import * as studioRepo from "@domain/studio/studio.repo.js";

/**
 * The address of a live image the studio holds. Another studio's row, a
 * deleted one, a row that is not an image and an id that names nothing all
 * get the same answer.
 * @param studioId - The studio the picture has to belong to.
 * @param assetId - The ledger row.
 * @param tx - The caller's transaction.
 * @returns The row's address.
 * @throws {NotFoundError} When the studio holds no live image row with that id.
 */
async function pictureUrl(studioId: string, assetId: string, tx: DbTx): Promise<string> {
  const asset = await assetRepo.findLiveInStudio(studioId, assetId, tx);
  if (asset === null || asset.kind !== "image") throw new NotFoundError(t("server.error.not_found"));
  return asset.fileUrl;
}

/**
 * Make this upload the one the target waits for, in the ticket's transaction.
 * @param landing - The cover or the avatar.
 * @param storageKey - The upload's key.
 * @param tx - The ticket's transaction.
 * @throws {ConflictError} When the project was archived since its check.
 * @throws {NotFoundError} When the studio is gone.
 */
export async function markPendingPicture(landing: PictureLanding, storageKey: string, tx: DbTx): Promise<void> {
  if (landing.kind === "project_cover") {
    if (!await projectRepo.markCoverPending(landing.projectId, storageKey, tx)) {
      throw new ConflictError(t("server.project.archived"));
    }
    return;
  }
  if (!await studioRepo.markAvatarPending(landing.studioId, storageKey, tx)) {
    throw new NotFoundError(t("server.error.not_found"));
  }
}

/**
 * Point the target at a newly registered picture while it still waits for
 * this upload, in the transaction that consumes the grant. An archived
 * project keeps its cover, and says so: the registration stands, and the
 * caller writes down why the cover did not land (design 4.6a).
 * @param grant - The upload's grant, whose landing is a cover or an avatar.
 * @param assetId - The row the upload registered as.
 * @param tx - The registering transaction.
 * @returns `archived` when the cover did not land because its project was
 *   archived; otherwise null, whether it landed or a later choice replaced it.
 * @throws {Error} When the database rejects the write.
 */
export async function landPicture(grant: UploadGrant, assetId: string, tx: DbTx): Promise<"archived" | null> {
  const landing = grant.landing;
  if (landing?.kind !== "project_cover" && landing?.kind !== "studio_avatar") return null;
  const asset = await assetRepo.findLiveInStudio(grant.studioId, assetId, tx);
  if (asset === null || asset.kind !== "image") return null;
  if (landing.kind === "studio_avatar") {
    await studioRepo.landAvatar(landing.studioId, grant.storageKey, asset.fileUrl, tx);
    return null;
  }
  const landed = await projectRepo.landCover(landing.projectId, grant.storageKey, asset.fileUrl, tx);
  if (landed === "landed") await projectEditsRepo.touchProjectEdit(landing.projectId, tx);
  return landed === "archived" ? "archived" : null;
}

/**
 * Stop the target waiting for a voided upload, only while it still waits for
 * it, in the voiding transaction.
 * @param grant - The upload's grant, whose landing is a cover or an avatar.
 * @param tx - The voiding transaction.
 * @throws {Error} When the database rejects the write.
 */
export async function releasePendingPicture(grant: UploadGrant, tx: DbTx): Promise<void> {
  const landing = grant.landing;
  if (landing?.kind === "project_cover") await projectRepo.releaseCoverPending(landing.projectId, grant.storageKey, tx);
  else if (landing?.kind === "studio_avatar") await studioRepo.releaseAvatarPending(landing.studioId, grant.storageKey, tx);
}

/**
 * Point the target at a picture the studio already holds, found at the ticket:
 * the latest choice, so the target stops waiting for any earlier upload. A
 * cover records the user's edit in the same transaction.
 * @param landing - The cover or the avatar.
 * @param assetId - The row the ticket's dedup found.
 * @returns The picture's address.
 * @throws {NotFoundError} When the row is not a live image of the studio, or
 *   the studio is gone.
 * @throws {ConflictError} When the project was archived since its check.
 */
export async function pointAtPicture(landing: PictureLanding, assetId: string): Promise<string> {
  const studioId = landing.kind === "studio_avatar" ? landing.studioId : await resolveOwnerStudioId(landing.projectId);
  return db.transaction(async (tx) => {
    const url = await pictureUrl(studioId, assetId, tx);
    if (landing.kind === "studio_avatar") {
      if (await studioRepo.pointAvatar(landing.studioId, url, tx) === null) {
        throw new NotFoundError(t("server.error.not_found"));
      }
      return url;
    }
    if (!await projectRepo.pointCover(landing.projectId, url, tx)) throw new ConflictError(t("server.project.archived"));
    await projectEditsRepo.touchProjectEdit(landing.projectId, tx);
    await accountActivityRepo.recordActivity({ userId: landing.userId, projectId: landing.projectId, kind: "project_edit" }, tx);
    return url;
  });
}
