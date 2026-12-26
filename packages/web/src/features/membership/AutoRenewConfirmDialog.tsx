// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatPrice,
  getLocale,
  type BillingPeriod,
  type MembershipOffer,
  type MembershipTier,
  type SubscriptionQuote,
} from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Skeleton } from '@web/components/ui/skeleton';
import { serverMessage } from '@web/data/api/server-message';
import { ApiException } from '@web/data/api/types';
import { quoteSubscription, type PurchaseConfirmation } from '@web/data/api/subscription';
import { MembershipConfirmDialog } from '@web/features/membership/MembershipConfirmDialog';
import { PurchaseFact, PurchaseFacts } from '@web/features/membership/PurchaseFacts';
import { isRefusal, MEMBERSHIP_QUERY_ROOT, rereadMembership } from '@web/features/membership/membership-query';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';

/** What the confirmation shows and reports. */
interface AutoRenewConfirmDialogProps {
  /** The offer being confirmed, or null when the dialog is closed. */
  offer: MembershipOffer | null;
  /** What the account holds, or null for a first purchase. */
  held: { readonly tier: MembershipTier; readonly period: BillingPeriod } | null;
  /** Whether the purchase is on its way. */
  working: boolean;
  /** Whether money may be being taken this moment. */
  charging: boolean;
  /** Buy the offer on the quote the buyer confirmed. */
  onConfirm: (offer: MembershipOffer, confirmation: PurchaseConfirmation) => void;
  /** Called when the dialog closes itself. */
  onOpenChange: (open: boolean) => void;
}

/** Nothing to agree to before the quote is read; one array, so its identity holds. */
const NO_CONSENTS: ReadonlyArray<never> = [];

/**
 * The confirmation of a membership that renews by itself (inner#1058): what is
 * charged today, what every period after costs and when, the refund rule, and
 * the two sentences agreed to, all from the billing service's quote. The quote
 * is asked for each time the dialog opens, on retry, and again when the
 * purchase is refused because its quote no longer holds (`quote_expired`,
 * `use-subscription-actions.ts`). A quote that is refused as a conflict, or
 * that moves from another offer than the panel shows held, means the account moved elsewhere: the panel's membership is read again. A
 * refusal is said once and closes the dialog; a disagreement shows no amount
 * until the two agree.
 * @param props - The offer and what the account holds.
 * @param props.offer - The offer being confirmed, or null when closed.
 * @param props.held - What the account holds, or null.
 * @param props.working - Whether the purchase is on its way.
 * @param props.charging - Whether money may be being taken this moment.
 * @param props.onConfirm - Buy the offer on the quote the buyer confirmed.
 * @param props.onOpenChange - Called when the dialog closes itself.
 * @returns The dialog.
 */
export function AutoRenewConfirmDialog({
  offer,
  held,
  working,
  charging,
  onConfirm,
  onOpenChange,
}: AutoRenewConfirmDialogProps): React.JSX.Element {
  const t = useTranslation();
  const queryClient = useQueryClient();
  const userId = useCurrentUserStore((s) => s.user?.id ?? null);
  const query = useQuery({
    queryKey: [...MEMBERSHIP_QUERY_ROOT, 'quote', offer],
    queryFn: () => quoteSubscription(offer!),
    enabled: offer !== null,
    staleTime: 0,
    // The buyer is waiting and has a retry of their own.
    retry: false,
    // Without a connection it is asked for all the same, so it fails and says so.
    networkMode: 'always',
    gcTime: 0,
    // Each answer is judged against the panel once, by identity.
    structuralSharing: false,
    // A quote changing under a ticked box would clear it with nobody asking.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { refetch } = query;
  const refusal = isRefusal(query.error) ? query.error : null;
  const from = query.data?.kind === 'change' ? query.data.from : null;
  const disagrees = query.data !== undefined && (from?.tier !== held?.tier || from?.period !== held?.period);
  // The answer that says the panel is out of date.
  let outdatedBy: unknown = null;
  if (offer !== null && !query.isFetching) {
    if (refusal?.status === 409) outdatedBy = refusal;
    else if (disagrees) outdatedBy = query.data;
  }
  const [rereadFor, setRereadFor] = React.useState<unknown>(null);
  React.useEffect(() => {
    if (outdatedBy === null) return;
    if (outdatedBy instanceof ApiException) {
      toast.error(serverMessage(outdatedBy, t('membership.confirm.quoteFailed')));
      onOpenChange(false);
    }
    void (async () => {
      await rereadMembership(queryClient, userId);
      setRereadFor(outdatedBy);
    })();
  }, [outdatedBy, queryClient, userId, t, onOpenChange]);
  const rereading = outdatedBy !== null && rereadFor !== outdatedBy;
  const failed = !query.isFetching && !rereading && (query.isError || disagrees);
  const quote = query.isFetching || query.isError || disagrees ? null : (query.data ?? null);

  const retry = React.useCallback(() => {
    void refetch();
  }, [refetch]);
  const confirm = React.useCallback(() => {
    if (offer === null || quote === null) return;
    onConfirm(offer, {
      consented: true,
      quoted_at: quote.quotedAt,
      ...(quote.kind === 'change' ? { due_cents: quote.dueNow.dueCents } : {}),
    });
  }, [offer, quote, onConfirm]);
  const consents = React.useMemo(
    () => (quote === null ? NO_CONSENTS : [{ name: 'start', text: quote.texts.start } as const, { name: 'renew', text: quote.texts.autorenew } as const]),
    [quote],
  );

  let title = '';
  if (offer !== null) {
    const tier = t(`membership.tier.${offer.tier}`);
    if (held === null) title = t('membership.prepaidDialog.buyTitle', { tier });
    else if (held.tier === offer.tier) title = t('membership.confirm.switchToYearly');
    else title = t('membership.prepaidDialog.upgradeTitle', { tier });
  }

  let body: React.ReactNode = null;
  if (offer !== null && quote !== null) {
    body = <QuoteFacts offer={offer} held={held} quote={quote} />;
  } else if (failed) {
    body = (
      <div className='flex items-center justify-between gap-3 rounded-content-sm border border-border p-3' data-testid='membership-quote-failed'>
        <span className='text-status-error'>{serverMessage(refusal, t('membership.confirm.quoteFailed'))}</span>
        <Button type='button' variant='outline' size='sm' className='text-foreground' onClick={retry}>{t('membership.confirm.retry')}</Button>
      </div>
    );
  } else {
    body = <QuoteLoading facts={held === null ? FIRST_PURCHASE_FACTS : CHANGE_FACTS} />;
  }

  return (
    <MembershipConfirmDialog
      open={offer !== null}
      title={title}
      consents={consents}
      consentKey={quote}
      payLabel={quote === null || offer === null ? t('membership.prepaidDialog.payUnquoted') : payLabelFor(t, quote, held?.tier === offer.tier)}
      working={working}
      charging={charging}
      onConfirm={confirm}
      onOpenChange={onOpenChange}
    >
      {body}
    </MembershipConfirmDialog>
  );
}

/** The usual facts of a first purchase, as the widths their names and values take. */
const FIRST_PURCHASE_FACTS: ReadonlyArray<readonly [string, string]> = [['w-8', 'w-28'], ['w-8', 'w-24'], ['w-14', 'w-24']];

/** The usual facts of a change. */
const CHANGE_FACTS: ReadonlyArray<readonly [string, string]> = [['w-8', 'w-48'], ['w-14', 'w-16'], ['w-14', 'w-14'], ['w-14', 'w-24'], ['w-14', 'w-24']];

/** The usual lines of the two sentences to agree to. */
const CONSENT_LINES: ReadonlyArray<readonly string[]> = [['w-full', 'w-1/3'], ['w-full', 'w-full', 'w-2/5']];

/**
 * The quote before it arrives, in the shape it will take, so the dialog keeps
 * its height and its buttons their place.
 * @param props - What is on its way.
 * @param props.facts - The widths of each fact's name and value.
 * @returns The placeholder.
 */
const QuoteLoading = React.memo(function QuoteLoading({ facts }: { facts: ReadonlyArray<readonly [string, string]> }): React.JSX.Element {
  return (
    <div className='flex flex-col gap-4' data-testid='membership-quote-loading'>
      <div className='flex flex-col gap-2'>
        {facts.map(([name, value], row) => (
          <div key={row} className='flex h-lh items-center justify-between' data-testid='quote-row-skeleton'>
            <Skeleton className={`h-3.5 ${name}`} />
            <Skeleton className={`h-3.5 ${value}`} />
          </div>
        ))}
      </div>
      <SkeletonLine width='w-4/5' />
      <div className='flex flex-col gap-1'>
        <SkeletonLine width='w-14' />
        <SkeletonLine width='w-4/5' />
      </div>
      <div className='flex flex-col gap-3'>
        {CONSENT_LINES.map((lines, sentence) => (
          <div key={sentence} className='flex items-start gap-2' data-testid='quote-consent-skeleton'>
            <Skeleton className='size-4 shrink-0 rounded-chrome-sm' />
            <div className='flex-1'>
              {lines.map((width, line) => <SkeletonLine key={line} width={width} />)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

/**
 * One line of text before it arrives.
 * @param props - The line.
 * @param props.width - How far it runs, as a width class.
 * @returns The placeholder.
 */
function SkeletonLine({ width }: { width: string }): React.JSX.Element {
  return (
    <div className='flex h-lh items-center'>
      <Skeleton className={`h-3.5 ${width}`} />
    </div>
  );
}

/**
 * What is charged on confirming: nothing below the smallest charge, which goes
 * on the next bill.
 * @param dueNow - A change's amounts.
 * @returns The amount, in the smallest unit of its currency.
 */
function chargedToday(dueNow: Extract<SubscriptionQuote, { kind: 'change' }>['dueNow']): number {
  return dueNow.belowMinimum ? 0 : dueNow.dueCents;
}

/**
 * The words on the pay button: the checkout page for a first purchase, the
 * amount for a change that charges one, and the change itself for one that
 * charges nothing today.
 * @param t - The translator.
 * @param quote - The quote being confirmed.
 * @param sameTier - Whether only the period changes.
 * @returns The words.
 */
function payLabelFor(t: ReturnType<typeof useTranslation>, quote: SubscriptionQuote, sameTier: boolean): string {
  if (quote.kind === 'start') return t('credits.buy.pay');
  const charged = chargedToday(quote.dueNow);
  if (charged > 0) return t('membership.confirm.pay', { amount: formatPrice(charged, quote.renewal.currency, getLocale()) });
  return t(sameTier ? 'membership.confirm.confirmYearly' : 'membership.confirm.confirmUpgrade');
}

/**
 * What the quote states: its amounts and dates, a line on how today's amount
 * comes about, and the refund rule.
 * @param props - The purchase and its quote.
 * @param props.offer - The offer being confirmed.
 * @param props.held - What the account holds, or null for a first purchase.
 * @param props.quote - The billing service's quote.
 * @returns The lines.
 */
function QuoteFacts({
  offer,
  held,
  quote,
}: {
  offer: MembershipOffer;
  held: AutoRenewConfirmDialogProps['held'];
  quote: SubscriptionQuote;
}): React.JSX.Element {
  const t = useTranslation();
  const locale = getLocale();
  const { period } = offer;

  /**
   * An amount of this quote.
   * @param cents - The amount, in the smallest unit.
   * @returns The amount as text.
   */
  const money = (cents: number): string => formatPrice(cents, quote.renewal.currency, locale);
  /**
   * A tier and its period, as the panel names them.
   * @param of - The tier and the period.
   * @param of.tier - The tier.
   * @param of.period - The period.
   * @returns The name.
   */
  const named = (of: { tier: MembershipTier; period: BillingPeriod }): string =>
    t('membership.tierWithPeriod', { tier: t(`membership.tier.${of.tier}`), period: t(`membership.period.${of.period}`) });

  const everyPeriod = t(`membership.priceSuffix.${period}`, { amount: money(quote.renewal.priceCents) });
  const membership = held === null ? named(offer) : t('membership.confirm.change', { from: named(held), to: named(offer) });
  const dueToday = t('membership.confirm.dueToday');
  const summed = quote.kind === 'change' && quote.dueNow.dueCents !== quote.dueNow.totalCents;
  const rows: Array<[string, string]> = [[t('membership.confirm.membership'), membership]];
  const notes: string[] = [];
  if (quote.kind === 'start') {
    const { listCents, discountedCents } = quote.dueNow;
    if (discountedCents === null) {
      rows.push([t('membership.confirm.price'), everyPeriod]);
    } else {
      rows.push(
        [
          t(`membership.confirm.firstPrice.${period}`),
          t('membership.confirm.discounted', { amount: money(discountedCents), percent: Math.round((1 - discountedCents / listCents) * 100) }),
        ],
        [t(`membership.confirm.then.${period}`), everyPeriod],
      );
    }
    notes.push(t('credits.buy.confirmTax'));
  } else {
    const { totalCents, taxCents, dueCents, belowMinimum } = quote.dueNow;
    const charged = chargedToday(quote.dueNow);
    const tax: [string, string] = [t('membership.confirm.tax'), money(taxCents)];
    if (summed) {
      rows.push(
        [t('membership.confirm.difference'), money(totalCents)],
        tax,
        [t(dueCents < totalCents ? 'membership.confirm.balanceUsed' : 'membership.confirm.carriedOver'), money(dueCents - totalCents)],
      );
    }
    rows.push([dueToday, money(charged)]);
    if (belowMinimum) {
      rows.push([t('membership.confirm.nextBill'), money(dueCents)]);
      notes.push(t('membership.confirm.belowMinimumNote', { amount: money(dueCents) }));
    } else if (!summed) {
      rows.push(tax);
    }
    rows.push([t(`membership.confirm.then.${period}`), everyPeriod]);
    // Moving to another period starts a new one today, whichever the tier.
    if (charged > 0) notes.push(t(held?.period === period ? 'membership.confirm.tierNote' : 'membership.confirm.periodNote'));
    if (quote.resumesRenewal) notes.push(t(charged > 0 ? 'membership.confirm.resumesNote' : 'membership.confirm.resumesUnchargedNote'));
  }
  rows.push([
    t('membership.confirm.nextCharge'),
    new Date(quote.nextChargeAt).toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' }),
  ]);

  return (
    <>
      <PurchaseFacts>
        {rows.map(([name, value]) => (
          <PurchaseFact key={name} name={name} value={value} dueToday={name === dueToday} summed={summed && name === dueToday} />
        ))}
      </PurchaseFacts>
      <div className='flex flex-col gap-1 text-foreground-secondary'>
        {notes.map((note) => <p key={note}>{note}</p>)}
      </div>
      <div className='flex flex-col gap-1'>
        <h3 className='font-semibold text-foreground'>{t('credits.refundTitle')}</h3>
        <p className='text-foreground-secondary'>{quote.texts.refund}</p>
      </div>
    </>
  );
}
