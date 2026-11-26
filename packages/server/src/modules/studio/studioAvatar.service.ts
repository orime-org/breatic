// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Studio avatar: clearing it.
 *
 * The picture is an ordinary asset, uploaded the way every asset is, and the
 * backend points the studio at it once the upload registers (breatic#1532
 * design 4.6a); removing it is the one step taken here.
 */

import { studioRepo } from "@breatic/domain";
import { AppError } from "@breatic/core";
import { t } from "@breatic/shared";
import type { Studio } from "@breatic/shared";

/**
 * Remove a studio's avatar, falling the UI back to initials, and stop waiting
 * for any avatar upload in the same statement, so one still in flight never
 * brings an avatar back.
 *
 * Clears the columns only. The stored object stays where it is — runtime never
 * deletes from storage, and the row no longer references it, so it is simply
 * unreferenced from here on.
 * @param slug - The studio's URL handle
 * @returns The updated studio
 * @throws {AppError} 404 no such studio — reachable over HTTP only through a
 *   soft-delete racing the role middleware's lookup
 */
export async function clearAvatar(slug: string): Promise<Studio> {
  const studio = await studioRepo.getBySlug(slug);
  if (!studio) throw new AppError(404, t("server.error.not_found"));
  const updated = await studioRepo.updateStudio(studio.id, { avatarUrl: null, avatarPendingKey: null });
  if (!updated) throw new AppError(404, t("server.error.not_found"));
  return updated;
}
