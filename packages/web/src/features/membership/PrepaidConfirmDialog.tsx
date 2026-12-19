// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  BILLING_PERIODS,
  getLocale,
  type BillingPeriod,
  type MembershipOffer,
  type SubscribableMembershipTier,
  type TierPrice,
} from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Checkbox } from '@web/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@web/components/ui/dialog';
import { addBillingPeriod, formatPrice, yearSavingPercent } from '@web/features/membership/format';
import { useTranslation } from '@web/i18n/use-translation';
import { withEmphasis } from '@web/lib/emphasis';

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
  /** The period the running term was bought over, which an upgrade is prorated on. */
  heldPeriod: BillingPeriod | null;
  /** What the upgrade costs now, or null when no quote could be read. */
  quote: { readonly amountCents: number; readonly currency: string } | null;
  /** Whether the purchase is on its way to the cashier page. */
  working: boolean;
  /** Start paying for the offer, with the consent the buyer ticked. */
  onConfirm: (offer: MembershipOffer, consented: true) => void;
  /** Called when the dialog closes itself. */
  onOpenChange: (open: boolean) => void;
}

/**
 * The step between pressing renew, upgrade or a first purchase of a prepaid
 * term and the cashier page (inner#2158 §13, the demo's renew and upgrade
 * dialogs). It states when the term will end, and for a renewal or first
 * purchase that nothing renews it, and holds its pay button behind the consent that the term starts at once and is
 * not refunded once it has, as the credit pack confirmation does
 * (`BuyConfirmDialog.tsx`); it opens unticked every time.
 * @param props - The purchase and what it is priced and dated from.
 * @param props.purchase - The purchase, or null when closed.
 * @param props.prices - The bought tier's price over each period.
 * @param props.currentPeriodEnd - When the running term ends, or null.
 * @param props.heldPeriod - The period the running term was bought over.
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
  heldPeriod,
  quote,
  working,
  onConfirm,
  onOpenChange,
}: PrepaidConfirmDialogProps): React.JSX.Element {
  const t = useTranslation();
  const locale = getLocale();
  const [consented, setConsented] = React.useState(false);
  const [period, setPeriod] = React.useState<BillingPeriod>('month');

  // Every purchase is confirmed on its own, starting on the period the
  // panel hands over.
  React.useEffect(() => {
    if (purchase === null) return;
    setConsented(false);
    setPeriod(purchase.period);
  }, [purchase]);

  const cancel = React.useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const upgrading = purchase?.kind === 'upgrade';
  const saving = prices === null ? null : yearSavingPercent(prices);
  // An upgrade keeps the term's period; renewing and buying take the one picked here.
  const offerPeriod = upgrading ? (heldPeriod ?? period) : period;
  const confirm = React.useCallback(() => {
    if (purchase !== null && consented) onConfirm({ tier: purchase.tier, period: offerPeriod }, true);
  }, [purchase, offerPeriod, consented, onConfirm]);

  /**
   * A date the way the membership panel writes one.
   * @param at - The instant.
   * @returns The date, in the interface language.
   */
  const day = (at: Date): string => at.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });

  let title = '';
  // Each line, and whether it is a fact about this purchase (drawn at the
  // body's strength) or a standing note (left at the description's).
  let lines: Array<{ text: string; fact: boolean }> = [];
  let amount: string | null = null;
  if (purchase !== null) {
    const tierName = t(`membership.tier.${purchase.tier}`);
    if (upgrading) {
      const yearly = heldPeriod === 'year';
      amount = quote === null ? null : formatPrice(quote.amountCents, quote.currency, locale);
      title = t('membership.prepaidDialog.upgradeTitle', { tier: tierName });
      let difference: string;
      if (amount === null) {
        difference = t(yearly ? 'membership.prepaidDialog.upgradeUnquotedYear' : 'membership.prepaidDialog.upgradeUnquotedMonth');
      } else {
        difference = t(yearly ? 'membership.prepaidDialog.upgradeAmountYear' : 'membership.prepaidDialog.upgradeAmountMonth', { amount });
      }
      lines = [
        { text: t('membership.prepaidDialog.upgradeLine', { date: currentPeriodEnd === null ? '' : day(new Date(currentPeriodEnd)) }), fact: true },
        { text: difference, fact: true },
      ];
    } else {
      const renewing = purchase.kind === 'renew' && currentPeriodEnd !== null;
      const ends = day(addBillingPeriod(renewing ? new Date(currentPeriodEnd) : new Date(), period));
      const price = prices?.[period] ?? null;
      amount = price === null ? null : formatPrice(price.priceCents, price.currency, locale);
      title = t(purchase.kind === 'renew' ? 'membership.prepaidDialog.renewTitle' : 'membership.prepaidDialog.buyTitle', { tier: tierName });
      lines = [
        { text: t(renewing ? 'membership.prepaidDialog.renewLine' : 'membership.prepaidDialog.buyLine', { date: ends }), fact: true },
        { text: t('membership.prepaidDialog.noAutoCharge'), fact: false },
      ];
    }
  }

  return (
    <Dialog open={purchase !== null} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {purchase === null || upgrading ? null : (
            <div className='flex gap-2'>
              {BILLING_PERIODS.map((option) => {
                const price = prices?.[option] ?? null;
                return (
                  <Button
                    key={option}
                    type='button'
                    variant='outline'
                    aria-pressed={option === period}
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
          <DialogDescription asChild>
            <div className='flex flex-col gap-1 text-sm'>
              {lines.map((line) => (
                <span key={line.text} className={line.fact ? 'text-foreground-secondary' : undefined}>{line.text}</span>
              ))}
            </div>
          </DialogDescription>
          <label className='flex items-start gap-2 text-sm'>
            <Checkbox
              data-testid='prepaid-consent'
              checked={consented}
              onCheckedChange={(next) => {
                setConsented(next === true);
              }}
            />
            <span>{withEmphasis(t('membership.prepaidDialog.consent'))}</span>
          </label>
        </DialogBody>
        <DialogFooter>
          <Button variant='outline' onClick={cancel}>
            {t('common.cancel')}
          </Button>
          {/* Wide enough for either period's amount, so choosing the other
            period changes the words and leaves both buttons where they are. */}
          <Button
            data-testid='prepaid-pay'
            className='min-w-36'
            disabled={!consented || working}
            loading={working}
            onClick={confirm}
          >
            {amount === null ? t('membership.prepaidDialog.payUnquoted') : t('membership.prepaidDialog.pay', { amount })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
