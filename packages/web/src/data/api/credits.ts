// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { CREDIT_AMOUNT_FORMAT, creditLotViewSchema, creditOverviewSchema, creditLotPageSchema, creditLedgerPageSchema, ledgerFiltersViewSchema, projectCreditsViewSchema, studioCreditsViewSchema, studioLedgerPageSchema } from '@breatic/shared';

import type {
  CreditLedgerView,
  CreditLotView,
  CreditOverview,
  CreditPage,
  LedgerFiltersView,
  ProjectCreditsView,
  StudioCreditsView,
  StudioLedgerView,
} from '@breatic/shared';

import { apiGet, apiPatch, apiPost } from '@web/data/api/request';

/**
 * Read what this account holds and where it went.
 * @returns The totals, plus a line per studio it has money in or spent in.
 */
export async function fetchCreditOverview(): Promise<CreditOverview> {
  return creditOverviewSchema.parse(await apiGet<unknown>('/credits/overview', { params: { amountFormat: CREDIT_AMOUNT_FORMAT } }));
}

/**
 * Read this account's purchases, newest first.
 * @param options - Which purchases, and where to resume.
 * @param options.lifecycle - Narrow to one state; omit for every purchase.
 * @param options.cursor - The previous page's `nextCursor`.
 * @returns One page of purchases.
 */
export async function fetchCreditLots(options?: {
  lifecycle?: string;
  cursor?: string;
}): Promise<CreditPage<CreditLotView>> {
  const params: Record<string, string> = { amountFormat: CREDIT_AMOUNT_FORMAT };
  if (options?.lifecycle !== undefined) params['lifecycle'] = options.lifecycle;
  if (options?.cursor !== undefined) params['cursor'] = options.cursor;
  return creditLotPageSchema.parse(await apiGet<unknown>('/credits/lots', {
    params,
  }));
}

/**
 * Read this account's spending, one line per generation, newest first.
 * @param options - Which spending, and where to resume.
 * @param options.studioId - Narrow to one studio; omit for all of them.
 * @param options.cursor - The previous page's `nextCursor`.
 * @returns One page of the ledger.
 */
export async function fetchCreditLedger(options?: {
  studioId?: string;
  cursor?: string;
}): Promise<CreditPage<CreditLedgerView>> {
  const params: Record<string, string> = { amountFormat: CREDIT_AMOUNT_FORMAT };
  if (options?.studioId !== undefined) params['studioId'] = options.studioId;
  if (options?.cursor !== undefined) params['cursor'] = options.cursor;
  return creditLedgerPageSchema.parse(await apiGet<unknown>('/credits/ledger', {
    params,
  }));
}

/**
 * Point a purchase at a studio, or at none.
 *
 * `null` is an instruction rather than an omission — it takes the purchase
 * back from whichever studio held it, which is how credits are moved.
 *
 * Nothing is read from the reply. Pointing a purchase changes what several of
 * these reads answer, so the caller refetches them; the one lot the reply
 * carries would be a second, narrower answer to a question already asked.
 * @param lotId - The purchase being pointed.
 * @param studioId - The studio to point it at, or null to take it back.
 */
export async function designateCreditLot(
  lotId: string,
  studioId: string | null,
): Promise<void> {
  creditLotViewSchema.parse(await apiPatch<unknown>(
    `/credits/lots/${encodeURIComponent(lotId)}/designation`,
    { studioId },
  ));
}

/**
 * Read what the studio owning a project has.
 *
 * Its own request, separate from the project's detail: this figure moves with
 * every generation while the project's name and role do not.
 * @param projectId - The project being viewed.
 * @returns What its studio has, holds and has left.
 */
export async function fetchProjectCredits(projectId: string): Promise<ProjectCreditsView> {
  return projectCreditsViewSchema.parse(await apiGet<unknown>(`/projects/${encodeURIComponent(projectId)}/credits`, { params: { amountFormat: CREDIT_AMOUNT_FORMAT } }));
}

/** Which lines of a studio's ledger to read, and where to resume. */
export interface StudioLedgerQuery {
  /** The previous page's `nextCursor`. */
  cursor?: string | undefined;
  /** Narrow to one Project; omit for all of them. */
  projectId?: string | undefined;
  /** Narrow to one person; omit for everyone. */
  actorId?: string | undefined;
}

/**
 * Read one studio's balance and packs.
 * @param slug - The studio being viewed.
 * @returns The studio's credits.
 */
export async function fetchStudioCredits(slug: string): Promise<StudioCreditsView> {
  return studioCreditsViewSchema.parse(await apiGet<unknown>(`/studio/${encodeURIComponent(slug)}/credits`, {
    params: { amountFormat: CREDIT_AMOUNT_FORMAT, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }));
}

/**
 * Read one page of a studio's ledger.
 * @param slug - The studio being viewed.
 * @param query - Which lines of it.
 * @param query.cursor - The previous page's `nextCursor`.
 * @param query.projectId - The one Project to list.
 * @param query.actorId - The one person to list.
 * @returns The page.
 */
export async function fetchStudioLedger(slug: string, { cursor, projectId, actorId }: StudioLedgerQuery = {}): Promise<CreditPage<StudioLedgerView>> {
  return studioLedgerPageSchema.parse(await apiGet<unknown>(`/studio/${encodeURIComponent(slug)}/credits/ledger`, {
    params: {
      amountFormat: CREDIT_AMOUNT_FORMAT,
      ...(cursor === undefined ? {} : { cursor }),
      ...(projectId === undefined ? {} : { project_id: projectId }),
      ...(actorId === undefined ? {} : { actor_id: actorId }),
    },
  }));
}

/**
 * Read what a studio's ledger can be narrowed to.
 * @param slug - The studio being viewed.
 * @returns Its Projects, archived ones included, and everyone who used credits in it.
 */
export async function fetchLedgerFilters(slug: string): Promise<LedgerFiltersView> {
  return ledgerFiltersViewSchema.parse(await apiGet<unknown>(`/studio/${encodeURIComponent(slug)}/credits/filters`));
}

/**
 * Ask for a refund on one purchase.
 *
 * Nothing is read from the reply. The ask changes what several of these reads
 * answer, so the caller refetches them; the one lot the reply carries would be
 * a second, narrower answer to a question already asked.
 * @param lotId - The purchase to ask about.
 */
export async function requestCreditLotRefund(lotId: string): Promise<void> {
  await apiPost<unknown>(`/credits/lots/${encodeURIComponent(lotId)}/refund`);
}
