// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getLocale, type StudioCreditUsageView, type StudioStorageView, type UsageRange } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Skeleton } from '@web/components/ui/skeleton';
import { fetchStudioCreditUsage, fetchStudioStorage } from '@web/data/api/usage';
import { RANGE_KEY, RangeSwitch, UsageMembers, UsageOverTime } from '@web/features/usage/usage-parts';
import { useTranslation } from '@web/i18n/use-translation';
import { formatBytes } from '@web/lib/format-bytes';
import { formatCreditAmount, formatCreditColumnAmount } from '@web/lib/format-credit-amount';
import { useLastDefined } from '@web/lib/use-last-defined';
import { cn } from '@web/lib/utils';
import { ArchivedBadge } from '@web/pages/studio/shared/badges';
import { TabCard } from '@web/pages/studio/container/tabs/TabCard';
import { LoadFailed } from '@web/ui/LoadFailed';
import { CutName } from '@web/ui/PersonName';

/**
 * The Usage tab, the admin's alone (inner#1045): what this Studio stores, and
 * which credits it consumed over a range, by Project and by person. The two
 * are read apart, so picking a range leaves the storage as it is.
 * @param props - The studio being viewed.
 * @param props.slug - The studio being viewed.
 * @returns The Usage tab content.
 */
export function UsageTab({ slug }: { slug: string }): React.JSX.Element {
  const t = useTranslation();
  const [range, setRange] = React.useState<UsageRange>('30d');
  const storage = useQuery({ queryKey: ['studio-usage', slug, 'storage'], queryFn: () => fetchStudioStorage(slug), staleTime: 0 });
  const credits = useQuery({
    queryKey: ['studio-usage', slug, 'credits', range],
    // The answer carries the range it was read for: the last one stays on screen until the next arrives.
    queryFn: async () => ({ range, view: await fetchStudioCreditUsage(slug, range) }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  // Another range that could not be read: the tables keep what was read, under the range it is of.
  const held = useLastDefined(credits.data);
  const storageFailed = storage.isError && !storage.isFetching;
  const creditsFailed = credits.isError && !credits.isFetching;
  return (
    <div className='mx-auto flex max-w-3xl flex-col gap-6'>
      <TabCard title={t('usage.storageTitle')} testId='usage-storage'>
        {storageFailed
          ? <LoadFailed message={t('usage.loadFailed')} onRetry={() => void storage.refetch()} />
          : storage.data === undefined ? <Skeleton className='h-20 w-full' /> : <Storage storage={storage.data} />}
      </TabCard>
      <TabCard title={t('usage.creditsTitle')} action={<RangeSwitch value={range} onChange={setRange} />}>
        {creditsFailed
          ? <LoadFailed message={t('usage.loadFailed')} onRetry={() => void credits.refetch()} />
          : held === undefined ? <Skeleton className='h-44 w-full' /> : (
            <>
              {Number(held.view.consumed) === 0 ? null : (
                <div className='mb-4 flex items-baseline gap-2'>
                  <span className='text-3xl font-extrabold tracking-tight tabular-nums' data-testid='usage-total'>{formatCreditAmount(held.view.consumed)}</span>
                  <span className='text-sm text-muted-foreground'>{t('studio.container.credits.unit')}</span>
                </div>
              )}
              <UsageOverTime bars={held.view.bars} range={held.range} consumed={held.view.consumed} waiting={credits.isPlaceholderData} />
            </>
          )}
      </TabCard>
      {/* The credits name the Projects; credits that could not be read say so above. Storage that could not be read is not shown from an earlier read either. */}
      {held !== undefined
        ? (
          <ProjectsCard
            storage={storageFailed ? undefined : storage.data}
            projects={held.view.projects}
            unassigned={held.view.unassigned}
            range={held.range}
            waiting={storage.isPending || (credits.isPlaceholderData && !storageFailed)}
          />
        )
        : creditsFailed ? null : <Skeleton className='h-72 w-full' />}
      {held === undefined || held.view.members.length === 0 ? null : (
        <TabCard title={t('usage.byMember')} note={t(RANGE_KEY[held.range])}>
          <UsageMembers members={held.view.members} consumed={held.view.consumed} />
        </TabCard>
      )}
    </div>
  );
}

/**
 * What this Studio stores, and where the whole account stands against its limit.
 * @param props - The figures.
 * @param props.storage - This Studio's bytes, the account's, and the account's limit.
 * @returns The figures.
 */
const Storage = React.memo(function Storage({ storage }: { storage: StudioStorageView }): React.JSX.Element {
  const t = useTranslation();
  const { studioBytes, accountBytes, limitBytes } = storage;
  /**
   * A part of the limit as a bar's width.
   * @param bytes - The part.
   * @returns The style.
   */
  const share = (bytes: number): React.CSSProperties => ({ width: `${limitBytes === null || limitBytes === 0 ? 0 : Math.min(100, (bytes / limitBytes) * 100)}%` });
  const over = limitBytes !== null && accountBytes >= limitBytes;
  return (
    <>
      <div className='flex items-baseline gap-2'>
        <span className='text-3xl font-extrabold tracking-tight tabular-nums'>{formatBytes(studioBytes)}</span>
        <span className='text-sm text-muted-foreground'>{t('usage.studioStorage')}</span>
      </div>
      <div className='mt-4 flex justify-between text-xs'>
        <span className='text-muted-foreground'>{t('usage.accountStorage')}</span>
        <span className={cn('tabular-nums', over && 'text-status-error')}>
          {limitBytes === null
            ? t('membership.quotaUnlimited', { used: formatBytes(accountBytes) })
            : t('membership.quotaValue', { used: formatBytes(accountBytes), limit: formatBytes(limitBytes) })}
        </span>
      </div>
      {limitBytes === null ? null : (
        <>
          <div className='mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted' data-testid='usage-storage-bar'>
            <div className={over ? 'bg-status-error' : 'bg-muted-foreground'} style={share(studioBytes)} />
            <div className={over ? 'bg-status-error' : 'bg-muted-foreground/40'} style={share(accountBytes - studioBytes)} />
          </div>
          <div className='mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground'>
            <span className='flex items-center gap-1.5'><i className='size-2 rounded-full bg-muted-foreground' />{t('usage.thisStudio')}</span>
            <span className='flex items-center gap-1.5'><i className='size-2 rounded-full bg-muted-foreground/40' />{t('usage.otherStudios')}</span>
          </div>
        </>
      )}
    </>
  );
});

/** What the project table is sorted by, and which way. */
interface Sort {
  by: 'bytes' | 'consumed';
  descending: boolean;
}

/** The two columns the table sorts by, with their names. */
const COLUMNS = [['bytes', 'usage.colStorage'], ['consumed', 'usage.colCredits']] as const;

/**
 * Each Project's storage and credits, and what belongs to none.
 * @param props - The rows.
 * @param props.storage - What is stored, undefined while it is not read; a Project it leaves out stores nothing.
 * @param props.projects - What every Project consumed, archived ones included.
 * @param props.unassigned - What was consumed outside any Project.
 * @param props.range - The range the credits are of.
 * @param props.waiting - Whether the picked range's credits or the storage are still on their way.
 * @returns The card.
 */
const ProjectsCard = React.memo(function ProjectsCard({ storage, projects, unassigned, range, waiting }: Pick<StudioCreditUsageView, 'projects' | 'unassigned'> & { storage: StudioStorageView | undefined; range: UsageRange; waiting: boolean }): React.JSX.Element {
  const t = useTranslation();
  const [sort, setSort] = React.useState<Sort>({ by: 'consumed', descending: true });
  const locale = getLocale();
  const stored = React.useMemo(() => new Map(storage?.projects.map(({ id, bytes }) => [id, bytes])), [storage]);
  const rows = React.useMemo(
    () => projects.map((project) => ({ ...project, bytes: stored.get(project.id) ?? 0 })).sort((a, b) => (Number(a[sort.by]) - Number(b[sort.by])) * (sort.descending ? -1 : 1) || a.name.localeCompare(b.name, locale)),
    [projects, stored, sort, locale],
  );
  if (projects.length === 0 && Number(unassigned) === 0 && (storage === undefined ? waiting : storage.unassignedBytes === 0)) {
    return <TabCard title={t('usage.byProject')}>{waiting ? <Skeleton className='h-5 w-60' /> : <p className='text-sm text-muted-foreground'>{t('usage.empty')}</p>}</TabCard>;
  }
  const Arrow = sort.descending ? ArrowDown : ArrowUp;
  return (
    <TabCard title={t('usage.byProject')} note={t('usage.byProjectNote', { period: t(RANGE_KEY[range]) })}>
      <table className='w-full table-fixed text-start text-sm' data-testid='usage-projects'>
        <thead className='text-xs text-muted-foreground'>
          <tr>
            <th className='pb-2 font-medium'>{t('usage.colProject')}</th>
            {COLUMNS.map(([by, label]) => (
              <th key={by} className='w-36 pb-2 text-end font-medium' aria-sort={sort.by !== by ? undefined : sort.descending ? 'descending' : 'ascending'}>
                <Button
                  variant={null}
                  size={null}
                  className={cn('inline-flex items-center gap-1 font-medium hover-enabled:text-foreground', sort.by === by && 'text-foreground')}
                  onClick={() => setSort({ by, descending: sort.by === by ? !sort.descending : true })}
                >
                  {sort.by === by ? <Arrow className='h-3 w-3' /> : null}
                  {t(label)}
                </Button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((project) => (
            <tr key={project.id} className='border-t border-border'>
              <td className='py-2.5 pe-3'>
                <span className='flex min-w-0 items-center gap-2'>
                  <Link to={`/project/${project.slug}-${project.id}`} className='flex min-w-0 hover:underline'><CutName name={project.name} /></Link>
                  {project.archived ? <span className='shrink-0'><ArchivedBadge /></span> : null}
                </span>
              </td>
              <td className='text-end tabular-nums'>{storage === undefined ? '—' : formatBytes(project.bytes)}</td>
              <td className='text-end tabular-nums'>{formatCreditColumnAmount(project.consumed)}</td>
            </tr>
          ))}
          <tr className='border-t border-border text-muted-foreground'>
            <td className='py-2.5 pe-3'>{t('usage.noProject')}</td>
            <td className='text-end tabular-nums'>{storage === undefined ? '—' : formatBytes(storage.unassignedBytes)}</td>
            <td className='text-end tabular-nums'>{formatCreditColumnAmount(unassigned)}</td>
          </tr>
        </tbody>
      </table>
      <p className='mt-3 text-xs text-muted-foreground'>{t('usage.sharedFilesNote')}</p>
    </TabCard>
  );
});
