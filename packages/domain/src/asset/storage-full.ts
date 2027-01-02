// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The judgement of the storage gate (#89, membership block five): whether the storage a write would land in is full.
 * A Studio's ceiling is its current admin's, and the admin's usage is every Studio they control (#1826 §5.3): their
 * personal Studio and every team Studio they administer now, summed raw. More than zero bytes left lets the write go
 * ahead; the size of this write is not looked at. Refusing, and telling the admin, are the caller's.
 */

import { getStudioStorageQuota, TierLimitReachedError } from "@breatic/core";
import { t, type TierLimitReached } from "@breatic/shared";
import { resolveOwnerStudioId } from "@domain/asset/asset.service.js";
import { usageByStudios } from "@domain/asset/asset.repo.js";
import { tierLimitRemedy } from "@domain/membership/tier-limit.js";
import { getPersonalByCreator, listTeamStudioIdsAdministeredBy } from "@domain/studio/studio.repo.js";

/** Whose storage is full, when it is. */
export interface StorageFull {
  studioId: string;
  adminUserId: string;
  /** Whether the admin's effective tier is enterprise, which decides what the admin's notice says and what the refusal offers to do. */
  enterprise: boolean;
  storageBytes: number;
  usedBytes: number;
}

/**
 * Total live storage an account uses across all studios it controls, in bytes.
 * @param userId - The account.
 * @returns The raw byte total over the account's personal and administered team studios.
 * @throws {Error} When the studio or asset queries fail.
 */
export async function accountStorageUsage(userId: string): Promise<number> {
  const personal = await getPersonalByCreator(userId);
  const teamIds = await listTeamStudioIdsAdministeredBy(userId);
  return usageByStudios(personal ? [personal.id, ...teamIds] : teamIds);
}

/**
 * Whether the storage of a Studio is full.
 * @param studioId - The Studio whose pool the bytes land in.
 * @returns Who is full, or null when there is room or no ceiling.
 * @throws {Error} When the membership or usage cannot be read.
 */
export async function studioStorageFull(studioId: string): Promise<StorageFull | null> {
  const { adminUserId, storageBytes, enterprise } = await getStudioStorageQuota(studioId);
  // Only an enterprise account without a saved agreement is uncapped (inner#1968).
  if (storageBytes === null) return null;
  const usedBytes = await accountStorageUsage(adminUserId);
  return storageBytes - usedBytes <= 0 ? { studioId, adminUserId, enterprise, storageBytes, usedBytes } : null;
}

/**
 * Whether the storage of the Studio owning a Project is full.
 * @param projectId - The Project the bytes would land in.
 * @returns Who is full, or null when there is room or no ceiling.
 * @throws {NotFoundError} When the Project has no live Studio.
 */
export async function storageFullFor(projectId: string): Promise<StorageFull | null> {
  return studioStorageFull(await resolveOwnerStudioId(projectId));
}

/** Which write is being attempted; only decides which sentence the user reads. */
export type StorageWritePurpose = "upload" | "generate";

/** HTTP 507 Insufficient Storage (RFC 4918 §11.5): 409 already means a busy node and 413 one file too big. */
export const INSUFFICIENT_STORAGE = 507;

/**
 * Full storage as told to the person acting: the total is the paying account's own, so nobody else is told it.
 * @param full - Whose storage is full.
 * @param userId - Who is acting.
 * @returns The reached ceiling.
 */
export function storageLimitReached(full: StorageFull, userId: string): TierLimitReached {
  return { limit: "storage", max: full.adminUserId === userId ? full.storageBytes : null, remedy: tierLimitRemedy(full, userId) };
}

/**
 * The refusal of a write whose storage is full.
 * @param full - Whose storage is full.
 * @param purpose - Upload or generate.
 * @param userId - Who is writing.
 * @returns The 507.
 */
export function storageFullError(full: StorageFull, purpose: StorageWritePurpose, userId: string): TierLimitReachedError {
  return new TierLimitReachedError(
    INSUFFICIENT_STORAGE,
    t(purpose === "upload" ? "server.storage.quota_exceeded_upload" : "server.storage.quota_exceeded_generate"),
    storageLimitReached(full, userId),
  );
}
