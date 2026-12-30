// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What `GET /tier-limits` answers (inner#1040): the ceilings already reached, asked with the permission of the write
 * they would refuse. It takes no lock, so the write still decides.
 */

import { projectAuthService } from "@breatic/core";
import { assetService, studioAuthService, studioRepo, studioStorageFull, storageLimitReached } from "@breatic/domain";
import { hasRoleAtLeast, type TierLimitReached, type TierLimitsAnswer } from "@breatic/shared";
import * as projectService from "@server/modules/project/project.service.js";
import * as tierLimits from "@server/modules/account/tier-limits.service.js";

/** Which ceiling is asked about, and where. */
export type TierLimitQuestion =
  | { limit: "team_studios" }
  | { limit: "projects"; studioId?: string }
  | { limit: "studio_members"; studioId: string }
  | { limit: "project_members"; projectId: string }
  | { limit: "storage"; projectId: string }
  | { limit: "storage"; studioId: string };

/**
 * The studio a file would be stored in, once the caller may store one there: a project's editors, whoever may change
 * its cover, and a studio's admin for the studio's own picture.
 * @param where - The project or the studio.
 * @param userId - The caller.
 * @returns The studio's id.
 * @throws {NotFoundError} When the project is missing or hidden from the caller.
 * @throws {ForbiddenError} When the caller may not store there.
 * @throws {ConflictError} When the project is archived.
 */
async function storageStudio(where: { projectId: string } | { studioId: string }, userId: string): Promise<string> {
  if ("studioId" in where) {
    await studioAuthService.assertStudioRole(userId, where.studioId, "admin");
    return where.studioId;
  }
  const { projectId } = where;
  const role = await projectAuthService.loadProjectRole(userId, projectId);
  if (role === null || !hasRoleAtLeast(role, "editor")) await projectService.assertMayManage(projectId, userId);
  return assetService.resolveOwnerStudioId(projectId);
}

/**
 * The full studios among those the caller may create a project in.
 * @param userId - The caller.
 * @returns Each one's ceiling, with the studio it belongs to.
 * @throws {Error} When a membership cannot be read.
 */
async function fullStudios(userId: string): Promise<TierLimitsAnswer["full"]> {
  const studios = (await studioRepo.listByUser(userId)).filter(({ myStudioRole }) => myStudioRole === "admin" || myStudioRole === "maintainer");
  const answers = await Promise.all(studios.map(async ({ id }) => ({ studioId: id, full: await tierLimits.projectsFull(id, userId) })));
  return answers.flatMap(({ studioId, full }) => (full === null ? [] : [{ ...full, studioId }]));
}

/**
 * The reached ceilings the question is about.
 * @param question - Which ceiling, and where.
 * @param userId - The caller.
 * @returns Every reached one; empty while there is room.
 * @throws {NotFoundError} When the project is missing or hidden from the caller.
 * @throws {ForbiddenError} When the caller may not make the write asked about.
 * @throws {ConflictError} When the project is archived.
 */
export async function reachedTierLimits(question: TierLimitQuestion, userId: string): Promise<TierLimitsAnswer> {
  let full: TierLimitReached | null;
  switch (question.limit) {
    case "team_studios":
      full = await tierLimits.teamStudiosFull(userId);
      break;
    case "projects": {
      if (question.studioId === undefined) return { full: await fullStudios(userId) };
      await projectService.assertMayCreateIn(userId, question.studioId);
      full = await tierLimits.projectsFull(question.studioId, userId);
      return { full: full === null ? [] : [{ ...full, studioId: question.studioId }] };
    }
    case "studio_members":
      await studioAuthService.assertStudioRole(userId, question.studioId, "admin");
      full = await tierLimits.studioMembersFull(question.studioId, userId);
      break;
    case "project_members":
      await projectService.assertAccess(question.projectId, userId, "owner");
      full = await tierLimits.projectMembersFull({ id: question.projectId, studioId: await assetService.resolveOwnerStudioId(question.projectId) }, userId);
      break;
    case "storage": {
      const storage = await studioStorageFull(await storageStudio(question, userId));
      full = storage === null ? null : storageLimitReached(storage, userId);
      break;
    }
  }
  return { full: full === null ? [] : [full] };
}
