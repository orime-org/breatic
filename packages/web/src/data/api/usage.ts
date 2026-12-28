// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { CREDIT_AMOUNT_FORMAT, projectUsageViewSchema, studioUsageViewSchema } from '@breatic/shared';

import type { ProjectUsageView, StudioUsageView, UsageRange } from '@breatic/shared';

import { apiGet } from '@web/data/api/request';

/**
 * Read what a studio stored and consumed, per Project and per person.
 * @param slug - The studio.
 * @param range - The days its credits are counted over, in this browser's zone.
 * @returns Its usage.
 */
export async function fetchStudioUsage(slug: string, range: UsageRange): Promise<StudioUsageView> {
  return studioUsageViewSchema.parse(await apiGet<unknown>(`/studio/${encodeURIComponent(slug)}/usage`, {
    params: { amountFormat: CREDIT_AMOUNT_FORMAT, range, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }));
}

/**
 * Read what a Project stored and consumed, per person.
 * @param projectId - The Project.
 * @param range - The days its credits are counted over, in this browser's zone.
 * @returns Its usage.
 */
export async function fetchProjectUsage(projectId: string, range: UsageRange): Promise<ProjectUsageView> {
  return projectUsageViewSchema.parse(await apiGet<unknown>(`/projects/${encodeURIComponent(projectId)}/usage`, {
    params: { amountFormat: CREDIT_AMOUNT_FORMAT, range, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }));
}
