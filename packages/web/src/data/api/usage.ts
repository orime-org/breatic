// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { CREDIT_AMOUNT_FORMAT, projectCreditUsageViewSchema, projectStorageViewSchema, studioCreditUsageViewSchema, studioStorageViewSchema } from '@breatic/shared';

import type { ProjectCreditUsageView, ProjectStorageView, StudioCreditUsageView, StudioStorageView, UsageRange } from '@breatic/shared';

import { apiGet } from '@web/data/api/request';

/** What the Usage tab's answers are cached under; the storage limit among them follows the admin's plan. */
export const STUDIO_USAGE_QUERY_ROOT = ['studio-usage'] as const;

/**
 * Read what a studio stores, per Project.
 * @param slug - The studio.
 * @returns Its storage, as of now.
 */
export async function fetchStudioStorage(slug: string): Promise<StudioStorageView> {
  return studioStorageViewSchema.parse(await apiGet<unknown>(`/studio/${encodeURIComponent(slug)}/usage/storage`));
}

/**
 * Read what a studio consumed, per Project and per person.
 * @param slug - The studio.
 * @param range - The days it is counted over, in this browser's zone.
 * @returns Its consumption.
 */
export async function fetchStudioCreditUsage(slug: string, range: UsageRange): Promise<StudioCreditUsageView> {
  return studioCreditUsageViewSchema.parse(await apiGet<unknown>(`/studio/${encodeURIComponent(slug)}/usage/credits`, {
    params: { amountFormat: CREDIT_AMOUNT_FORMAT, range, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }));
}

/**
 * Read what a Project stores.
 * @param projectId - The Project.
 * @returns Its storage, as of now.
 */
export async function fetchProjectStorage(projectId: string): Promise<ProjectStorageView> {
  return projectStorageViewSchema.parse(await apiGet<unknown>(`/projects/${encodeURIComponent(projectId)}/usage/storage`));
}

/**
 * Read what a Project consumed, per person.
 * @param projectId - The Project.
 * @param range - The days it is counted over, in this browser's zone.
 * @returns Its consumption.
 */
export async function fetchProjectCreditUsage(projectId: string, range: UsageRange): Promise<ProjectCreditUsageView> {
  return projectCreditUsageViewSchema.parse(await apiGet<unknown>(`/projects/${encodeURIComponent(projectId)}/usage/credits`, {
    params: { amountFormat: CREDIT_AMOUNT_FORMAT, range, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }));
}
