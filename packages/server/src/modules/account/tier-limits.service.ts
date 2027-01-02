// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a studio or an account is at one of its plan's four counted ceilings (inner#1040).
 *
 * The one judgement of each: a write asks it under the lock that serialises it against others of its kind, and
 * `GET /tier-limits` asks it without one before the write is made, so the two cannot count differently. Storage has
 * its own judgement in domain (`studioStorageFull`), which the worker shares.
 */

import { getAccountPlan, getStudioPlan, lockAccountPlan, projectMembersRepo, TierLimitReachedError, type DbTx } from "@breatic/core";
import { projectRepo, studioRepo, tierLimitRemedy } from "@breatic/domain";
import { t, type TierLimit, type TierLimitReached } from "@breatic/shared";

/** A reached ceiling on a count, which has a number for everyone. */
export type CountLimitReached = TierLimitReached & { limit: Exclude<TierLimit, "storage">; max: number };

/**
 * Whether an account administers as many team studios as its plan allows.
 * @param userId - The account, which is also the person acting.
 * @param tx - The creating transaction, which then holds the account's row; absent when only asking.
 * @returns The ceiling, or null while there is room.
 * @throws {Error} When the membership cannot be read.
 */
export async function teamStudiosFull(userId: string, tx?: DbTx): Promise<CountLimitReached | null> {
  const plan = await (tx === undefined ? getAccountPlan(userId) : lockAccountPlan(userId, tx));
  const max = plan.limits.team_studios;
  if ((await studioRepo.countTeamStudiosAdministeredBy(userId, tx)) < max) return null;
  return { limit: "team_studios", max, remedy: tierLimitRemedy(plan, userId) };
}

/**
 * Whether a studio holds as many live projects as its plan allows.
 * @param studioId - The studio.
 * @param userId - Who is acting.
 * @param tx - The enclosing transaction, when there is one.
 * @returns The ceiling, or null while there is room.
 * @throws {Error} When the membership cannot be read.
 */
export async function projectsFull(studioId: string, userId: string, tx?: DbTx): Promise<CountLimitReached | null> {
  const plan = await getStudioPlan(studioId, tx);
  const max = plan.limits.projects_per_studio;
  if ((await projectRepo.countLiveProjectsInStudio(studioId, tx)) < max) return null;
  return { limit: "projects", max, remedy: tierLimitRemedy(plan, userId) };
}

/**
 * Whether a studio has as many members as its plan allows.
 * @param studioId - The studio.
 * @param userId - Who is acting.
 * @param tx - The enclosing transaction, when there is one.
 * @returns The ceiling, or null while there is room.
 * @throws {Error} When the membership cannot be read.
 */
export async function studioMembersFull(studioId: string, userId: string, tx?: DbTx): Promise<CountLimitReached | null> {
  const plan = await getStudioPlan(studioId, tx);
  const max = plan.limits.studio_members;
  if (((await studioRepo.countMembersByStudioIds([studioId], tx)).get(studioId) ?? 0) < max) return null;
  return { limit: "studio_members", max, remedy: tierLimitRemedy(plan, userId) };
}

/**
 * Whether a project has as many collaborators as its studio's plan allows.
 * @param project - The project and the studio it belongs to.
 * @param project.id - The project.
 * @param project.studioId - Its studio.
 * @param userId - Who is acting.
 * @param tx - The enclosing transaction, when there is one.
 * @returns The ceiling, or null while there is room.
 * @throws {Error} When the membership cannot be read.
 */
export async function projectMembersFull(project: { id: string; studioId: string }, userId: string, tx?: DbTx): Promise<CountLimitReached | null> {
  const plan = await getStudioPlan(project.studioId, tx);
  const max = plan.limits.project_members;
  if ((await projectMembersRepo.countCollaborators(project.id, tx)) < max) return null;
  return { limit: "project_members", max, remedy: tierLimitRemedy(plan, userId) };
}

/** Each counted ceiling's sentence. */
const SENTENCES: Record<CountLimitReached["limit"], string> = {
  team_studios: "server.studio.team_limit_reached",
  projects: "server.project.limit_reached",
  studio_members: "server.studio.member_limit_reached",
  project_members: "server.project.collaborator_limit_reached",
};

/**
 * The refusal of a write that would pass a counted ceiling.
 * @param reached - The ceiling.
 * @param sentence - The message, when the write has its own.
 * @returns The 409.
 */
export function tierLimitError(reached: CountLimitReached, sentence: string = SENTENCES[reached.limit]): TierLimitReachedError {
  return new TierLimitReachedError(409, t(sentence, { limit: reached.max }), reached);
}
