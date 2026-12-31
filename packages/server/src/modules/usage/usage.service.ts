// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Studio and a Project used (inner#1045): files stored and credits
 * consumed. Consumption is read off the ledger, so a deployment that charges
 * nothing reports it too. The two are read apart: storage is as of now, and
 * what was consumed is over a range. An answer with parts is read in one
 * snapshot: its credits add up to their total, while its storage may come to
 * more, since a file several Projects use counts in each.
 */

import { assetRepo, db, getStudioStorageQuota } from "@breatic/core";
import { accountStorageUsage, creditLotRepo, projectRepo, spendLimitRepo, studioRepo } from "@breatic/domain";
import {
  parseCreditDecimal, serializeCreditMicro,
  type CreditDecimal, type LedgerFiltersView, type ProjectCreditUsageView, type ProjectStorageView, type StudioCreditUsageView,
  type StudioStorageView, type UsageMember, type UsageRange,
} from "@breatic/shared";
import { barsOf, windowOf, zoneOf } from "@server/modules/usage/usage-window.js";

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
 * The days a range covers on the user's own calendar, ending today.
 * @param range - The range.
 * @param timeZone - The zone the browser reported, if any.
 * @returns The window.
 */
async function currentWindow(range: UsageRange, timeZone: string | undefined): Promise<creditLotRepo.UsageWindow> {
  const zone = zoneOf(timeZone);
  return windowOf(range, zone, await creditLotRepo.todayIn(zone));
}

/**
 * What was consumed over a range, in all and bar by bar.
 * @param scope - The Studio or the Project.
 * @param range - The range.
 * @param window - The span it covers.
 * @returns The total and the bars.
 */
async function creditsOf(scope: Parameters<typeof creditLotRepo.sumConsumed>[0], range: UsageRange, window: creditLotRepo.UsageWindow): Promise<Pick<ProjectCreditUsageView, "consumed" | "bars">> {
  const parts = await creditLotRepo.sumConsumed(scope, window, range === "all" ? "month" : "day");
  return { consumed: totalOf(parts), bars: barsOf(range, window, parts) };
}

/**
 * Name people as a Studio's pages do.
 * @param studioId - The Studio.
 * @param userIds - The people.
 * @returns Each one's name and picture, and whether they can no longer spend its credits.
 */
async function identify(studioId: string, userIds: string[]): Promise<Map<string, Omit<UsageMember, "consumed">>> {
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
 * What a Studio stores, beside the whole account's storage and its limit.
 * @param studioId - The Studio.
 * @returns The view.
 */
export async function getStudioStorage(studioId: string): Promise<StudioStorageView> {
  return db.transaction(async () => {
    const [quota, studioBytes, byProject, unassignedBytes] = await Promise.all([
      getStudioStorageQuota(studioId),
      assetRepo.usageByStudio(studioId),
      assetRepo.usageByProject({ studioId }),
      assetRepo.usageOutsideProjects(studioId),
    ]);
    return {
      studioBytes,
      accountBytes: await accountStorageUsage(quota.adminUserId),
      limitBytes: quota.storageBytes,
      projects: [...byProject].map(([id, bytes]) => ({ id, bytes })),
      unassignedBytes,
    };
  }, { isolationLevel: "repeatable read" });
}

/**
 * What a Studio consumed.
 * @param studioId - The Studio.
 * @param range - The span it is read over.
 * @param timeZone - The user's zone, if the browser said.
 * @returns The view.
 */
export async function getStudioCreditUsage(studioId: string, range: UsageRange, timeZone?: string): Promise<StudioCreditUsageView> {
  const window = await currentWindow(range, timeZone);
  const scope = { studioId };
  return db.transaction(async () => {
    const [projects, credits, byProject, byActor] = await Promise.all([
      projectRepo.listNamesInStudio(studioId),
      creditsOf(scope, range, window),
      creditLotRepo.sumConsumed(scope, window, "project"),
      creditLotRepo.sumConsumed(scope, window, "actor"),
    ]);
    const consumed = new Map(byProject.map((part) => [part.key, totalOf([part])]));
    return {
      ...credits,
      projects: projects.map((project) => ({ ...project, consumed: consumed.get(project.id) ?? totalOf([]) })),
      unassigned: consumed.get(null) ?? totalOf([]),
      members: await membersOf(studioId, byActor),
    };
  }, { isolationLevel: "repeatable read" });
}

/**
 * What a Project stores.
 * @param projectId - The Project.
 * @returns The view.
 */
export async function getProjectStorage(projectId: string): Promise<ProjectStorageView> {
  return { bytes: (await assetRepo.usageByProject({ projectId })).get(projectId) ?? 0 };
}

/**
 * What a Project consumed.
 * @param project - The Project.
 * @param project.id - Its id.
 * @param project.studioId - Its Studio's id.
 * @param range - The span it is read over.
 * @param timeZone - The user's zone, if the browser said.
 * @returns The view.
 */
export async function getProjectCreditUsage(project: { id: string; studioId: string }, range: UsageRange, timeZone?: string): Promise<ProjectCreditUsageView> {
  const window = await currentWindow(range, timeZone);
  const scope = { projectId: project.id };
  return db.transaction(async () => {
    const [credits, byActor] = await Promise.all([creditsOf(scope, range, window), creditLotRepo.sumConsumed(scope, window, "actor")]);
    return { ...credits, members: await membersOf(project.studioId, byActor) };
  }, { isolationLevel: "repeatable read" });
}

/**
 * What a Studio consumed in the last 30 days, today included.
 * @param studioId - The Studio.
 * @param timeZone - The user's zone, if the browser said.
 * @returns The total.
 */
export async function consumedLast30Days(studioId: string, timeZone?: string): Promise<CreditDecimal> {
  return totalOf(await creditLotRepo.sumConsumed({ studioId }, await currentWindow("30d", timeZone), "day"));
}

/**
 * What a Studio's ledger can be narrowed to.
 * @param studioId - The Studio.
 * @returns Its Projects, archived ones too, and everyone its ledger names; the page puts them in its own language's order.
 */
export async function getLedgerFilters(studioId: string): Promise<LedgerFiltersView> {
  const [projects, actors] = await Promise.all([projectRepo.listNamesInStudio(studioId), creditLotRepo.listLedgerActors(studioId)]);
  const identities = await studioRepo.getPersonalIdentitiesByCreators(actors);
  return {
    projects: projects.map(({ id, name }) => ({ id, name })),
    members: actors.map((userId) => ({ userId, name: identities.get(userId)?.name ?? null })),
  };
}
