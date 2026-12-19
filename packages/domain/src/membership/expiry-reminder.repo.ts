// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `membership_expiry_reminders` table's one home (inner#2158 §13), and the read that finds the prepaid terms a
 * reminder round is for. The table holds one row per `(user_id, period_end)` already reminded; the insert is the
 * claim, so whichever round's insert lands is the one that writes the bell and sends the mail.
 */

import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { db, membershipExpiryReminders, subscriptions, users, type DbTx } from "@breatic/core";
import type { MembershipTier } from "@breatic/shared";

/** One prepaid term inside the reminder window, with where to tell its user. */
export interface ExpiringTerm {
  /** The account holding it. */
  readonly userId: string;
  /** The tier it is for. */
  readonly tier: MembershipTier;
  /** When it ends. */
  readonly periodEnd: Date;
  /** The account's address. */
  readonly email: string;
  /** The account's language. */
  readonly locale: string;
}

/**
 * Every live prepaid term of a live account ending in `(after, until]`.
 * @param after - The open lower end.
 * @param until - The closed upper end.
 * @returns The terms, with each account's address and language.
 */
export async function listExpiringPrepaidTerms(after: Date, until: Date): Promise<ExpiringTerm[]> {
  const rows = await db
    .select({
      userId: subscriptions.userId,
      tier: subscriptions.tier,
      periodEnd: subscriptions.currentPeriodEnd,
      email: users.email,
      locale: users.locale,
    })
    .from(subscriptions)
    .innerJoin(users, eq(users.id, subscriptions.userId))
    .where(
      and(
        eq(subscriptions.planKind, "prepaid"),
        eq(subscriptions.status, "active"),
        isNull(subscriptions.deletedAt),
        isNull(users.deletedAt),
        gt(subscriptions.currentPeriodEnd, after),
        lte(subscriptions.currentPeriodEnd, until),
      ),
    );
  // The window's bounds are not null, so neither is any end that fell inside it.
  return rows.map((row) => ({ ...row, tier: row.tier as MembershipTier, periodEnd: row.periodEnd! }));
}

/**
 * Claim one end date for reminding.
 * @param input - Whose term and which end.
 * @param input.userId - The account.
 * @param input.periodEnd - The end date being reminded.
 * @param tx - The round's transaction for this term.
 * @returns Whether this claim took; false when the end date was already reminded.
 */
export async function claimReminder(input: { userId: string; periodEnd: Date }, tx: DbTx): Promise<boolean> {
  const rows = await tx
    .insert(membershipExpiryReminders)
    .values({ userId: input.userId, periodEnd: input.periodEnd })
    .onConflictDoNothing({ target: [membershipExpiryReminders.userId, membershipExpiryReminders.periodEnd] })
    .returning({ id: membershipExpiryReminders.id });
  return rows.length > 0;
}
