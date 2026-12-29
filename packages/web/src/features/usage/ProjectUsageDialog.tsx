// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { UsageRange } from '@breatic/shared';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { fetchProjectCreditUsage, fetchProjectStorage } from '@web/data/api/usage';
import { RANGE_KEY, RangeSwitch, UsageMembers, UsageOverTime } from '@web/features/usage/usage-parts';
import { useTranslation } from '@web/i18n/use-translation';
import { formatBytes } from '@web/lib/format-bytes';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { useLastDefined } from '@web/lib/use-last-defined';
import { withNames } from '@web/lib/slotted-text';
import { LoadFailed } from '@web/ui/LoadFailed';

/**
 * What one Project stored and consumed, and who consumed it (inner#1045),
 * opened from its card's menu and from the credits in its top bar.
 * @param props - The dialog.
 * @param props.projectId - The Project.
 * @param props.name - Its name.
 * @param props.open - Whether the dialog is open.
 * @param props.onOpenChange - Called when it opens or closes.
 * @returns The dialog.
 */
export function ProjectUsageDialog({ projectId, name, open, onOpenChange }: { projectId: string; name: string; open: boolean; onOpenChange: (open: boolean) => void }): React.JSX.Element {
  const t = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Its length follows how many people used credits, so the figures scroll under the title. */}
      <DialogContent className='grid max-h-[calc(100vh-80px)] max-w-[600px] grid-rows-[auto_minmax(0,1fr)]' aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className='break-words'>{withNames(t, 'usage.projectTitle', { name })}</DialogTitle>
        </DialogHeader>
        <ScrollArea viewportClassName='px-4 pb-4'>
          <ProjectUsageBody projectId={projectId} />
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The dialog's body, mounted while it is open, so each opening reads again and
 * starts on the last 30 days. What it reads sits under the Project's credits:
 * when those move, all of it is read again.
 * @param props - The Project.
 * @param props.projectId - The Project.
 * @returns The body.
 */
function ProjectUsageBody({ projectId }: { projectId: string }): React.JSX.Element {
  const t = useTranslation();
  const [range, setRange] = React.useState<UsageRange>('30d');
  const storage = useQuery({ queryKey: ['project', projectId, 'credits', 'usage', 'storage'], queryFn: () => fetchProjectStorage(projectId), staleTime: 0 });
  const credits = useQuery({
    queryKey: ['project', projectId, 'credits', 'usage', 'credits', range],
    // The answer carries the range it was read for: the last one stays on screen until the next arrives.
    queryFn: async () => ({ range, view: await fetchProjectCreditUsage(projectId, range) }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const { refetch: refetchStorage } = storage;
  const { refetch: refetchCredits } = credits;
  const readStorage = React.useCallback((): void => void refetchStorage(), [refetchStorage]);
  const readCredits = React.useCallback((): void => void refetchCredits(), [refetchCredits]);
  const held = useLastDefined(credits.data);
  const failed = credits.isError && !credits.isFetching;
  return (
    <div className='flex flex-col gap-5'>
      <div className='grid grid-cols-2 gap-6 border-b border-border pb-5'>
        <div>
          <p className='text-xs text-muted-foreground'>{t('usage.projectStorage')}</p>
          {storage.isError && !storage.isFetching
            ? <LoadFailed message={t('usage.loadFailed')} onRetry={readStorage} />
            : storage.data === undefined
              ? <Skeleton className='h-7 w-24' />
              : <p className='text-xl font-bold tabular-nums'>{formatBytes(storage.data.bytes)}</p>}
        </div>
        <div>
          <p className='text-xs text-muted-foreground'>{t('usage.creditsInRange', { period: t(RANGE_KEY[held?.range ?? range]) })}</p>
          {held === undefined
            ? (failed ? <p className='text-xl font-bold'>—</p> : <Skeleton className='h-7 w-24' />)
            : <p className='text-xl font-bold tabular-nums' data-testid='usage-total'>{formatCreditAmount(held.view.consumed)}</p>}
        </div>
      </div>
      <div>
        <div className='mb-3 flex justify-end'><RangeSwitch value={range} onChange={setRange} /></div>
        {failed
          ? <LoadFailed message={t('usage.loadFailed')} onRetry={readCredits} />
          : held === undefined
            ? <Skeleton className='h-24 w-full' />
            : <UsageOverTime bars={held.view.bars} range={held.range} consumed={held.view.consumed} waiting={credits.isPlaceholderData} small />}
      </div>
      {failed || held === undefined || held.view.members.length === 0 ? null : <UsageMembers members={held.view.members} consumed={held.view.consumed} />}
    </div>
  );
}
