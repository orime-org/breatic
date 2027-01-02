// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What every answer worked out from a plan is cached under: the storage limit on the Usage tab, a Project's seats, the
 * studios with no room for a project (inner#1040). A plan change reads the root again, so an answer cached under it can
 * never go on showing the old plan.
 */
export const PLAN_QUERY_ROOT = ['plan'] as const;
