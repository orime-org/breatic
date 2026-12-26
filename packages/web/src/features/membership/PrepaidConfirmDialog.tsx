// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  BILLING_PERIODS,
  formatPrice,
  getLocale,
  type BillingPeriod,
  type MembershipOffer,
  type MembershipTier,
  type SubscribableMembershipTier,
  type TierPrice,
} from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { addBillingPeriod, yearSavingPercent } from '@web/features/membership/format';
import { MembershipConfirmDialog } from '@web/features/membership/MembershipConfirmDialog';
import { PurchaseFact, PurchaseFacts } from '@web/features/membership/PurchaseFacts';
import type { PurchaseConfirmation } from '@web/data/api/subscription';
import { useTranslation } from '@web/i18n/use-translation';

/** Which prepaid purchase is being confirmed. */
export interface PrepaidPurchase {
  /** Another period of the tier held, a higher tier for the time left, or a first term. */
  readonly kind: 'renew' | 'upgrade' | 'buy';
  /** The tier bought. */
  readonly tier: SubscribableMembershipTier;
  /** The period the confirmation starts on: a month for a first term, the held period for a renewal. */
  readonly period: BillingPeriod;
}

/** What the confirmation shows and reports. */
interface PrepaidConfirmDialogProps {
  /** The purchase, or null when the dialog is closed. */
  purchase: PrepaidPurchase | null;
  /** The bought tier's price over each period. */
  prices: Readonly<Record<BillingPeriod, TierPrice | null>> | null;
  /** When the running term ends, ISO 8601, or null where none runs. */
  currentPeriodEnd: string | null;
  /** The running term, whose period an upgrade is prorated on, or null where none runs. */
  held: { readonly tier: MembershipTier; readonly period: BillingPeriod } | null;
  /** Whether the prices include tax. */
  taxIncluded: boolean;
  /** What the upgrade costs now, or null when no quote could be read. */
  quote: { readonly amountCents: number; readonly currency: string } | null;
  /** Whether the purchase is on its way to the cashier page. */
  working: boolean;
  /** Start paying for the offer, with the consent the buyer ticked. */
  onConfirm: (offer: MembershipOffer, confirmation: PurchaseConfirmation) => void;
  /** Called when the dialog closes itself. */
  onOpenChange: (open: boolean) => void;
}

/**
 * The step between pressing renew, upgrade or a first purchase of a prepaid
 * term and the cashier page (inner#2158 §13, the demo's renew and upgrade
 * dialogs). It states what is bought, what it costs and when the term will
 * end, and for a renewal or first purchase that nothing renews it; what is
 * agreed to is that the term starts at once and is not refunded once it has.
 * @param props - The purchase and what it is priced and dated from.
 * @param props.purchase - The purchase, or null when closed.
 * @param props.prices - The bought tier's price over each period.
 * @param props.currentPeriodEnd - When the running term ends, or null.
 * @param props.held - The running term, or null.
 * @param props.taxIncluded - Whether the prices include tax.
 * @param props.quote - What the upgrade costs now, or null.
 * @param props.working - Whether the purchase is on its way.
 * @param props.onConfirm - Start paying for the offer, with the consent the buyer ticked.
 * @param props.onOpenChange - Called when the dialog closes itself.
 * @returns The dialog.
 */
export function PrepaidConfirmDialog({
  purchase,
  prices,
  currentPeriodEnd,
  held,
  taxIncluded,
  quote,
  working,
  onConfirm,
  onOpenChange,
}: PrepaidConfirmDialogProps): React.JSX.Element {
  const t = useTranslation();
  const locale = getLocale();
  const [period, setPeriod] = React.useState<BillingPeriod>('month');

  // Every purchase is confirmed on its own, starting on the period the
  // panel hands over.
  React.useEffect(() => {
    if (purchase === null) return;
    setPeriod(purchase.period);
  }, [purchase]);

  const upgrading = purchase?.kind === 'upgrade';
  const saving = prices === null ? null : yearSavingPercent(prices);
  // An upgrade keeps the term's period; renewing and buying take the one picked here.
  const offerPeriod = upgrading ? (held?.period ?? period) : period;
  const confirm = React.useCallback(() => {
    if (purchase !== null) onConfirm({ tier: purchase.tier, period: offerPeriod }, { consented: true });
  }, [purchase, offerPeriod, onConfirm]);

  /**
   * A date the way the membership panel writes one.
   * @param at - The instant.
   * @returns The date, in the interface language.
   */
  const day = (at: Date): string => at.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });

  /**
   * An amount as the panel writes one, or a dash where none could be read.
   * @param price - The amount as text, or null.
   * @returns It, saying so where tax is in it.
   */
  const stated = (price: string | null): string => {
    if (price === null) return '—';
    return taxIncluded ? t('membership.prepaidDialog.taxIncluded', { amount: price }) : price;
  };

  let title = '';
  let facts: Array<[string, string]> = [];
  const notes: string[] = [];
  let amount: string | null = null;
  if (purchase !== null) {
    const tierName = t(`membership.tier.${purchase.tier}`);
    const membership = t('membership.confirm.membership');
    const endsOn = t('membership.prepaidDialog.endsOn');
    if (upgrading) {
      amount = quote === null ? null : formatPrice(quote.amountCents, quote.currency, locale);
      title = t('membership.prepaidDialog.upgradeTitle', { tier: tierName });
      const from = held === null ? tierName : t('membership.confirm.change', { from: t(`membership.tier.${held.tier}`), to: tierName });
      const ends = currentPeriodEnd === null ? '—' : t('membership.prepaidDialog.unchanged', { date: day(new Date(currentPeriodEnd)) });
      facts = [[membership, from], [t('membership.prepaidDialog.difference'), stated(amount)], [endsOn, ends]];
      notes.push(t(held?.period === 'year' ? 'membership.prepaidDialog.upgradeNoteYear' : 'membership.prepaidDialog.upgradeNoteMonth'));
    } else {
      const extended = purchase.kind === 'renew' ? currentPeriodEnd : null;
      const price = prices?.[period] ?? null;
      amount = price === null ? null : formatPrice(price.priceCents, price.currency, locale);
      title = t(purchase.kind === 'renew' ? 'membership.prepaidDialog.renewTitle' : 'membership.prepaidDialog.buyTitle', { tier: tierName });
      facts = [
        [membership, t('membership.tierWithPeriod', { tier: tierName, period: t(`membership.prepaidDialog.${period}`) })],
        [t('membership.confirm.price'), stated(amount)],
        [endsOn, day(addBillingPeriod(extended === null ? new Date() : new Date(extended), period))],
      ];
      if (extended !== null) notes.push(t('membership.prepaidDialog.renewNote'));
      notes.push(t('membership.prepaidDialog.noAutoCharge'));
    }
  }

  const consent = t('membership.prepaidDialog.consent');
  const consents = React.useMemo(() => [{ name: 'start', text: consent } as const], [consent]);

  return (
    <MembershipConfirmDialog
      open={purchase !== null}
      title={title}
      options={purchase === null || upgrading ? null : (
        <div className='flex gap-2'>
          {BILLING_PERIODS.map((option) => {
            const price = prices?.[option] ?? null;
            return (
              <Button
                key={option}
                type='button'
                variant='outline'
                aria-pressed={option === period}
                disabled={working}
                // Chosen one step above hover, as the panel's period switch
                // marks it, so hovering the other option cannot make it
                // look chosen too.
                className='h-auto flex-1 flex-col items-start justify-start gap-0.5 py-2 aria-pressed:border-active-border aria-pressed:bg-accent-strong aria-pressed:hover-enabled:bg-accent-strong'
                data-testid={`prepaid-period-${option}`}
                onClick={() => setPeriod(option)}
              >
                <span className='text-sm font-medium'>{t(`membership.prepaidDialog.${option}`)}</span>
                <span className='text-sm text-foreground-secondary'>
                  {price === null ? '—' : formatPrice(price.priceCents, price.currency, locale)}
                </span>
                {option === 'year' && saving !== null ? (
                  <span className='text-xs text-foreground-secondary'>{t('membership.yearSaving', { percent: saving })}</span>
                ) : null}
              </Button>
            );
          })}
        </div>
      )}
      consents={consents}
      consentKey={purchase}
      payLabel={amount === null ? t('membership.prepaidDialog.payUnquoted') : t('membership.prepaidDialog.pay', { amount })}
      working={working}
      onConfirm={confirm}
      onOpenChange={onOpenChange}
    >
      <PurchaseFacts>
        {facts.map(([name, value]) => <PurchaseFact key={name} name={name} value={value} />)}
      </PurchaseFacts>
      <div className='flex flex-col gap-1 text-foreground-secondary'>
        {notes.map((note) => <p key={note}>{note}</p>)}
      </div>
    </MembershipConfirmDialog>
  );
}
