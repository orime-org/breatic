// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the storage a write in a Project would land in is full: the judgement of the storage gate (#89), without its
 * refusal and without telling the admin, for an admission that ends on a node instead of answering a request (a
 * proposal card's run step, inner#2193). A Studio's ceiling is its current admin's, and the admin's usage is every
 * Studio they control; more than zero bytes left lets the write go ahead.
 */

import { getStudioStorageQuota } from "@breatic/core";
import { resolveOwnerStudioId } from "@domain/asset/asset.service.js";
import { usageByStudios } from "@domain/asset/asset.repo.js";
import { getPersonalByCreator, listTeamStudioIdsAdministeredBy } from "@domain/studio/studio.repo.js";

/** Whose storage is full, when it is. */
export interface StorageFull {
  studioId: string;
  adminUserId: string;
}

/**
 * Whether the storage of the Studio owning a Project is full.
 * @param projectId - The Project the bytes would land in.
 * @returns Who is full, or null when there is room or no ceiling.
 * @throws {NotFoundError} When the Project has no live Studio.
 */
export async function storageFullFor(projectId: string): Promise<StorageFull | null> {
  const studioId = await resolveOwnerStudioId(projectId);
  const { adminUserId, storageBytes } = await getStudioStorageQuota(studioId);
  if (storageBytes === null) return null;
  const personal = await getPersonalByCreator(adminUserId);
  const teamIds = await listTeamStudioIdsAdministeredBy(adminUserId);
  const used = await usageByStudios(personal ? [personal.id, ...teamIds] : teamIds);
  return storageBytes - used <= 0 ? { studioId, adminUserId } : null;
}
