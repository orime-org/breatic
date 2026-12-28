// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Studio and a Project used (inner#1045): files stored and credits
 * consumed. Consumption is read off the ledger, so a deployment that charges
 * nothing reports it too. Each answer is read in one snapshot, so its parts
 * add up to its totals.
 */

import { assetRepo, db, getStudioStorageQuota } from "@breatic/core";
import { accountStorageUsage, creditLotRepo, projectRepo, spendLimitRepo, studioRepo } from "@breatic/domain";
import {
  parseCreditDecimal, serializeCreditMicro,
  type CreditDecimal, type LedgerFiltersView, type ProjectUsageView, type StudioUsageView, type UsageMember, type UsageRange,
} from "@breatic/shared";
import { barsOf, windowOf } from "@server/modules/usage/usage-window.js";

/** What a sum by one split came to. */
type Parts = Awaited<ReturnType<typeof creditLotRepo.sumConsumed>>;

/**
 * Add parts up.
 * @param parts - The parts.
 * @returns Their total.
 */
function totalOf(parts: Parts): CreditDecimal {
  return serializeCreditMicro(parts.reduce((sum, part) => sum + parseCreditDecimal(part.consumed), 0n));
}

/**
 * Name people as a Studio's pages do.
 * @param studioId - The Studio.
 * @param userIds - The people.
 * @returns Each one's name and picture, and whether they can no longer spend its credits.
 */
async function identify(studioId: string, userIds: string[]): Promise<Map<string, LedgerFiltersView["members"][number]>> {
  const [identities, payers] = await Promise.all([studioRepo.getPersonalIdentitiesByCreators(userIds), spendLimitRepo.listPayers(studioId)]);
  const current = new Set(payers.map((payer) => payer.userId));
  return new Map(userIds.map((userId) => {
    const identity = identities.get(userId);
    return [userId, { userId, name: identity?.name ?? null, avatarUrl: identity?.avatarUrl ?? null, former: !current.has(userId) }];
  }));
}

/**
 * What each person used, most first.
 * @param studioId - The Studio that pays.
 * @param byActor - What was consumed per person.
 * @returns One entry per person who used anything.
 */
async function membersOf(studioId: string, byActor: Parts): Promise<UsageMember[]> {
  const people = await identify(studioId, byActor.flatMap((part) => part.key ?? []));
  return byActor
    .map((part) => ({ ...(people.get(part.key ?? "") ?? { userId: null, name: null, avatarUrl: null, former: false }), micro: parseCreditDecimal(part.consumed) }))
    .sort((a, b) => (a.micro === b.micro ? 0 : a.micro < b.micro ? 1 : -1))
    .map(({ micro, ...person }) => ({ ...person, consumed: serializeCreditMicro(micro) }));
}

/**
 * What a Studio used.
 * @param studioId - The Studio.
 * @param range - The span its credits are read over; storage is as of now.
 * @param timeZone - The user's zone, if the browser said.
 * @returns The view.
 */
export async function getStudioUsage(studioId: string, range: UsageRange, timeZone?: string): Promise<StudioUsageView> {
  const window = windowOf(range, timeZone);
  const scope = { studioId };
  return db.transaction(async () => {
    const [quota, studioBytes, byProjectBytes, unassignedBytes, projects, bySpan, byProject, byActor] = await Promise.all([
      getStudioStorageQuota(studioId),
      assetRepo.usageByStudio(studioId),
      assetRepo.usageByProject(scope),
      assetRepo.usageOutsideProjects(studioId),
      projectRepo.listNamesInStudio(studioId),
      creditLotRepo.sumConsumed(scope, window, range === "all" ? "month" : "day"),
      creditLotRepo.sumConsumed(scope, window, "project"),
      creditLotRepo.sumConsumed(scope, window, "actor"),
    ]);
    const consumed = new Map(byProject.map((part) => [part.key, part]));
    const listed = projects.filter((project) => !project.deleted || consumed.has(project.id) || byProjectBytes.has(project.id));
    return {
      storage: { studioBytes, accountBytes: await accountStorageUsage(quota.adminUserId), limitBytes: quota.storageBytes },
      credits: { consumed: totalOf(bySpan), bars: barsOf(range, window, bySpan) },
      projects: listed.map(({ deleted: _deleted, ...project }) => ({
        ...project, storageBytes: byProjectBytes.get(project.id) ?? 0, consumed: totalOf([consumed.get(project.id) ?? []].flat()),
      })),
      unassigned: { storageBytes: unassignedBytes, consumed: totalOf([consumed.get(null) ?? []].flat()) },
      members: await membersOf(studioId, byActor),
    };
  }, { isolationLevel: "repeatable read" });
}

/**
 * What a Project used.
 * @param project - The Project.
 * @param project.id - Its id.
 * @param project.studioId - Its Studio's id.
 * @param range - The span its credits are read over; storage is as of now.
 * @param timeZone - The user's zone, if the browser said.
 * @returns The view.
 */
export async function getProjectUsage(project: { id: string; studioId: string }, range: UsageRange, timeZone?: string): Promise<ProjectUsageView> {
  const window = windowOf(range, timeZone);
  const scope = { projectId: project.id };
  return db.transaction(async () => {
    const [bytes, bySpan, byActor] = await Promise.all([
      assetRepo.usageByProject(scope),
      creditLotRepo.sumConsumed(scope, window, range === "all" ? "month" : "day"),
      creditLotRepo.sumConsumed(scope, window, "actor"),
    ]);
    return {
      storageBytes: bytes.get(project.id) ?? 0,
      credits: { consumed: totalOf(bySpan), bars: barsOf(range, window, bySpan) },
      members: await membersOf(project.studioId, byActor),
    };
  }, { isolationLevel: "repeatable read" });
}

/**
 * What a Studio consumed in the last 30 days, today included.
 * @param studioId - The Studio.
 * @param timeZone - The user's zone, if the browser said.
 * @returns The total.
 */
export async function consumedLast30Days(studioId: string, timeZone?: string): Promise<CreditDecimal> {
  return totalOf(await creditLotRepo.sumConsumed({ studioId }, windowOf("30d", timeZone), "day"));
}

/**
 * What a Studio's ledger can be narrowed to.
 * @param studioId - The Studio.
 * @returns Its Projects, archived ones too, and everyone its ledger names, by name.
 */
export async function getLedgerFilters(studioId: string): Promise<LedgerFiltersView> {
  const [projects, actors] = await Promise.all([projectRepo.listNamesInStudio(studioId), creditLotRepo.listLedgerActors(studioId)]);
  const members = [...(await identify(studioId, actors)).values()];
  return {
    projects: projects.filter((project) => !project.deleted).map(({ id, name, archived }) => ({ id, name, archived })),
    members: members.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")),
  };
}
