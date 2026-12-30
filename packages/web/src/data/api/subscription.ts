// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The membership subscription endpoints (task #106).
 *
 * The front end does not choose between a checkout and a change by
 * itself: starting a subscription and changing an existing one are different
 * endpoints because they are different operations at Stripe, and which one
 * applies follows from the subscription state the panel was given.
 */

import { apiPost, runOnceRequest } from '@web/data/api/request';
import type { AccountMembership, MembershipOffer, SubscriptionQuote } from '@breatic/shared';

/** The membership panel's answer to a returned checkout. */
export type ConfirmedMembership = AccountMembership & {
  conversion?: { transactionId: string; amountCents: number; currency: string } | null;
  /** Present when a prepaid order could not be fulfilled and its payment was sent back (inner#2158). */
  outcome?: 'reversed';
};

/** Where Stripe's hosted checkout page is. */
export interface CheckoutStart {
  /** The page to send the browser to. */
  url: string;
}

/** What changing plans did. */
export interface PlanChange {
  /** Whether the new tier is in force, or waiting on an invoice. */
  status: 'applied' | 'pendingPayment';
  /** Where to pay the difference, when it was not charged. */
  payableInvoiceUrl: string | null;
}

/**
 * What a membership purchase was confirmed with (inner#1058), in the request's
 * own field names: that the buyer ticked every consent and, for one that
 * renews by itself, the quote it was confirmed on and the amount a plan change
 * showed as due.
 */
export interface PurchaseConfirmation {
  /** That every consent was ticked. */
  readonly consented: true;
  /** When the quote was made, epoch seconds, as it said. */
  readonly quoted_at?: number;
  /** The amount due today the quote showed for a plan change. */
  readonly due_cents?: number;
}

/**
 * Asks what an auto-renewing membership costs, for it to be confirmed on.
 * @param offer - The tier and the billing period being considered.
 * @returns The billing service's quote.
 */
export async function quoteSubscription(offer: MembershipOffer): Promise<SubscriptionQuote> {
  return apiPost<SubscriptionQuote>('/account/subscription/quote', {
    tier: offer.tier,
    period: offer.period,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
}

/**
 * Starts paying for a membership, for an account that holds none.
 * @param offer - The tier and the billing period being bought.
 * @param returnUrl - Where Stripe sends the browser back to, paid or not.
 * @param key - The press's `Idempotency-Key`; a re-send with it opens no second checkout.
 * @param confirmation - What the buyer confirmed.
 * @returns Stripe's hosted checkout page.
 */
export async function startSubscriptionCheckout(
  offer: MembershipOffer,
  returnUrl: string,
  key: string,
  confirmation: PurchaseConfirmation,
): Promise<CheckoutStart> {
  return apiPost<CheckoutStart>(
    '/account/subscription/checkout',
    {
      tier: offer.tier,
      period: offer.period,
      return_url: returnUrl,
      ...confirmation,
      // Read where the credit pack's checkout reads it: the billing service
      // writes the times of this order's mails in it (inner#2158).
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    runOnceRequest(key),
  );
}

/**
 * Moves an existing membership to another offer.
 * @param offer - The tier and the billing period to move to.
 * @param key - The press's `Idempotency-Key`; a re-send with it moves nothing twice.
 * @param confirmation - What the buyer confirmed.
 * @param returnUrl - Where a prepaid upgrade's cashier page sends the browser
 *   back to (inner#2158); absent for an auto-renewing subscription.
 * @returns Whether the new offer is in force, and where to pay if not; for a
 *   prepaid upgrade, the cashier page to pay on.
 */
export async function changeSubscriptionPlan(
  offer: MembershipOffer,
  key: string,
  confirmation: PurchaseConfirmation,
  returnUrl?: string,
): Promise<PlanChange | CheckoutStart> {
  return apiPost<PlanChange | CheckoutStart>(
    '/account/subscription/change',
    {
      tier: offer.tier,
      period: offer.period,
      ...(returnUrl === undefined ? {} : { return_url: returnUrl }),
      ...confirmation,
      // As on the checkout above (inner#2158).
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    runOnceRequest(key),
  );
}

/** Stops the membership renewing at the end of the paid period. */
export async function cancelSubscription(): Promise<void> {
  await apiPost('/account/subscription/cancel');
}

/** Takes back a scheduled cancellation. */
export async function resumeSubscription(): Promise<void> {
  await apiPost('/account/subscription/resume');
}

/**
 * Confirms the membership checkout the browser just came back from, so the
 * page shows what was bought before the webhook that records it arrives.
 * @param sessionId - The Checkout Session the return address named.
 * @returns The membership panel's answer, after the purchase was stored, with
 *   the ad conversion to report once the subscription is active (inner#1442 §4.9).
 */
export async function confirmMembershipCheckout(
  sessionId: string,
): Promise<ConfirmedMembership> {
  return apiPost<ConfirmedMembership>('/account/subscription/confirm', {
    session_id: sessionId,
  });
}
