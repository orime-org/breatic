// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The storage gate (#89, membership block five). Whoever calls it is asking
 * permission to write bytes, and is either allowed to continue or thrown out
 * of with a 507.
 *
 * It gates the two paths #89 covers — the upload handshake and canvas task
 * creation. Other paths that end in stored bytes (the mini-tool endpoints,
 * `POST /canvas/understand`) deliberately do not call it this round; the
 * contract is that whoever writes comes through here, not that everyone
 * already does.
 *
 * ONE PRE-CHECK, BEFORE THE ACTION, AND NEVER AGAIN. Nothing is frozen and
 * nothing is reserved, so storage CAN end up over the ceiling — an accepted
 * outcome (user 2026-08-19), the same shape as the credit pre-check next to it
 * on the generation path. Reserving would need a hold / settle / expire
 * lifecycle for a marginal gain, and re-checking after the work has started
 * would only mean throwing away work already paid for.
 *
 * THE JUDGEMENT IS ABOUT THE STUDIO'S ADMIN, NOT THE OPERATOR. Bytes land in
 * the studio that owns the project, and a studio's ceilings are its current
 * admin's. So a team's editor is measured against the admin's account — never
 * against their own personal studio, however full that is.
 *
 * IT DOES NOT LOOK AT HOW BIG THIS WRITE IS. More than zero bytes left means
 * go ahead; zero left means full, and is already refused (user 2026-08-19).
 *
 * IT COMPLETES THE REFUSAL ITSELF rather than reporting a verdict. A caller
 * either continues or is thrown out of — there is no third answer for it to
 * act on, and no way for it to learn that storage was short and then carry on.
 * That is what makes the notification honest: this module knows the refusal
 * actually happened, where a function that merely answered questions could
 * only guess.
 */

import { assetService, studioStorageFull, storageFullError, tellAdminStorageFull, type StorageFull, type StorageWritePurpose } from "@breatic/domain";
import { logger } from "@breatic/core";

export { INSUFFICIENT_STORAGE, type StorageWritePurpose } from "@breatic/domain";

/**
 * Let a write proceed, or refuse it because the owning account's storage is
 * full.
 *
 * 507 rather than 409 or 413: 409 already means "that node is busy" to the
 * frontend's status-code switch, and 413 already means "this one file is too
 * big". 507 is the status the storage-quota case has (RFC 4918, and cloud
 * storage APIs use it for exactly this).
 * Answers nothing. Asking how much room is left is a different question with
 * a different audience — it belongs to the read side of the Studio and Project
 * property pages (#120), which will have no reason to refuse anything or to
 * mail anybody. Handing a caller numbers it does not need would only invite
 * one to make its own judgement beside this one.
 * @param projectId - The project the bytes are being written into; decides
 *   which studio's pool they land in, and therefore whose account is judged.
 * @param purpose - Upload or generate; only picks the wording of the refusal.
 * @throws {AppError} 507 when the account has no storage left.
 * @throws {NotFoundError} when the project does not exist.
 */
export async function assertStorageAllowance(
  projectId: string,
  purpose: StorageWritePurpose,
): Promise<void> {
  const studioId = await assetService.resolveOwnerStudioId(projectId);
  await assertStudioStorageAllowance(studioId, purpose);
}

/**
 * The same gate, for a caller that already holds the studio the bytes land in.
 * @param studioId - The studio whose pool the bytes land in; its current admin
 *   is the account judged.
 * @param purpose - Upload or generate; only picks the wording of the refusal.
 * @throws {AppError} 507 when the account has no storage left.
 */
export async function assertStudioStorageAllowance(
  studioId: string,
  purpose: StorageWritePurpose,
): Promise<void> {
  const full = await studioStorageFull(studioId);
  if (full === null) return;
  await noticeStorageFull(full, purpose);
  throw storageFullError(purpose);
}

/**
 * Record a refusal for a full account and tell its admin; never throws. Every refusal is logged, unlike the notice,
 * which the domain sends once per window: the log line is for whoever is on call, and silencing it would leave "how
 * often did this gate fire today, and for whom" with no answer after the first hit.
 * @param full - Whose storage is full, as the gate judged it.
 * @param purpose - Upload or generate.
 */
export async function noticeStorageFull(full: StorageFull, purpose: StorageWritePurpose): Promise<void> {
  const { studioId, adminUserId, storageBytes, usedBytes } = full;
  logger.info({ studioId, adminUserId, storageBytes, usedBytes, purpose }, "storage_quota_exceeded");
  for (const { event, err } of await tellAdminStorageFull(full)) logger.error({ err, adminUserId, studioId }, event);
}
