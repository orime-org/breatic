// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Settle ordinary subscription tiers through one shared path.
 *
 * Every subscription fact the billing service delivers reaches it through
 * applySubscriptionWrite. A membership reading first
 * protects active or unresolved enterprise membership and self-hosted origins.
 * An actual pro/team-to-base change writes its factual bell in the transaction;
 * its email is sent after commit. Enterprise-to-base expiry does not produce
 * that ordinary subscription notice.
 */

import { changeMembershipTier, getMembershipReadingForUser, getSubscriptionSettlementNotice } from "@breatic/core";
import type { DbTx, MembershipRenewalNotice, TierChangeReason } from "@breatic/core";
import { daysLeftUntil, SUBSCRIBABLE_MEMBERSHIP_TIERS } from "@breatic/shared";
import type { MembershipTier, MembershipSubscriptionSettledNotice } from "@breatic/shared";
import * as notificationService from "@server/modules/notification/notification.service.js";
import * as userRepo from "@server/modules/auth/user.repo.js";
import { buildMembershipEndedMail, buildMembershipRenewingMail, buildSubscriptionSettledMail } from "@server/utils/notification-mail.js";
import { sendBestEffortMail } from "@server/utils/send-best-effort-mail.js";

/** The raw ordinary tiers included in the existing settlement notice gate. */
const PAID_TIERS: ReadonlySet<string> = new Set<string>(SUBSCRIBABLE_MEMBERSHIP_TIERS);

/**
 * Narrow the existing ordinary-tier gate without interpreting its payment history.
 * @param tier - The raw tier before settlement.
 * @returns Whether it belongs to the original ordinary notice gate.
 */
function isOrdinaryPaidTier(tier: MembershipTier): tier is "pro" | "team" {
  return PAID_TIERS.has(tier);
}

/** What one settling of the tier did. */
export interface SettleTierResult {
  /** Whether the stored tier actually moved. */
  readonly changed: boolean;
  /** The tier the account was on before. */
  readonly fromTier: MembershipTier;
  /**
   * The previous raw ordinary tier, retained for the commerce response contract.
   *
   * Non-null exactly when an email is owed. It is deliberately not sent from
   * here: this runs inside the caller's transaction, and a message about
   * something that then rolls back is worse than a late one. The caller sends
   * the factual {@link notice} with {@link sendSubscriptionSettledMail} after committing.
   */
  readonly endedFrom: MembershipTier | null;
  /** The immutable event consumed after commit, independent of later entitlement changes. */
  readonly notice: MembershipSubscriptionSettledNotice | null;
}

/**
 * Move an account's raw subscription tier and record its factual notice.
 *
 * The bell is written inside the caller's transaction on purpose: it is the
 * always-delivered channel, so if the tier change is abandoned the notice about
 * it has to be abandoned too.
 * The ledger reason is worked out here. It follows entirely from where the
 * tier lands, so a caller supplying it would be a second copy of one rule.
 * @param input - Who, where to, and the transaction to do it in.
 * @param input.userId - The account whose tier is settling.
 * @param input.toTier - The tier it should be on now.
 * @param input.referenceId - What identified the trigger upstream.
 * @param input.tx - The enclosing transaction, when there is one.
 * @returns What moved, and whether an email is owed.
 * @throws {Error} if the account is gone or its stored tier is unreadable.
 */
export async function settleTier(input: {
  userId: string;
  toTier: MembershipTier;
  referenceId?: string;
  tx?: DbTx;
}): Promise<SettleTierResult> {
  const reading = await getMembershipReadingForUser(input.userId, input.tx);
  if (reading.settlementProtected) {
    return { changed: false, fromTier: reading.storedTier, endedFrom: null, notice: null };
  }

  const reason: TierChangeReason =
    input.toTier === "base" ? "subscription_ended" : "subscription_activated";

  const { changed, fromTier } = await changeMembershipTier(
    input.userId,
    input.toTier,
    reason,
    input.referenceId,
    input.tx,
  );

  const ended = changed && input.toTier === "base" && isOrdinaryPaidTier(fromTier);
  let notice: MembershipSubscriptionSettledNotice | null = null;
  if (ended) {
    notice = await getSubscriptionSettlementNotice(input.userId, fromTier, input.tx);
    await notificationService.createMembershipSubscriptionSettled({
      userId: input.userId,
      payload: notice,
      tx: input.tx,
    });
  }

  return { changed, fromTier, endedFrom: ended ? fromTier : null, notice };
}

/**
 * Send the already committed factual event in the recipient's current language.
 * @param userId - The account receiving the notice.
 * @param notice - The exact event stored in the transaction's bell row.
 * @returns Once the existing best-effort mail path has been attempted.
 */
export async function sendSubscriptionSettledMail(userId: string, notice: MembershipSubscriptionSettledNotice): Promise<void> {
  await sendBestEffortMail(async () => {
    const user = await userRepo.getUserById(userId);
    if (!user) return null;
    return buildSubscriptionSettledMail({ locale: user.locale, recipientEmail: user.email, notice });
  }, { userId, subject: "subscription_settled" });
}

/**
 * Sends the email before an automatic membership charge (inner#1111), after
 * the bell saying the same has committed.
 * @param userId - The account that is charged.
 * @param notice - The coming charge.
 */
export async function sendMembershipRenewingMail(userId: string, notice: MembershipRenewalNotice): Promise<void> {
  await sendBestEffortMail(async () => {
    const user = await userRepo.getUserById(userId);
    if (!user) return null;
    return buildMembershipRenewingMail({ locale: user.locale, recipientEmail: user.email, ...notice, daysLeft: daysLeftUntil(notice.chargeAt, new Date()) });
  }, { userId, subject: "membership_renewing" });
}

/**
 * Sends the membership-ended email, after the tier change has committed.
 *
 * Best-effort by design and by contract: the bell written inside the
 * transaction is the delivery guarantee, and `EMAIL_BACKEND` defaults to
 * `disabled`. A failure here is logged and goes no further — the delivery
 * must still answer 200, or the billing service resends facts already
 * applied.
 *
 * Separate from {@link settleTier} because it must not run inside the caller's
 * transaction: an email about a change that then rolls back cannot be recalled.
 * @param userId - The account whose membership ended.
 * @param fromTier - The tier that ended.
 */
export async function sendMembershipEndedMail(
  userId: string,
  fromTier: MembershipTier,
): Promise<void> {
  await sendBestEffortMail(
    async () => {
      const user = await userRepo.getUserById(userId);
      if (!user) return null;
      return buildMembershipEndedMail({
        locale: user.locale,
        recipientEmail: user.email,
        tier: fromTier,
      });
    },
    { userId, subject: "membership_ended" },
  );
}
