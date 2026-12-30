// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { fetchProjectCreditUsage, fetchProjectStorage } from '@web/data/api/usage';
import { RANGE_KEY, RangeSwitch, UsageMembers, UsageOverTime } from '@web/features/usage/usage-parts';
import { useUsageCredits } from '@web/features/usage/use-usage-credits';
import { useTranslation } from '@web/i18n/use-translation';
import { formatBytes } from '@web/lib/format-bytes';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { latestRead } from '@web/lib/latest-read';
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
  const storageQuery = useQuery({ queryKey: ['project', projectId, 'credits', 'usage', 'storage'], queryFn: () => fetchProjectStorage(projectId), staleTime: 0 });
  const storage = latestRead(storageQuery);
  const { range, setRange, shown, failed, waiting, retry } = useUsageCredits(['project', projectId, 'credits', 'usage', 'credits'], (picked) => fetchProjectCreditUsage(projectId, picked));
  return (
    <div className='flex flex-col gap-5'>
      <div className='grid grid-cols-2 gap-6 border-b border-border pb-5'>
        <div>
          <p className='text-xs text-muted-foreground'>{t('usage.projectStorage')}</p>
          {storage.failed
            ? <div className='mt-1'><LoadFailed message={t('usage.loadFailed')} onRetry={() => void storageQuery.refetch()} /></div>
            : storage.data === undefined
              ? <Skeleton className='h-7 w-24' />
              : <p className='text-xl font-bold tabular-nums'>{formatBytes(storage.data.bytes)}</p>}
        </div>
        <div>
          <p className='text-xs text-muted-foreground'>{t('usage.creditsInRange', { period: t(RANGE_KEY[shown?.range ?? range]) })}</p>
          {shown === undefined
            ? (failed ? <p className='text-xl font-bold'>—</p> : <Skeleton className='h-7 w-24' />)
            : <p className='text-xl font-bold tabular-nums' data-testid='usage-total'>{formatCreditAmount(shown.view.consumed)}</p>}
        </div>
      </div>
      <div>
        <div className='mb-3 flex justify-end'><RangeSwitch value={range} onChange={setRange} /></div>
        {failed
          ? <LoadFailed message={t('usage.loadFailed')} onRetry={retry} />
          : shown === undefined
            ? <Skeleton className='h-24 w-full' />
            : <UsageOverTime bars={shown.view.bars} range={shown.range} consumed={shown.view.consumed} waiting={waiting} small />}
      </div>
      {failed || shown === undefined || shown.view.members.length === 0 ? null : <UsageMembers members={shown.view.members} consumed={shown.view.consumed} />}
    </div>
  );
}
