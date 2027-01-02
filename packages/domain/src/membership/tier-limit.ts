// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the person who met a plan's ceiling can do about it (inner#1040). */

import { env } from "@breatic/core";
import type { TierLimitRemedy } from "@breatic/shared";

/** The account whose plan sets the ceiling. */
export interface TierPayer {
  /** The studio's current admin, or the account itself for its own ceiling. */
  adminUserId: string;
  /** Whether its tier in force is an enterprise agreement, whose numbers are negotiated. */
  enterprise: boolean;
}

/**
 * What the person acting can do about a reached ceiling.
 * @param payer - The account whose plan sets it.
 * @param userId - Who is acting.
 * @returns Nothing where no memberships are sold; otherwise ask the admin, contact us, or upgrade.
 */
export function tierLimitRemedy(payer: TierPayer, userId: string): TierLimitRemedy {
  if (!env.SELLING) return "none";
  if (payer.adminUserId !== userId) return "ask_admin";
  return payer.enterprise ? "contact" : "upgrade";
}
