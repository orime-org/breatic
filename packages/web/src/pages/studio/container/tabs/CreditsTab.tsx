// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';

import { getLocale, parseCreditDecimal, serializeCreditMicro } from '@breatic/shared';

import type { CreditDecimal, StudioCreditsView, StudioLedgerView, StudioLotView } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { Skeleton } from '@web/components/ui/skeleton';
import { fetchLedgerFilters, fetchStudioCredits, fetchStudioLedger } from '@web/data/api/credits';
import { formatCreditAmount, formatCreditColumnAmount } from '@web/lib/format-credit-amount';
import { formatLocalDay } from '@web/lib/format-day';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useScrolledToEnd } from '@web/lib/use-scrolled-to-end';
import { STUDIO_CREDITS_ROOT } from '@web/features/credits/account-reads';
import { creditSourceText } from '@web/features/credits/credit-source-label';
import { MEMBERSHIP_PANEL_PARAM } from '@web/features/membership/membership-query';
import { studioTabPath } from '@web/pages/studio/container/studio-tabs';
import { SpendCapsSection } from '@web/pages/studio/container/tabs/SpendCapsSection';
import { TabCard } from '@web/pages/studio/container/tabs/TabCard';
import { LoadFailed } from '@web/ui/LoadFailed';
import { CutName, PersonName } from '@web/ui/PersonName';

/** What an answer that leaves a figure out stands for. */
const ZERO = '0.000000' as CreditDecimal;

/** The filter entry that narrows nothing. */
const ALL = 'all';

/**
 * An amount with its sign turned: the ledger records what left as negative.
 * @param value - The amount.
 * @returns It, the other way round.
 */
function negated(value: CreditDecimal): CreditDecimal {
  return serializeCreditMicro(-parseCreditDecimal(value));
}

/**
 * The Credits tab, the admin's alone (inner#1680): what this studio can spend,
 * the packs it comes from, its spend limits, and what the credits went on. The
 * balance and the ledger are read apart, so narrowing the ledger leaves the
 * balance as it is.
 * @param props - The studio being viewed.
 * @param props.slug - The studio being viewed.
 * @param props.scroller - The element around the page's `ScrollArea`, whose end loads the ledger's next page.
 * @returns The Credits tab content.
 */
export function CreditsTab({ slug, scroller }: { slug: string; scroller: HTMLElement | null }): React.JSX.Element {
  const t = useTranslation();
  const [projectId, setProjectId] = React.useState(ALL);
  const [actorId, setActorId] = React.useState(ALL);
  const balance = useQuery({ queryKey: [...STUDIO_CREDITS_ROOT, slug, 'balance'], queryFn: () => fetchStudioCredits(slug), staleTime: 0 });
  const ledger = useInfiniteQuery({
    queryKey: [...STUDIO_CREDITS_ROOT, slug, 'ledger', { projectId, actorId }],
    queryFn: ({ pageParam }: { pageParam: string | undefined }) => fetchStudioLedger(slug, {
      cursor: pageParam,
      projectId: projectId === ALL ? undefined : projectId,
      actorId: actorId === ALL ? undefined : actorId,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const { refetch: refetchBalance } = balance;
  const { fetchNextPage, refetch: refetchLedger, hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, isPlaceholderData } = ledger;
  const loadMore = React.useCallback((): void => void fetchNextPage(), [fetchNextPage]);
  const readBalance = React.useCallback((): void => void refetchBalance(), [refetchBalance]);
  const readLedger = React.useCallback((): void => void refetchLedger(), [refetchLedger]);

  const balanceFailed = balance.isError && !balance.isFetching;
  // A further page that failed says so under the lines instead.
  const ledgerFailed = ledger.isError && !isFetchNextPageError && !isFetching;
  const entries = React.useMemo(() => ledger.data?.pages.flatMap((page) => page.items) ?? [], [ledger.data]);
  const { scrollerRef, sentinelRef } = useScrolledToEnd({
    enabled: hasNextPage && !isFetching && !ledgerFailed,
    onReachEnd: loadMore,
    itemCount: entries.length,
    // A page that did not arrive waits for the button or a scroll toward the end.
    failed: isFetchNextPageError,
  });
  React.useEffect(() => scrollerRef(scroller), [scrollerRef, scroller]);

  const balanceError = <LoadFailed message={t('studio.container.credits.loadError')} onRetry={readBalance} />;
  const head = balance.data;
  if (head === undefined) {
    return (
      <div className='mx-auto flex max-w-3xl flex-col gap-6'>
        {balanceFailed ? balanceError : <><Skeleton className='h-16 w-60' /><Skeleton className='h-40 w-full' /><Skeleton className='h-72 w-full' /></>}
      </div>
    );
  }

  const charging = head.charging !== false;
  return (
    <div className='mx-auto flex max-w-3xl flex-col gap-6'>
      {charging ? (
        <>
          {balanceFailed ? balanceError : <><Balance slug={slug} head={head} /><Packs lots={head.lots} /></>}
          <SpendCapsSection slug={slug} />
        </>
      ) : <p className='text-sm text-muted-foreground'>{t('studio.container.credits.notCharging')}</p>}
      <TabCard
        title={t('studio.container.credits.activityTitle')}
        action={<LedgerFilters slug={slug} projectId={projectId} actorId={actorId} onProject={setProjectId} onActor={setActorId} />}
      >
        {ledgerFailed ? <LoadFailed message={t('studio.container.credits.activityLoadError')} onRetry={readLedger} />
          : entries.length > 0 ? <Ledger entries={entries} charging={charging} />
            // Nothing in hand yet for what is picked, which is not the same as nothing there.
            : ledger.isPending || isPlaceholderData ? <Skeleton className='h-40 w-full' data-testid='studio-ledger-loading' />
              : (
                <p className='text-sm text-muted-foreground'>
                  {t(projectId === ALL && actorId === ALL ? 'studio.container.credits.activityEmpty' : 'studio.container.credits.activityNoMatch')}
                </p>
              )}
        <div ref={sentinelRef} aria-hidden='true' />
        {ledgerFailed || entries.length === 0 ? null : (
          <div className='flex items-center justify-center gap-3 pt-3 text-xs text-muted-foreground'>
            {isFetchNextPageError && !isFetchingNextPage ? (
              <span role='status' data-testid='studio-ledger-page-error' className='flex items-center gap-3'>
                {t('studio.container.credits.activityPageError')}
                <Button size='compact' variant='outline' onClick={loadMore}>{t('pageLoadError.retry')}</Button>
              </span>
            ) : hasNextPage || isPlaceholderData
              ? (isFetchingNextPage ? <Loader2 className='h-3.5 w-3.5 animate-spin' aria-hidden='true' /> : null)
              : <span data-testid='studio-ledger-end'>{t('studio.container.credits.activityEnd')}</span>}
          </div>
        )}
      </TabCard>
    </div>
  );
}

/**
 * What the studio can spend, what the last 30 days used, and what stands in the way.
 * @param props - The figures.
 * @param props.slug - The studio.
 * @param props.head - What the studio has.
 * @returns The head of the page.
 */
const Balance = React.memo(function Balance({ slug, head }: { slug: string; head: StudioCreditsView }): React.JSX.Element {
  const t = useTranslation();
  const spendable = head.spendable ?? ZERO;
  // What running tasks hold (inner#1611) is taken off: the figure a run is admitted against.
  const available = head.available ?? spendable;
  const owed = parseCreditDecimal(head.debt ?? ZERO) > 0n;
  // What the holds take from the balance: never more than is left, and nothing from a studio that owes.
  const held = parseCreditDecimal(spendable) - parseCreditDecimal(available);
  // Zero alone cannot tell "never assigned" from "all spent", and credits that
  // are only held come back or are charged: each reads differently.
  const notice = owed ? 'debtPrompt' : parseCreditDecimal(available) > 0n || held > 0n ? null : (head.lots ?? []).length > 0 ? 'depletedPrompt' : 'nonePrompt';
  return (
    <>
      <div className='flex items-end justify-between gap-8'>
        <div>
          <p className='text-xs text-muted-foreground'>{t('studio.container.credits.spendableLabel')}</p>
          <p data-testid='studio-spendable' className='text-3xl font-extrabold tracking-tight tabular-nums'>
            <span className={cn(parseCreditDecimal(available) < 0n && 'text-status-error')}>{formatCreditAmount(available)}</span>
            <small className='ms-1 text-sm font-medium text-muted-foreground'>{t('studio.container.credits.unit')}</small>
          </p>
          {held > 0n ? (
            <p data-testid='studio-held' className='mt-1 text-xs text-muted-foreground'>
              {t('studio.container.credits.heldLine', { remaining: formatCreditAmount(spendable), held: formatCreditAmount(serializeCreditMicro(held)) })}
            </p>
          ) : null}
        </div>
        <div className='text-end'>
          <p className='text-xs text-muted-foreground'>{t('studio.container.credits.last30Days')}</p>
          <p data-testid='studio-last-30-days' className='text-base font-semibold tabular-nums'>{formatCreditAmount(head.consumedLast30Days ?? ZERO)}</p>
          <Link to={studioTabPath(slug, 'usage')} className='mt-1 inline-block text-xs text-foreground-secondary underline underline-offset-2 hover:text-foreground'>
            {t('studio.container.credits.seeUsage')}
          </Link>
        </div>
      </div>
      {notice === null ? null : (
        <div data-testid='studio-credits-notice' className='flex items-center justify-between gap-4 rounded-content-md border border-status-warning-border bg-status-warning-bg px-3 py-2.5 text-sm'>
          <span>{t(`studio.container.credits.${notice}`, { amount: formatCreditAmount(head.debt ?? ZERO) })}</span>
          <Button asChild variant='outline' className='shrink-0'><Link replace to={`?${MEMBERSHIP_PANEL_PARAM}=credits`}>{t('studio.container.credits.assign')}</Link></Button>
        </div>
      )}
    </>
  );
});

/** Stands for "no packs" without a new array each time. */
const NO_LOTS: readonly StudioLotView[] = [];

/**
 * The packs assigned to this studio, the used-up ones folded away.
 * @param props - The packs.
 * @param props.lots - Every pack, newest first.
 * @returns The card.
 */
const Packs = React.memo(function Packs({ lots = NO_LOTS }: { lots: readonly StudioLotView[] | undefined }): React.JSX.Element {
  const t = useTranslation();
  const [unfolded, setUnfolded] = React.useState(false);
  const live = lots.filter((lot) => parseCreditDecimal(lot.remainingCredits) > 0n);
  const used = lots.filter((lot) => parseCreditDecimal(lot.remainingCredits) <= 0n);
  if (lots.length === 0) {
    return <TabCard testId='studio-packs' title={t('studio.container.credits.lotsTitle')}><p className='text-sm text-muted-foreground'>{t('studio.container.credits.lotsEmpty')}</p></TabCard>;
  }
  return (
    <TabCard testId='studio-packs' title={t('studio.container.credits.lotsTitle')}>
      <table className='w-full table-fixed text-start text-sm'>
        <thead className='text-xs text-muted-foreground'>
          <tr>
            <th className='pb-2 font-medium'>{t('studio.container.credits.colSource')}</th>
            <th className='pb-2 font-medium'>{t('studio.container.credits.colOwner')}</th>
            <th className='w-28 pb-2 font-medium'>{t('studio.container.credits.colDate')}</th>
            <th className='w-32 pb-2 text-end font-medium'>{t('studio.container.credits.colTotal')}</th>
            <th className='w-32 pb-2 text-end font-medium'>{t('studio.container.credits.colRemaining')}</th>
          </tr>
        </thead>
        <tbody>
          {(unfolded ? [...live, ...used] : live).map((lot) => (
            <tr key={lot.id} data-testid={`studio-lot-${lot.id}`} className='border-t border-border'>
              <td className='py-2.5 pe-3'>{lot.sourceKind === undefined ? '—' : creditSourceText({ ...lot, sourceKind: lot.sourceKind }, t)}</td>
              <td className='pe-3 text-muted-foreground'><PersonName name={lot.buyerName} avatarUrl={lot.buyerAvatarUrl} /></td>
              <td className='tabular-nums text-muted-foreground'>{formatLocalDay(lot.createdAt)}</td>
              <td className='text-end tabular-nums text-muted-foreground'>{formatCreditColumnAmount(lot.purchasedCredits)}</td>
              <td className='text-end font-semibold tabular-nums'>{formatCreditColumnAmount(lot.remainingCredits)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {live.length === 0 && !unfolded ? <p className='border-t border-border pt-2.5 text-sm text-muted-foreground'>{t('studio.container.credits.lotsNoneLeft')}</p> : null}
      {used.length === 0 ? null : (
        <Button variant={null} size={null} className='mt-2 text-xs font-normal text-muted-foreground hover-enabled:text-foreground' onClick={() => setUnfolded(!unfolded)}>
          {unfolded ? t('studio.container.credits.lotsHideUsed') : t('studio.container.credits.lotsShowUsed', { count: used.length })}
        </Button>
      )}
    </TabCard>
  );
});

/**
 * The two filters over the ledger, which narrow it together. Opening one whose
 * list could not be read reads it again.
 * @param props - What is picked.
 * @param props.slug - The studio.
 * @param props.projectId - The Project picked, or all.
 * @param props.actorId - The person picked, or all.
 * @param props.onProject - Takes the next Project.
 * @param props.onActor - Takes the next person.
 * @returns The filters.
 */
const LedgerFilters = React.memo(function LedgerFilters({ slug, projectId, actorId, onProject, onActor }: { slug: string; projectId: string; actorId: string; onProject: (next: string) => void; onActor: (next: string) => void }): React.JSX.Element {
  const t = useTranslation();
  const { data, isError, refetch } = useQuery({ queryKey: [...STUDIO_CREDITS_ROOT, slug, 'filters'], queryFn: () => fetchLedgerFilters(slug), staleTime: 0 });
  const locale = getLocale();
  const projects = React.useMemo(() => [...data?.projects ?? []].sort((a, b) => a.name.localeCompare(b.name, locale)), [data, locale]);
  const members = React.useMemo(() => [...data?.members ?? []].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', locale)), [data, locale]);
  const readAgain = React.useCallback((open: boolean): void => {
    if (open && isError) void refetch();
  }, [isError, refetch]);
  const missing = data !== undefined ? null : (
    <p className='px-2 py-1.5 text-sm text-muted-foreground'>{t(isError ? 'studio.container.credits.filterLoadError' : 'common.loading')}</p>
  );
  return (
    <>
      <Select value={projectId} onValueChange={onProject} onOpenChange={readAgain}>
        <SelectTrigger aria-label={t('studio.container.credits.colProject')} className='w-40'><SelectValue /></SelectTrigger>
        <SelectContent className='max-w-72'>
          <SelectItem value={ALL}>{t('studio.container.credits.allProjects')}</SelectItem>
          {missing}
          {projects.map((project) => <SelectItem key={project.id} value={project.id}><bdi>{project.name}</bdi></SelectItem>)}
        </SelectContent>
      </Select>
      <Select value={actorId} onValueChange={onActor} onOpenChange={readAgain}>
        <SelectTrigger aria-label={t('studio.container.credits.spendCap.colMember')} className='w-40'><SelectValue /></SelectTrigger>
        <SelectContent className='max-w-72'>
          <SelectItem value={ALL}>{t('studio.container.credits.allMembers')}</SelectItem>
          {missing}
          {members.map((member) => <SelectItem key={member.userId} value={member.userId}><bdi>{member.name ?? '—'}</bdi></SelectItem>)}
        </SelectContent>
      </Select>
    </>
  );
});

/**
 * The ledger's lines under the user's own days, newest first.
 * @param props - The lines.
 * @param props.entries - What has been read so far.
 * @param props.charging - Whether this deployment charges credits.
 * @returns The table.
 */
const Ledger = React.memo(function Ledger({ entries, charging }: { entries: readonly StudioLedgerView[]; charging: boolean }): React.JSX.Element {
  const t = useTranslation();
  const days = React.useMemo(() => {
    const out: { day: string; at: string; lines: StudioLedgerView[] }[] = [];
    for (const entry of entries) {
      const day = formatLocalDay(entry.createdAt);
      const last = out.at(-1);
      if (last?.day === day) last.lines.push(entry);
      else out.push({ day, at: entry.createdAt, lines: [entry] });
    }
    return out;
  }, [entries]);
  return (
    <table className='w-full table-fixed text-start text-sm'>
      <thead className='text-xs text-muted-foreground'>
        <tr>
          <th className='w-20 pb-2 font-medium'>{t('studio.container.credits.colTime')}</th>
          <th className='w-36 pb-2 font-medium'>{t('studio.container.credits.colWho')}</th>
          <th className='pb-2 font-medium'>{t('studio.container.credits.colProject')}</th>
          <th className='pb-2 font-medium'>{t('studio.container.credits.colWhat')}</th>
          <th className='w-28 pb-2 text-end font-medium'>{t('studio.container.credits.colAmount')}</th>
        </tr>
      </thead>
      {days.map(({ day, at, lines }) => (
        <tbody key={day}>
          <tr data-testid='studio-ledger-day' className='border-t border-border'>
            <th colSpan={5} className='bg-muted/40 px-2 py-1.5 text-xs font-medium text-muted-foreground'>{dayTitle(at)}</th>
          </tr>
          {lines.map((entry) => <LedgerRow key={entry.id} entry={entry} charging={charging} />)}
        </tbody>
      ))}
    </table>
  );
});

/**
 * A day as its lines are headed, with the year when it is not this one.
 * @param at - A moment in it.
 * @returns The words.
 */
function dayTitle(at: string): string {
  const day = new Date(at);
  return day.toLocaleDateString(getLocale(), {
    ...(day.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  });
}

/**
 * One line: when, who, in which Project, what was done and what it used. What
 * went into debt, or was used without being charged, says so underneath.
 * A repayment used nothing and happened in no Project: it says what it was.
 * @param props - The line.
 * @param props.entry - What happened.
 * @param props.charging - Whether this deployment charges credits; where it does not, no line was charged and none says so.
 * @returns The table row.
 */
const LedgerRow = React.memo(function LedgerRow({ entry, charging }: { entry: StudioLedgerView; charging: boolean }): React.JSX.Element {
  const t = useTranslation();
  const repayment = entry.kind === 'debt_repayment';
  const note = !charging || repayment || entry.charged === entry.consumed
    ? null
    : parseCreditDecimal(entry.owed) !== 0n
      ? t('studio.container.credits.noteOwed', { amount: formatCreditAmount(negated(entry.owed)) })
      : t('studio.container.credits.noteUncharged');
  return (
    <tr data-testid={`studio-ledger-${entry.id}`} className='border-t border-border'>
      <td className='py-2 tabular-nums text-muted-foreground'>{new Date(entry.createdAt).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })}</td>
      <td className='pe-3'><PersonName name={entry.actorName} avatarUrl={entry.actorAvatarUrl} /></td>
      {repayment ? (
        <td colSpan={2} className='py-2 pe-3'>
          <span className='block'>{t('studio.container.credits.eventRepayment')}</span>
          <span className='block text-xs text-muted-foreground'>{t('studio.container.credits.spendCap.amount', { amount: formatCreditAmount(negated(entry.charged)) })}</span>
        </td>
      ) : (
        <>
          <td className='pe-3 text-muted-foreground'><span className='flex min-w-0'><CutName name={entry.projectName ?? '—'} /></span></td>
          <td className='py-2 pe-3'>
            {/* Work we have no word for is named by its model, and by "other" only without one. */}
            <span className='block break-words'>{entry.activity === null && entry.modelName !== null ? entry.modelName : t(`studio.container.credits.activity.${entry.activity ?? 'other'}`)}</span>
            {entry.activity === null || entry.modelName === null ? null : <span className='block break-words text-xs text-muted-foreground'>{entry.modelName}</span>}
          </td>
        </>
      )}
      <td className='py-2 text-end tabular-nums'>
        {repayment ? '—' : formatCreditColumnAmount(negated(entry.consumed))}
        {note === null ? null : <span data-testid='studio-ledger-note' className='block text-2xs text-muted-foreground'>{note}</span>}
      </td>
    </tr>
  );
});
