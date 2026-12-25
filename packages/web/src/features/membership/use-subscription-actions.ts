// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The panel's four subscription actions (task #106, §7).
 *
 * The choice between "start a subscription" and "change the one that exists"
 * is made here from the subscription the panel was given, not from what was
 * clicked: at Stripe those are different operations, and only this side knows
 * which applies. The buttons in the table are identical either way.
 */

import * as React from 'react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { serverMessage } from '@web/data/api/server-message';
import { ApiException } from '@web/data/api/types';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';
import { useTranslation } from '@web/i18n/use-translation';
import {
  holdsActionableSubscription,
  type MembershipOffer,
  type SubscriptionSummary,
} from '@breatic/shared';

import {
  cancelSubscription,
  changeSubscriptionPlan,
  resumeSubscription,
  startSubscriptionCheckout,
  type CheckoutStart,
  type PlanChange,
  type PurchaseConfirmation,
} from '@web/data/api/subscription';
import { usePageRestored } from '@web/lib/use-page-restored';
import { letGo, runOnce, useRunning } from '@web/stores/task-actions-in-flight';
import { isRefusal, isUnknownOutcome, membershipQueryKey, MEMBERSHIP_PANEL_PARAM, MEMBERSHIP_QUERY_ROOT, rereadMembership, QUOTE_EXPIRED } from '@web/features/membership/membership-query';

/** The run-once intent of a checkout or a plan change; one per page at a time. */
const MEMBERSHIP_INTENT = 'membership';

/** Which of the panel's actions is running. */
export type PendingSubscriptionAction =
  | { readonly kind: 'choose'; readonly offer: MembershipOffer }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'resume' };

/** What the panel can do about a subscription. */
export interface SubscriptionActions {
  /**
   * Take the account to another offer: a tier, a period, or both, as the
   * buyer confirmed it.
   */
  choose: (offer: MembershipOffer, confirmation: PurchaseConfirmation) => void;
  /** Stop the membership renewing at the end of the paid period. */
  cancel: () => void;
  /** Take back a scheduled cancellation. */
  resume: () => void;
  /** Whether one of these is already running, so the controls wait. */
  busy: boolean;
  /** The one that is running, so its own control can say so. */
  pending: PendingSubscriptionAction | null;
  /** Whether the server is taking money for a change now; one waiting to be sent again is not. */
  charging: boolean;
  /** Leave the open confirmation: a change waiting to be sent again is not sent any more. */
  leave: () => void;
}

/**
 * Wires the panel's buttons to the subscription endpoints.
 *
 * None of them patch state in place: what the panel should show afterwards is
 * a server fact, settled by Stripe and stored from its answer or its webhook.
 *
 * How much gets re-read differs, because how much changed differs. Choosing a
 * tier moves the tier itself, which the top bar renders out of the session
 * payload, so that one reloads the page and comes back to the open panel. Cancelling and resuming move no tier
 * at all — they only set a flag on the subscription — so they re-read this
 * panel's own query and leave the user where they were.
 * @param subscription - The account's subscription, or null when this
 *   deployment sells none.
 * @param closeConfirming - Closes the open confirmation.
 * @returns The three actions, whether one is running, which, whether it is charging, and how to leave its confirmation.
 */
export function useSubscriptionActions(
  subscription: SubscriptionSummary | null,
  closeConfirming: () => void,
): SubscriptionActions {
  const t = useTranslation();
  const queryClient = useQueryClient();
  const userId = useCurrentUserStore((s) => s.user?.id ?? null);
  // Cancel and resume are this panel's own; a checkout or a plan change is
  // one press of the account, held in the run-once registry so a reopened
  // panel finds it still waiting (inner#1490), and then here while its
  // failure has the account read again.
  const [ownPending, setPending] = React.useState<PendingSubscriptionAction | null>(
    null,
  );
  const [charging, setCharging] = React.useState(false);
  // The change that charges as it is asked for, from its press to its end:
  // whether the server has it in hand now, and whether it ever got there.
  const change = React.useRef<{ inHand: boolean; reached: boolean } | null>(null);
  const choosing = useRunning(MEMBERSHIP_INTENT) as MembershipOffer | undefined;
  const pending: PendingSubscriptionAction | null =
    ownPending ?? (choosing === undefined ? null : { kind: 'choose', offer: choosing });

  // Re-reads the panel's own data and leaves the page alone.
  //
  // Cancelling and resuming do not move the tier — `cancelling` still earns
  // the tier it was paid for, and the server sends nothing but
  // `cancel_at_period_end` — so there is nothing outside this panel to
  // refresh. Reloading the whole page for them closed the panel the user
  // was standing in, threw away whatever page was underneath it, and left no
  // sign that anything had happened.
  const refreshPanel = React.useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: MEMBERSHIP_QUERY_ROOT });
  }, [queryClient]);

  // Every one of these can fail without anything being broken: two tabs open
  // on this panel and one of them subscribes first makes the other one's
  // click a 409. Without a message the click did nothing at all — the button
  // simply came back — and the user had no way to tell a refusal from a
  // dead app.
  const refused = React.useCallback(
    async (err: unknown, unknown = false): Promise<void> => {
      toast.error(unknown ? t('common.runOnce.unknownResult') : serverMessage(err, t('membership.actionFailed')));
      // A conflict means the account is not in the state this panel showed.
      // Before refusing a checkout the server may have asked Stripe and
      // stored a subscription it found still live, so the panel and the
      // avatar menu re-read rather than keep offering what it refused.
      if (!isRefusal(err) || err.status !== 409) return;
      // Only another amount can be confirmed again; any other reason has been said, and stands.
      if (err.reason !== QUOTE_EXPIRED) closeConfirming();
      await rereadMembership(queryClient, userId);
      // Only then what is worked out from it: an open confirmation's quote and the referral view.
      const read = hashKey(membershipQueryKey(userId));
      void queryClient.invalidateQueries({ queryKey: MEMBERSHIP_QUERY_ROOT, predicate: (query) => query.queryHash !== read });
    },
    [t, queryClient, userId, closeConfirming],
  );

  // Back from the payment page as it was left: a purchase is confirmed anew,
  // on what the account holds since.
  usePageRestored(
    React.useCallback(() => {
      closeConfirming();
      void rereadMembership(queryClient, userId);
    }, [closeConfirming, queryClient, userId]),
  );

  const choose = React.useCallback(
    (offer: MembershipOffer, confirmation: PurchaseConfirmation) => {
      if (ownPending !== null) return;
      const holding = subscription !== null && holdsActionableSubscription(subscription.state);
      // A running prepaid term has no plan to change at Stripe (inner#2158):
      // renewing the tier held is another checkout, and only a higher tier is
      // a change, paid on the cashier page it answers with, so it carries the
      // address to come back to as a checkout does.
      const prepaid = holding && subscription.planKind === 'prepaid';
      const changing = holding && !(prepaid && offer.tier === subscription.tier);
      // An auto-renewing change charges as it is asked for, so one that is not
      // refused outright may have gone through: its confirmation closes, and
      // the panel shows whichever it was.
      const charges = changing && !prepaid;
      /**
       * Leave a change nobody can say the outcome of.
       * @returns Once the account was read again.
       */
      const leaveUnknown = (): Promise<void> => {
        closeConfirming();
        return rereadMembership(queryClient, userId);
      };
      // `leaving` once it has sent the browser to another page: the press
      // stays waiting from then on, since a button that comes back to life
      // while the page goes is one a second tap can reach.
      void runOnce(MEMBERSHIP_INTENT, {
        scope: 'membership',
        meta: offer,
        prepare: () => ({ offer, returnUrl: window.location.href }),
        send: async (key, body: { offer: MembershipOffer; returnUrl: string }): Promise<PlanChange | CheckoutStart> => {
          if (!changing) return startSubscriptionCheckout(body.offer, body.returnUrl, key, confirmation);
          if (!charges) return changeSubscriptionPlan(body.offer, key, confirmation, body.returnUrl);
          const reached = change.current?.reached ?? false;
          change.current = { inHand: true, reached: true };
          setCharging(true);
          let inHand = false;
          try {
            return await changeSubscriptionPlan(body.offer, key, confirmation, undefined);
          } catch (err) {
            inHand = err instanceof ApiException && err.idempotencyStatus === 'in_progress';
            // A throttled one was turned away before anything read it.
            change.current = { inHand, reached: reached || !(err instanceof ApiException && err.status === 429) };
            throw err;
          } finally {
            setCharging(inHand);
          }
        },
        onDone: (answer: PlanChange | CheckoutStart) => {
          if ('url' in answer) {
            window.location.assign(answer.url);
            return 'leaving';
          }
          // The difference was not charged, so Stripe is holding the change
          // until it is. Sending them straight to the invoice is the whole of
          // "there is a way to finish paying".
          if (answer.payableInvoiceUrl) {
            window.location.assign(answer.payableInvoiceUrl);
            return 'leaving';
          }
          // Loaded anew with the panel open, so the new tier is what the buyer
          // sees next, in place of the page that showed the old one.
          const here = new URL(window.location.href);
          here.searchParams.set(MEMBERSHIP_PANEL_PARAM, 'membership');
          window.location.replace(here.toString());
          return 'leaving';
        },
        onFailure: async (err) => {
          setPending({ kind: 'choose', offer });
          await refused(err, charges && isUnknownOutcome(err));
          if (charges && !isRefusal(err)) await leaveUnknown();
          setPending(null);
        },
      }).then((outcome) => {
        change.current = null;
        setCharging(false);
        if (charges && outcome.kind === 'released') void leaveUnknown();
      });
    },
    [ownPending, subscription, refused, closeConfirming, queryClient, userId],
  );

  // A first purchase goes on after its confirmation is left: it charges
  // nothing, and its card shows it waiting.
  const leave = React.useCallback(() => {
    const waiting = change.current;
    if (waiting?.inHand) return;
    closeConfirming();
    if (waiting === null) return;
    letGo(MEMBERSHIP_INTENT);
    if (waiting.reached) toast.error(t('common.runOnce.unknownResult'));
  }, [closeConfirming, t]);

  // Cancel and resume run here; they wait while a checkout is out, which is
  // what `busy` says to their buttons.
  const runOwn = React.useCallback(
    async (action: PendingSubscriptionAction, work: () => Promise<void>) => {
      if (choosing !== undefined) return;
      setPending(action);
      try {
        await work();
      } catch (err) {
        await refused(err);
      } finally {
        setPending(null);
      }
    },
    [choosing, refused],
  );

  const cancel = React.useCallback(() => {
    void runOwn({ kind: 'cancel' }, async () => {
      await cancelSubscription();
      await refreshPanel();
    });
  }, [runOwn, refreshPanel]);

  const resume = React.useCallback(() => {
    void runOwn({ kind: 'resume' }, async () => {
      await resumeSubscription();
      await refreshPanel();
    });
  }, [runOwn, refreshPanel]);

  return { choose, cancel, resume, busy: pending !== null, pending, charging, leave };
}
