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

const creditUsageSchema = z.object({ consumed: nonnegativeCreditDecimalSchema, bars: z.array(usageBarSchema) });

/** `GET /studio/:slug/usage`. A null limit is an account without one. */
export const studioUsageViewSchema = z.object({
  storage: z.object({ studioBytes: bytes, accountBytes: bytes, limitBytes: bytes.nullable() }),
  credits: creditUsageSchema,
  projects: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string(), archived: z.boolean(), storageBytes: bytes, consumed: nonnegativeCreditDecimalSchema })),
  /** What belongs to no Project: a Studio's picture, a run started outside one. */
  unassigned: z.object({ storageBytes: bytes, consumed: nonnegativeCreditDecimalSchema }),
  members: z.array(usageMemberSchema),
});

/** `GET /projects/:id/usage`. */
export const projectUsageViewSchema = z.object({ storageBytes: bytes, credits: creditUsageSchema, members: z.array(usageMemberSchema) });

/** `GET /studio/:slug/credits/filters`: who and what the ledger can be narrowed to. */
export const ledgerFiltersViewSchema = z.object({
  projects: z.array(z.object({ id: z.string(), name: z.string(), archived: z.boolean() })),
  members: z.array(usageMemberSchema.omit({ consumed: true }).extend({ userId: z.string() })),
});

/** One bar of the chart. */
export type UsageBar = z.infer<typeof usageBarSchema>;
/** One person's consumption. */
export type UsageMember = z.infer<typeof usageMemberSchema>;
/** A Studio's usage. */
export type StudioUsageView = z.infer<typeof studioUsageViewSchema>;
/** A Project's usage. */
export type ProjectUsageView = z.infer<typeof projectUsageViewSchema>;
/** What a Studio's ledger can be narrowed to. */
export type LedgerFiltersView = z.infer<typeof ledgerFiltersViewSchema>;
