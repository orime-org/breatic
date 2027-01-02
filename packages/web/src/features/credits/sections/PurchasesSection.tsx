// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { serverMessage } from '@web/data/api/server-message';
import { creditSourceText } from '@web/features/credits/credit-source-label';

import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { REFUND_LIFECYCLES } from '@breatic/shared';
import type { PurchaseRow } from '@breatic/shared';

import { Badge } from '@web/components/ui/badge';
import { Button } from '@web/components/ui/button';
import { paymentApi } from '@web/data/api/payment';
import { SectionSkeleton } from '@web/components/SectionSkeleton';
import {
  ScrollCard,
  ListEnd,
  Notice,
  Row,
  RowBalance,
  Rows,
  Section,
  SectionEmpty,
  SectionError,
  formatMoney,
} from '@web/features/credits/section-chrome';
import { useCreditsPaging } from '@web/features/credits/use-credits-paging';
import { useTranslation } from '@web/i18n/use-translation';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { formatLocalDay } from '@web/lib/format-day';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { paymentHistoryKey } from '@web/features/credits/account-reads';
import { usePaymentTiers } from '@web/features/credits/use-payment-tiers';

/** Whose credit history, and whether credits are charged here. */
interface PurchasesSectionProps {
  /** The signed-in account, for the query key. */
  userId: string | null;
  /** Whether this deployment records and deducts credits; the list exists only then. */
  charging: boolean;
}

/**
 * Every purchase this account has made, newest first.
 *
 * It lists payments, so a purchase still processing and one the buyer
 * abandoned are both here — those are what somebody comes to this screen to
 * ask about. Neither has credits behind it, so the figures that come from a
 * lot are absent on those rows rather than shown as zero.
 *
 * It follows `charging`: a deployment that charges but sells nothing still
 * holds trial grants, gifts and receipts carried over from before, and the
 * server answers those without a billing service.
 * @param props - The account and whether credits are charged here.
 * @param props.userId - The signed-in account, for the query key.
 * @param props.charging - Whether this deployment records and deducts credits at all.
 * @returns The section.
 */
export function PurchasesSection({
  userId,
  charging,
}: PurchasesSectionProps): React.JSX.Element {
  const t = useTranslation();
  const read = React.useCallback(
    (cursor: string | undefined) => paymentApi.history(cursor),
    [],
  );
  const paging = useCreditsPaging<PurchaseRow>({
    // Its own key. The assign and refund screens read the lots and act on lot
    // ids; a page of payments in their cache would give them rows with no lot
    // and ids the refund action cannot use.
    queryKey: paymentHistoryKey(userId),
    read,
    enabled: charging && userId !== null,
  });
  // Whether a price is quoted with tax included (inner#2158) comes with the
  // pack list, asked for once there are purchases to price; the rows wait for
  // it, so a figure is never first called "before tax" and then corrected.
  const tiers = usePaymentTiers(charging && paging.rows.length > 0);
  const taxIncluded = tiers.data?.taxIncluded === true;

  return (
    <Section
      scrolls={false}
      title={t('credits.section.lots')}
    >
      {!charging ? (
        <Notice title={t('credits.billingOff.title')} body={t('credits.billingOff.body')} tone='info' />
      ) : paging.isPending || tiers.isLoading ? (
        <SectionSkeleton />
      ) : paging.isError ? (
        <SectionError />
      ) : paging.rows.length === 0 ? (
        <>
          <SectionEmpty message={t('credits.lotsEmpty')} />
          <Notice
            title={t('credits.lotsEmptyNotice.title')}
            body={t('credits.lotsEmptyNotice.body')}
          />
        </>
      ) : (
        <ScrollCard scrollerRef={paging.scrollerRef}>
          <Rows>
            {paging.rows.map((purchase) => (
              <PurchaseLine
                key={purchase.rowId}
                purchase={purchase}
                userId={userId}
                taxIncluded={taxIncluded}
              />
            ))}
          </Rows>
          <ListEnd paging={paging} />
        </ScrollCard>
      )}
    </Section>
  );
}

/** Which badge each state carries. */
const STATUS_LABEL: Record<string, string> = {
  completed: 'credits.purchase.landed',
  pending: 'credits.purchase.processing',
  expired: 'credits.purchase.expired',
  failed: 'credits.purchase.failed',
};

/**
 * The states from which nothing further arrives.
 *
 * A purchase in one of these was never charged and will never grant credits,
 * whatever figures its row carries — Stripe works a total out the moment the
 * buyer gives it an address, and a bank can refuse days later. So both cells
 * ask this first: "shown once it lands" describes a future that will not
 * happen, and a figure would name a sum nobody was charged.
 */
const OVER: ReadonlySet<string> = new Set(['expired', 'failed']);

/** The purchase to draw, and whose list it sits in. */
interface PurchaseLineProps {
  /** The purchase. */
  purchase: PurchaseRow;
  /** The signed-in account, for reading the list again after a resend. */
  userId: string | null;
  /** Whether prices are quoted with tax included, so a price is never "before tax". */
  taxIncluded: boolean;
}

/**
 * One purchase: what it cost, when, where it stands, and what is left of it.
 *
 * Every row says which of the four states it is in. The amount cell asks
 * whether this purchase ended without being charged before asking whether
 * Stripe has worked a figure out; where the credits point asks whether there
 * is a lot behind this purchase at all.
 * @param props - The purchase and the account.
 * @param props.purchase - The purchase.
 * @param props.userId - The signed-in account.
 * @param props.taxIncluded - Whether prices are quoted with tax included.
 * @returns The row.
 */
const PurchaseLine = React.memo(function PurchaseLine({
  purchase,
  userId,
  taxIncluded,
}: PurchaseLineProps): React.JSX.Element {
  const t = useTranslation();
  const client = useQueryClient();
  const [sending, setSending] = React.useState(false);
  // What Stripe worked out, once it has. A purchase that landed has it, and so
  // does one whose delayed payment is still clearing — Stripe holds the final
  // figure from the moment the buyer typed their address. Carrying one says
  // nothing about whether the money moved, which is why `over` is asked first.
  const charged = purchase.totalCents;
  // Online payment status controls the ended-charge check and badge.
  // Grants and enterprise purchases have no online payment status.
  const over = purchase.status !== null && OVER.has(purchase.status);
  const statusKey =
    purchase.status === null ? undefined : STATUS_LABEL[purchase.status];

  const resend = React.useCallback(async (): Promise<void> => {
    // Only offered where a payment exists, which is what `canResend` already
    // answers; this keeps the call honest for the type as well.
    if (purchase.paymentId === null) return;
    setSending(true);
    try {
      const { sent } = await paymentApi.resendConfirmation(purchase.paymentId);
      if (sent) toast.success(t('credits.purchase.resendSent'));
      else toast.error(t('credits.purchase.resendFailed'));
    } catch (err) {
      toast.error(serverMessage(err, t('credits.purchase.resendFailed')));
    } finally {
      // Whether the control is still offered is decided from the row, and the
      // row just moved. Left as it was, the next tap would be refused by the
      // server and the buyer would be told a letter that did go out did not —
      // so the button keeps waiting until the re-read row is in (inner#1374).
      await client.invalidateQueries({ queryKey: paymentHistoryKey(userId) });
      setSending(false);
    }
  }, [client, purchase.paymentId, t, userId]);

  return (
    <Row
      data-testid='purchase-row'
      main={
        <>
          {/* Whether anything was taken comes first. A purchase that ended
                can still carry a figure — Stripe works one out the moment the
                buyer gives it an address, and a bank can refuse days later —
                and printing it would name a sum nobody was charged.
                Otherwise: what the card was charged, tax included, which is
                the figure a buyer matches against a statement; or, before
                Stripe has one, the pre-tax price said plainly, which tells
                them more than nothing does. */}
          {/* Without an online listed price, the source label identifies
                grant or enterprise funding in the amount cell. */}
          <bdi>{purchase.amountCents === null
            ? creditSourceText(purchase, t)
            : over
              ? t('credits.purchase.notCharged')
              : charged !== null
                ? formatMoney(charged, purchase.currency)
                : taxIncluded
                  ? formatMoney(purchase.amountCents, purchase.currency)
                  : t('credits.purchase.beforeTax', {
                    amount: formatMoney(purchase.amountCents, purchase.currency),
                  })}</bdi>{' '}
            · <bdi>{formatLocalDay(purchase.createdAt)}</bdi>
          {statusKey === undefined ? null : (
            <Badge
              data-testid='purchase-status'
              variant='secondary'
              className='ms-2 align-middle'
            >
              {t(statusKey)}
            </Badge>
          )}
        </>
      }
      sub={
        // Where it points is a question about credits, and a purchase with no
        // lot behind it has none to point anywhere. That is the question, not
        // which states it is in: "Unassigned" on a purchase that cannot be
        // assigned — abandoned, failed, or still being paid for — reads as
        // something left to do.
        //
        // A purchase on its way out of the account, or invalidated, says where
        // it stands instead. Those four carry no designation — the database
        // refuses one — so "Unassigned" there sends the user to the assign
        // screen, which does not list them.
        //
        // Then where it points, while it still has something to point: a pack
        // spent to nothing has no credits to give a Studio, so whether it was
        // ever pointed is no longer a thing to act on. Where the money went
        // is, and this row is the only place that says it — so a spent pack
        // that kept its designation names the Studio, and one that lost it
        // (a transfer releases every pack pointed at that Studio, spent or
        // not) says it is spent, in the same words the refunds screen uses
        // for that state: one key names it, and both screens read that key.
        purchase.lifecycle === null
          ? undefined
          : purchase.lifecycle === 'invalidated' || REFUND_LIFECYCLES.has(purchase.lifecycle)
            ? t(`credits.lifecycle.${purchase.lifecycle}`)
            : purchase.designatedStudioName !== null
              ? withNames(t, 'credits.assignedTo', {
                studio: purchase.designatedStudioName,
              })
              : purchase.lifecycle === 'depleted'
                ? t('credits.lifecycle.depleted')
                : t('credits.unassignedWithNextStep')
      }
      right={
        <>
          {purchase.remainingCredits === null ? (
          // Nothing is coming to an abandoned or failed purchase, so this
          // cell stays empty rather than promising a figure.
            over ? null : (
              <span className='block text-xs text-muted-foreground'>
                {t('credits.purchase.creditsOnArrival')}
              </span>
            )
          ) : (
            <>
              <RowBalance
                data-testid='purchase-remaining'
                credits={purchase.remainingCredits}
              />
              <span className='block text-xs text-muted-foreground'>
                {t('credits.ofPurchased', {
                  amount: formatCreditAmount(purchase.creditsGranted),
                })}
              </span>
            </>
          )}
          {purchase.canResend ? (
            <Button
              data-testid='resend-confirmation'
              variant='outline'
              size='sm'
              className='mt-1'
              loading={sending}
              onClick={resend}
            >
              {t('credits.purchase.resend')}
            </Button>
          ) : null}
        </>
      }
    />
  );
});
