// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { valuesLine } from '@web/lib/values-line';
import { creditSourceText } from '@web/features/credits/credit-source-label';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isPurchased } from '@breatic/shared';
import type { CreditLotView } from '@breatic/shared';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@web/components/ui/select';
import { designateCreditLot, fetchCreditLots } from '@web/data/api/credits';
import { studiosApi } from '@web/data/api/studios';
import { SectionSkeleton } from '@web/components/SectionSkeleton';
import {
  ScrollCard,
  ListEnd,
  Notice,
  Row,
  RowBalance,
  Rows,
  Section,
  Footnote,
  SectionEmpty,
  SectionError,
  formatMoney,
} from '@web/features/credits/section-chrome';
import {
  creditLotsKey,
  invalidateAccountReads,
  invalidateAfterLedgerWrite,
} from '@web/features/credits/account-reads';
import { useCreditsPaging } from '@web/features/credits/use-credits-paging';
import { useTranslation } from '@web/i18n/use-translation';
import { formatLocalDay } from '@web/lib/format-day';
import { serverMessage } from '@web/data/api/server-message';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';

/** Whose purchases, and whether credits are charged here. */
interface AssignSectionProps {
  /** The signed-in account, for the query key. */
  userId: string | null;
  /** Whether this deployment records and deducts credits; the section exists only then. */
  charging: boolean;
}

/** The value the picker carries when a purchase points at no studio. */
const NONE = 'none';

/**
 * Point purchases at the studios that will spend them.
 *
 * Only `active` purchases are listed. One in a refund carries no designation
 * — the buyer releases it before asking, and the database keeps it released
 * for as long as it is in the flow — and a spent one has nothing left to
 * move; in neither case is there a decision to make here.
 *
 * It follows `charging`: designation is the product's own rule for which
 * studio may spend a lot, so a deployment that charges but sells nothing still
 * points its lots here.
 * @param props - The account and whether credits are charged here.
 * @param props.userId - The signed-in account, for the query key.
 * @param props.charging - Whether this deployment records and deducts credits.
 * @returns The section.
 */
export function AssignSection({
  userId,
  charging,
}: AssignSectionProps): React.JSX.Element {
  const t = useTranslation();
  const read = React.useCallback(
    (cursor: string | undefined) =>
      fetchCreditLots({
        lifecycle: 'active',
        ...(cursor === undefined ? {} : { cursor }),
      }),
    [],
  );
  const paging = useCreditsPaging<CreditLotView>({
    queryKey: creditLotsKey(userId, 'active'),
    read,
    enabled: charging && userId !== null,
  });

  // Only studios this account administers: pointing credits at a studio is an
  // admin's decision about that studio's budget, and the server refuses it
  // from anybody else. Offering the rest would be offering a rejection.
  const studios = useQuery({
    queryKey: ['studios', 'mine', userId],
    queryFn: () => studiosApi.listUserStudios(),
    enabled: charging && userId !== null,
  });
  const admins = React.useMemo(
    () =>
      (studios.data ?? []).filter((studio) => studio.myStudioRole === 'admin'),
    [studios.data],
  );

  return (
    <Section
      scrolls={false}
      title={t('credits.section.assign')}
      // The rule holds whatever the list is doing, so it stays on screen
      // for a user whose list is empty or still arriving.
      footer={
        charging ? <Footnote>{t('credits.assignNote')}</Footnote> : undefined
      }
    >
      {!charging ? (
        <Notice title={t('credits.billingOff.title')} body={t('credits.billingOff.body')} tone='info' />
      ) : paging.isPending || studios.isPending ? (
        // Both reads, because a row cannot be drawn without either. With only
        // the purchases in hand every picker is built from an empty list of
        // studios, which reads as "you no longer administer this one" on the
        // assigned rows and leaves the rest with nowhere to point.
        <SectionSkeleton />
      ) : paging.isError || studios.isError ? (
        // Either read failing leaves this section unable to do its one job:
        // without the purchases there is nothing to point, and without the
        // studios there is nowhere to point it.
        <SectionError />
      ) : paging.rows.length === 0 ? (
        <>
          <SectionEmpty message={t('credits.assignEmpty')} />
          <Notice
            title={t('credits.assignEmptyNotice.title')}
            body={t('credits.assignEmptyNotice.body')}
          />
        </>
      ) : (
        <ScrollCard scrollerRef={paging.scrollerRef}>
          <Rows>
            {paging.rows.map((lot) => (
              <AssignRow
                key={lot.id}
                lot={lot}
                studios={admins}
                userId={userId}
              />
            ))}
          </Rows>
          <ListEnd paging={paging} />
        </ScrollCard>
      )}
    </Section>
  );
}

/** One purchase, and where it may be pointed. */
interface AssignRowProps {
  /** The purchase. */
  lot: CreditLotView;
  /** The studios this account administers. */
  studios: { id: string; name: string }[];
  /** The signed-in account, for invalidating its reads. */
  userId: string | null;
}

/**
 * One purchase, with a picker for the studio that may spend it.
 * @param props - The purchase, the studios, and the account.
 * @param props.lot - The purchase.
 * @param props.studios - The studios this account administers.
 * @param props.userId - The signed-in account.
 * @returns The row.
 */
function AssignRow({
  lot,
  studios,
  userId,
}: AssignRowProps): React.JSX.Element {
  const t = useTranslation();
  const client = useQueryClient();
  const current =
    lot.designatedStudioId !== null &&
    lot.designatedStudioName !== null &&
    !studios.some((studio) => studio.id === lot.designatedStudioId)
      ? { id: lot.designatedStudioId, name: lot.designatedStudioName }
      : null;

  const designate = useMutation({
    mutationFn: (studioId: string | null) =>
      designateCreditLot(lot.id, studioId),
    onSuccess: () => {
      // The purchase changed hands, so the studio it left and the one it
      // joined both hold a different balance than a moment ago — and pointing
      // it at a studio that owed writes a repayment into the ledger.
      void invalidateAfterLedgerWrite(client, userId);
    },
    onError: (err: unknown) => {
      // The server writes a sentence for each refusal this screen can earn —
      // the purchase moved into the refund flow, or this account stopped
      // administering the studio it was pointed at — and both happen while
      // the list sits open, which is why its own copy cannot say which.
      toast.error(serverMessage(err, t('credits.designateFailed')));
      // The row offered a repoint the server turned down, so what this screen
      // holds is out of date and so is every other screen that names this
      // purchase. The ledger is not among them: nothing was written.
      void invalidateAccountReads(client, userId);
    },
  });

  /**
   * Point this purchase at the chosen studio, or take it back.
   * @param value - The studio's id, or the sentinel meaning none.
   */
  const handleChange = (value: string): void => {
    designate.mutate(value === NONE ? null : value);
  };

  // What the row leads with: a price where somebody paid one, and otherwise
  // where the credits came from — the one thing about the row a user
  // cannot work out from the rest of it.
  const lead =
    lot.paidCents === null
      ? creditSourceText(lot, t)
      : formatMoney(lot.paidCents, lot.currency ?? 'usd');

  // Where it points now, for the row that has no picker to say it. The
  // balance moved to the right column, where the other two screens keep it,
  // so this line is free to answer the question this screen is about.
  const designationLine =
    lot.designatedStudioName === null
      ? t('credits.unassigned')
      : withNames(t, 'credits.assignedTo', { studio: lot.designatedStudioName });

  // Granted credits were pointed at their holder's personal studio when they were
  // written and nothing moves them, so this row says where they may go rather
  // than offering a choice. A control every option of which would be refused
  // is worse than none: the screen already states, of the studios it leaves
  // out, that offering the rest would be offering a rejection.
  if (!isPurchased(lot.sourceKind)) {
    return (
      <Row
        main={valuesLine([lead, formatLocalDay(lot.createdAt)])}
        sub={designationLine}
        right={
          <>
            <RowBalance
              data-testid='lot-remaining'
              credits={lot.remainingCredits}
            />
            <span
              data-testid='assign-pinned'
              className='block text-xs text-muted-foreground'
            >
              {t('credits.pinnedToPersonalStudio')}
            </span>
          </>
        }
      />
    );
  }

  return (
    <Row
      main={valuesLine([lead, formatLocalDay(lot.createdAt)])}
      right={
        <>
          <RowBalance
            data-testid='lot-remaining'
            credits={lot.remainingCredits}
          />
          <Select
            value={lot.designatedStudioId ?? NONE}
            onValueChange={handleChange}
            disabled={designate.isPending}
          >
            <SelectTrigger
              className='h-7 w-auto gap-2 text-sm'
              aria-label={t('credits.designationFor', { amount: lead })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t('credits.unassigned')}</SelectItem>
              {/* Where it points now, when that is somewhere this account can no
                longer choose — after being demoted in that studio, say. The
                options answer "where may this go"; the trigger reports where
                it is, and with no item to match, Radix shows nothing at all.
                It is offered unselectable: leaving is allowed, returning is
                not. */}
              {current === null ? null : (
                <SelectItem value={current.id} disabled>
                  {current.name}
                </SelectItem>
              )}
              {studios.map((studio) => (
                <SelectItem key={studio.id} value={studio.id}>
                  {studio.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      }
    />
  );
}
