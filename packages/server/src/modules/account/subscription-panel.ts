// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the membership panel is told about an account's subscription
 * (task #106 §11, #307).
 *
 * Read from our own rows only. The billing service delivers every change
 * Stripe reports as subscription facts; the rows those deliveries write are
 * what this answers from. A row still marked live but past its deadline
 * reads as ended here exactly as it does for the ceilings, so the panel's
 * subscription lines and its tier never disagree.
 */

import {
  db,
  getPrepaidExpiryReminderDays,
  listSubscriptions,
  subscriptionClock,
  subscriptionSituation,
  type StoredSubscription,
} from "@breatic/core";
import type { SubscriptionSummary } from "@breatic/shared";

/**
 * The subscription as our rows hold it. The unpaid-invoice link is the billing
 * service's to quote (`membership.service.ts`), so it is not read here.
 */
export type StoredSubscriptionSummary = Omit<SubscriptionSummary, "payableInvoiceUrl">;

/**
 * What an account with no live subscription is told.
 *
 * Not null. Null belongs to one meaning only — "this deployment sells no
 * subscriptions" — and the panel answers it by hiding every control. An
 * account that has never bought one, or whose subscription ended, is in the
 * state the offers exist for and must still see them.
 */
const EMPTY_SUMMARY: StoredSubscriptionSummary = {
  state: "none",
  tier: "base",
  // No subscription, so no period: `base` is what an account falls back to
  // rather than something anybody is billed for.
  period: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
};

/**
 * Reads what the panel shows about an account's subscription.
 *
 * Whether this deployment sells subscriptions at all is not asked here: the
 * caller assembling the panel answers that, because it also decides whether to
 * quote prices. This function always describes a subscription — "this account
 * has none" is a subscription state, not silence.
 * @param userId - The account.
 * @returns What its subscription is doing.
 * @throws {Error} if the database fails.
 */
export async function readStoredSubscriptionSummary(
  userId: string,
): Promise<StoredSubscriptionSummary> {
  const { situation, record, lapsed } = subscriptionSituation(
    await listSubscriptions(db, userId),
    subscriptionClock(),
  );
  if (!record) {
    // A prepaid term that ran out stays on its row unchanged (inner#2158
    // §14.3), so the panel can still say which tier ended and when, while
    // the state says there is nothing held.
    const ended = lapsed.find((row) => row.planKind === "prepaid");
    return ended === undefined ? EMPTY_SUMMARY : { ...summaryOf(ended), state: "none" };
  }
  return { ...summaryOf(record), state: situation };
}

/**
 * One stored row as the panel describes it, less its situation.
 * @param record - The row.
 * @returns Its tier, period, end, how it is paid for and, for a prepaid term,
 *   the reminder window.
 */
function summaryOf(record: StoredSubscription): Omit<StoredSubscriptionSummary, "state"> {
  return {
    tier: record.tier,
    period: record.period,
    currentPeriodEnd: record.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: record.cancelAtPeriodEnd,
    planKind: record.planKind,
    ...(record.planKind === "prepaid" ? { expiryReminderDays: getPrepaidExpiryReminderDays() } : {}),
  };
}
