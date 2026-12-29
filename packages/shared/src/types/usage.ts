// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Studio and a Project used, as the usage views read it (inner#1045).
 * Consumption is positive here, unlike the ledger it is summed from.
 */

import { z } from "zod";
import { nonnegativeCreditDecimalSchema } from "@shared/credit-amount.js";

/** The spans a usage view offers, the first being the one it opens on. */
export const USAGE_RANGES = ["30d", "90d", "all"] as const;

/** One of {@link USAGE_RANGES}. */
export type UsageRange = (typeof USAGE_RANGES)[number];

const bytes = z.number().int().nonnegative();

/** One bar of the chart: the user's own calendar days it covers, both ends included, as `YYYY-MM-DD`. */
export const usageBarSchema = z.object({ start: z.string(), end: z.string(), consumed: nonnegativeCreditDecimalSchema });

/** What one person used; `former` is someone who can no longer spend the Studio's credits. */
export const usageMemberSchema = z.object({
  userId: z.string().nullable(), name: z.string().nullable(), avatarUrl: z.string().nullable(), former: z.boolean(), consumed: nonnegativeCreditDecimalSchema,
});

/** `GET /projects/:id/usage/storage`. */
export const projectStorageViewSchema = z.object({ bytes });

/** `GET /projects/:id/usage/credits`. */
export const projectCreditUsageViewSchema = z.object({ consumed: nonnegativeCreditDecimalSchema, bars: z.array(usageBarSchema), members: z.array(usageMemberSchema) });

/** `GET /studio/:slug/usage/storage`. A null limit is an account without one; a Project that stores nothing is left out. */
export const studioStorageViewSchema = z.object({
  studioBytes: bytes, accountBytes: bytes, limitBytes: bytes.nullable(),
  projects: z.array(z.object({ id: z.string(), bytes })),
  /** What no Project uses, a Studio's picture among it. */
  unassignedBytes: bytes,
});

/** `GET /studio/:slug/usage/credits`: every Project, archived ones and those that used nothing included. */
export const studioCreditUsageViewSchema = projectCreditUsageViewSchema.extend({
  projects: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string(), archived: z.boolean(), consumed: nonnegativeCreditDecimalSchema })),
  /** What was used outside any Project. */
  unassigned: nonnegativeCreditDecimalSchema,
});

/** `GET /studio/:slug/credits/filters`: who and what the ledger can be narrowed to. */
export const ledgerFiltersViewSchema = z.object({
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  members: z.array(z.object({ userId: z.string(), name: z.string().nullable() })),
});

/** One bar of the chart. */
export type UsageBar = z.infer<typeof usageBarSchema>;
/** One person's consumption. */
export type UsageMember = z.infer<typeof usageMemberSchema>;
/** What a Studio stores. */
export type StudioStorageView = z.infer<typeof studioStorageViewSchema>;
/** What a Studio consumed over a range. */
export type StudioCreditUsageView = z.infer<typeof studioCreditUsageViewSchema>;
/** What a Project stores. */
export type ProjectStorageView = z.infer<typeof projectStorageViewSchema>;
/** What a Project consumed over a range. */
export type ProjectCreditUsageView = z.infer<typeof projectCreditUsageViewSchema>;
/** What a Studio's ledger can be narrowed to. */
export type LedgerFiltersView = z.infer<typeof ledgerFiltersViewSchema>;
