// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A plan's ceiling that has been reached, told as fields the page builds its prompt from (inner#1040). A refused
 * write carries them beside its message; `GET /tier-limits` answers them before the write is made.
 */

import { z } from "zod";

/** `error.reason` of a write refused because a plan's ceiling is reached. */
export const TIER_LIMIT_REASON = "tier_limit_reached";

/** The five ceilings a user meets at an entry: what they were about to add. */
export const TIER_LIMITS = ["team_studios", "projects", "studio_members", "project_members", "storage"] as const;

/** What the person acting can do about it: upgrade, ask the studio's admin, contact us, or nothing. */
export const TIER_LIMIT_REMEDIES = ["upgrade", "ask_admin", "contact", "none"] as const;

/** One reached ceiling. */
export const tierLimitReachedSchema = z.object({
  limit: z.enum(TIER_LIMITS),
  /** The ceiling (bytes for storage); null for a storage total the person acting does not pay for. */
  max: z.number().nullable(),
  remedy: z.enum(TIER_LIMIT_REMEDIES),
});

/** Which ceiling. */
export type TierLimit = (typeof TIER_LIMITS)[number];
/** What the person acting can do about it. */
export type TierLimitRemedy = (typeof TIER_LIMIT_REMEDIES)[number];
/** One reached ceiling. */
export type TierLimitReached = z.infer<typeof tierLimitReachedSchema>;

/** What `GET /tier-limits` answers: every reached ceiling asked about, a project ceiling naming its studio. */
export interface TierLimitsAnswer {
  full: Array<TierLimitReached & { studioId?: string }>;
}
