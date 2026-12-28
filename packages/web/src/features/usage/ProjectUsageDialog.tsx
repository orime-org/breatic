// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { UsageRange } from '@breatic/shared';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { fetchProjectUsage } from '@web/data/api/usage';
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
 * starts on the last 30 days. Its key sits under the Project's credits: when
 * those move, both are read again.
 * @param props - The Project.
 * @param props.projectId - The Project.
 * @returns The body.
 */
function ProjectUsageBody({ projectId }: { projectId: string }): React.JSX.Element {
  const t = useTranslation();
  const [range, setRange] = React.useState<UsageRange>('30d');
  const query = useQuery({
    queryKey: ['project', projectId, 'credits', 'usage', range],
    // The answer carries the range it was read for: the last one stays on screen until the next arrives.
    queryFn: async () => ({ range, view: await fetchProjectUsage(projectId, range) }),
    placeholderData: keepPreviousData,
    staleTime: 0,
    // Every answer carries the storage too. Kept, a range picked again would put back an older one.
    gcTime: 0,
  });
  const { refetch } = query;
  const retry = React.useCallback((): void => void refetch(), [refetch]);
  const held = useLastDefined(query.data);
  // Another range that could not be read: the storage and the switch stay.
  const failed = query.isError && query.data === undefined ? <LoadFailed message={t('usage.loadFailed')} onRetry={retry} /> : null;
  if (held === undefined) return failed ?? <Skeleton className='h-72 w-full' />;
  const { view, range: shown } = held;
  return (
    <div className='flex flex-col gap-5'>
      <div className='grid grid-cols-2 gap-6 border-b border-border pb-5'>
        <div>
          <p className='text-xs text-muted-foreground'>{t('usage.projectStorage')}</p>
          <p className='text-xl font-bold tabular-nums'>{formatBytes(view.storageBytes)}</p>
        </div>
        <div>
          <p className='text-xs text-muted-foreground'>{t('usage.creditsInRange', { period: t(RANGE_KEY[shown]) })}</p>
          <p className='text-xl font-bold tabular-nums' data-testid='usage-total'>{formatCreditAmount(view.credits.consumed)}</p>
        </div>
      </div>
      <div>
        <div className='mb-3 flex justify-end'><RangeSwitch value={range} onChange={setRange} /></div>
        {failed ?? <UsageOverTime bars={view.credits.bars} range={shown} consumed={view.credits.consumed} small />}
      </div>
      {failed !== null || view.members.length === 0 ? null : <UsageMembers members={view.members} consumed={view.credits.consumed} />}
    </div>
  );
}
