// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The read side of credits (task #11) — what the overlay and the studio's
 * credits tab display.
 *
 * Credits leave here as canonical decimals; stored and aggregate values keep
 * their full precision through the shared serialization boundary.
 */

import { activityOf, assetService, creditHoldService, creditSourceRepo, creditLotRepo, creditLotService, modelDisplayName, taskRepo } from "@breatic/domain";
import type { LotContext, PayerLedgerRow } from "@breatic/domain";
import { db, decodeActivityCursor, env, NotFoundError, toPage } from "@breatic/core";
import type { ActivityCursor } from "@breatic/core";
import type {
  CreditLotEntity,
  CreditLotLifecycle,
  CreditLedgerView,
  CreditLotView,
  CreditPage,
  ProjectCreditsView,
  StudioCreditsView,
  StudioLedgerView,
  StudioLotView,
} from "@breatic/shared";
import { t, parseCreditDecimal, serializeCreditMicro, type CreditDecimal } from "@breatic/shared";
import { getCreditPageLimits } from "@server/config/limits.js";
import { consumedLast30Days } from "@server/modules/usage/usage.service.js";

/**
 * Decode a cursor, treating anything unusable as "start from the beginning".
 * @param raw - The client's `?cursor`, if any.
 * @returns The decoded cursor, or null to start from the beginning.
 */
export function readCursor(raw: string | undefined): ActivityCursor | null {
  return raw ? decodeActivityCursor(raw) : null;
}

/** What a ledger line's key may be: a charge's reference as the column holds it, or a row's uuid. */
const LEDGER_LINE_KEY = /^[^\0]{1,255}$/;

/**
 * Decode a ledger page's cursor, whose tie-break is a line's key rather than a uuid.
 * @param raw - The client's `?cursor`, if any.
 * @returns The decoded cursor, or null to start from the beginning.
 */
function readLedgerCursor(raw: string | undefined): ActivityCursor | null {
  return raw ? decodeActivityCursor(raw, LEDGER_LINE_KEY) : null;
}

/**
 * Clamp a client's `?limit` to the configured bounds.
 * @param raw - The raw query value, if any.
 * @returns A page size within bounds.
 */
export function pageSize(raw: string | undefined): number {
  const bounds = getCreditPageLimits();
  const asked = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(asked) || asked <= 0) return bounds.default;
  return Math.min(asked, bounds.max);
}

/**
 * Normalize a stored decimal string without narrowing it.
 * @param value - A `numeric(20, 6)` value as Postgres returned it.
 * @returns The same exact canonical decimal.
 */
export function toDecimal(value: string): CreditDecimal {
  return serializeCreditMicro(parseCreditDecimal(value));
}

/**
 * Map a lot to its display shape.
 * @param lot - The stored lot.
 * @param details - The immutable source receipt details, when applicable.
 * @returns The view.
 */
function toLotView(lot: CreditLotEntity & LotContext, details: creditSourceRepo.CreditReceiptDetails = {}): CreditLotView {
  return {
    id: lot.id,
    sourceKind: lot.sourceKind,
    ...details,
    purchasedCredits: toDecimal(lot.purchasedCredits),
    remainingCredits: toDecimal(lot.remainingCredits),
    designatedStudioId: lot.designatedStudioId,
    designatedStudioName: lot.designatedStudioName,
    paidCents: lot.paidCents,
    currency: lot.currency,
    lifecycle: lot.lifecycle,
    refundAttempts: lot.refundAttempts,
    designated: lot.designated,
    everSpent: lot.everSpent,
    everRestored: lot.everRestored,
    createdAt: lot.createdAt.toISOString(),
  };
}

/**
 * Map a lot to its display shape on a studio's page.
 * @param lot - The stored lot, with the buyer's name and picture joined in.
 * @param details - The recorded funding provenance.
 * @returns The view model.
 */
function toStudioLotView(lot: creditLotRepo.StudioLot, details: creditSourceRepo.CreditReceiptDetails = {}): StudioLotView {
  return {
    id: lot.id,
    sourceKind: lot.sourceKind,
    ...details,
    purchasedCredits: toDecimal(lot.purchasedCredits),
    remainingCredits: toDecimal(lot.remainingCredits),
    createdAt: lot.createdAt.toISOString(),
    buyerName: lot.buyerName,
    buyerAvatarUrl: lot.buyerAvatarUrl,
  };
}

/**
 * Map a ledger row to its display shape.
 * @param row - One generation's grouped row.
 * @returns The view.
 */
function toLedgerView(row: PayerLedgerRow): CreditLedgerView {
  return {
    id: row.id,
    kind: row.kind,
    actorUserId: row.actorUserId,
    actorName: row.actorName,
    studioId: row.studioId,
    studioName: row.studioName,
    projectId: row.projectId,
    projectName: row.projectName,
    model: row.model,
    modelName: modelDisplayName(row.model),
    provider: row.provider,
    amount: toDecimal(row.amount),
    createdAt: row.createdAt.toISOString(),
  };
}


/**
 * What this account holds and where it went.
 * @param userId - The signed-in account.
 * @returns The overview.
 */
export async function getOverview(
  userId: string,
): Promise<Awaited<ReturnType<typeof creditLotService.getOverview>>> {
  return creditLotService.getOverview(userId);
}

/**
 * Read one account-owned lot through the same projection as its lot list.
 * @param userId - The holder whose ownership narrows the query.
 * @param lotId - The just-designated lot.
 * @returns Its complete exact-decimal view.
 * @throws {NotFoundError} When the lot is no longer available to the holder.
 * @throws {Error} When its receipt or database reading fails.
 */
export async function getLot(userId: string, lotId: string): Promise<CreditLotView> {
  const [lot] = await creditLotRepo.listLotsByUser(userId, 1, null, undefined, lotId);
  if (!lot) throw new NotFoundError(t("server.error.not_found"));
  const details = await creditSourceRepo.readReceiptDetails([lot]);
  return toLotView(lot, details.get(lot.sourceId));
}

/**
 * This account's credit lots, newest first.
 * @param userId - The signed-in account.
 * @param rawLimit - The client's `?limit`, if any.
 * @param rawCursor - The client's `?cursor`, if any.
 * @param lifecycle - Narrow to one state; omit for every lot.
 * @returns One page of credit lots.
 */
export async function listLots(
  userId: string,
  rawLimit?: string,
  rawCursor?: string,
  lifecycle?: CreditLotLifecycle,
): Promise<CreditPage<CreditLotView>> {
  const size = pageSize(rawLimit);
  const cursor = readCursor(rawCursor);
  const rows = await creditLotRepo.listLotsByUser(userId, size + 1, cursor, lifecycle);
  const details = await creditSourceRepo.readReceiptDetails(rows);
  return toPage(rows, size, (row) => toLotView(row, details.get(row.sourceId)), (row) => ({
    cursorAt: row.cursorAt,
    id: row.id,
  }));
}

/**
 * This account's ledger, newest first, always taken by payer.
 * @param userId - The signed-in account, whose money this is.
 * @param rawLimit - The client's `?limit`, if any.
 * @param rawCursor - The client's `?cursor`, if any.
 * @param studioId - Narrow to one studio, if asked for.
 * @returns One page of ledger rows.
 */
export async function listLedger(
  userId: string,
  rawLimit?: string,
  rawCursor?: string,
  studioId?: string,
): Promise<CreditPage<CreditLedgerView>> {
  const size = pageSize(rawLimit);
  const cursor = readLedgerCursor(rawCursor);
  const rows = await creditLotRepo.listLedgerByPayer(
    userId,
    size + 1,
    cursor,
    studioId,
  );
  return toPage(rows, size, toLedgerView, (row) => ({
    cursorAt: row.cursorAt,
    id: row.id,
  }));
}

/**
 * What the studio owning a project has, for the project's top bar.
 *
 * The same figures the studio's credits page shows: spendable is below zero
 * when the studio owes, and available is what the next run is admitted
 * against once running work's holds are counted (inner#1611). Reached by
 * project id because that is what the page holds.
 * @param projectId - The project being viewed.
 * @returns The studio's spendable, held and available credits.
 * @throws {NotFoundError} When the project has no live studio.
 */
export async function getProjectCredits(projectId: string): Promise<ProjectCreditsView> {
  const studioId = await assetService.resolveOwnerStudioId(projectId);
  return creditHoldService.getCreditPosition(studioId);
}

/** A row whose key is a task's id. */
const TASK_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Cut one page of a studio's ledger. A mini-tool's run is written with a
 * generation's text, so which tasks were a tool's is read beside the rows.
 * @param rows - One row more than the page holds, when there is more.
 * @param size - The page size.
 * @returns The page.
 */
async function toStudioLedgerPage(rows: creditLotRepo.StudioLedgerRow[], size: number): Promise<CreditPage<StudioLedgerView>> {
  const toolTypes = await taskRepo.listMiniToolTaskTypes(rows.map((row) => row.id).filter((id) => TASK_ID.test(id)));
  return toPage(rows, size, (row) => toStudioLedgerView(row, toolTypes.get(row.id)), (row) => ({ cursorAt: row.cursorAt, id: row.id }));
}

/**
 * Map one grouped ledger line to its display shape.
 * @param row - The grouped row.
 * @param miniToolTaskType - The type of its task, when that was a mini-tool's.
 * @returns The view model.
 */
function toStudioLedgerView(
  row: creditLotRepo.StudioLedgerRow,
  miniToolTaskType: string | undefined,
): StudioLedgerView {
  return {
    id: row.id,
    kind: row.kind,
    actorUserId: row.actorUserId,
    actorName: row.actorName,
    actorAvatarUrl: row.actorAvatarUrl,
    activity: activityOf(row.description, miniToolTaskType),
    projectId: row.projectId,
    projectName: row.projectName,
    model: row.model,
    modelName: modelDisplayName(row.model),
    provider: row.provider,
    charged: toDecimal(row.charged),
    consumed: toDecimal(row.consumed),
    owed: toDecimal(row.owed),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * One page of a studio's ledger, for its admin.
 * @param studioId - The studio being viewed.
 * @param rawLimit - The client's `?limit`, if any.
 * @param rawCursor - The client's `?cursor`, if any; one that decodes to nothing reads the first page.
 * @param filter - Only one project's lines, one person's, or both.
 * @returns The page.
 */
export async function getStudioLedger(
  studioId: string,
  rawLimit?: string,
  rawCursor?: string,
  filter: creditLotRepo.StudioLedgerFilter = {},
): Promise<CreditPage<StudioLedgerView>> {
  const size = pageSize(rawLimit);
  return toStudioLedgerPage(await creditLotRepo.listLedgerByStudio(studioId, size + 1, readLedgerCursor(rawCursor), { filter }), size);
}

/**
 * One studio's credits, as its admin sees them.
 *
 * The pool is the studio's and so is the ledger: the admin manages this
 * studio's money, and taking the ledger by payer would hide what everyone
 * else's top-ups paid for. The person on each line is whoever ran the
 * generation.
 *
 * The tab opens with figures that state they add up, so the first page
 * takes them from one snapshot. A continuation asks for ledger lines and
 * nothing else, and reads only those: the rest is on the client's screen
 * already, and part of it is the studio's whole list of lots, which
 * has no limit and grows with every lot the studio is given.
 *
 * Which page it is comes off the decoded cursor, the same value the ledger
 * read below uses. Asking whether the client sent a string instead splits the
 * request in half on the one input where the two disagree: a cursor that
 * arrives but decodes to nothing would take the ledger to its first page
 * while this half treated the request as a continuation and omitted the
 * fields the tab opens with.
 * @param studioId - The studio being viewed.
 * @param rawLimit - The client's `?limit`, if any.
 * @param rawCursor - The client's `?cursor`, if any.
 * @param timeZone - The user's zone, which decides the last 30 days.
 * @returns The studio's credit view.
 */
export async function getStudioCredits(
  studioId: string,
  rawLimit?: string,
  rawCursor?: string,
  timeZone?: string,
): Promise<StudioCreditsView> {
  const size = pageSize(rawLimit);

  if (readLedgerCursor(rawCursor)) return { ledger: await getStudioLedger(studioId, rawLimit, rawCursor) };

  // One after the other: inside this transaction the balance's own is a savepoint on the same connection.
  const { snapshot, consumed } = await db.transaction(async () => ({
    snapshot: await creditLotService.readStudioCredits(studioId, size + 1),
    consumed: await consumedLast30Days(studioId, timeZone),
  }), { isolationLevel: "repeatable read" });
  const details = await creditSourceRepo.readReceiptDetails(snapshot.lots);
  return {
    charging: env.CHARGING_ENABLED,
    consumedLast30Days: consumed,
    spendable: snapshot.spendable,
    debt: snapshot.debt,
    held: snapshot.held,
    available: snapshot.available,
    lots: snapshot.lots.map(lot => toStudioLotView(lot, details.get(lot.sourceId))),
    ledger: await toStudioLedgerPage(snapshot.ledger, size),
  };
}
