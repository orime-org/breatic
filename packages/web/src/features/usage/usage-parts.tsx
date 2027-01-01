// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the Studio's usage page and a Project's usage dialog have in common (inner#1045). */

import * as React from 'react';
import { USAGE_RANGES, type UsageBar, type UsageMember, type UsageRange } from '@breatic/shared';

import { Progress } from '@web/components/ui/progress';
import { Skeleton } from '@web/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@web/components/ui/tabs';
import { useTranslation } from '@web/i18n/use-translation';
import { formatCreditColumnAmount } from '@web/lib/format-credit-amount';
import { lazyPart } from '@web/lib/lazy-part';
import { NoteBadge } from '@web/ui/NoteBadge';
import { PersonName } from '@web/ui/PersonName';

/**
 * Says the chart did not load, in its place.
 * @returns The sentence.
 */
function ChartUnavailable(): React.JSX.Element {
  return <p className='text-sm text-muted-foreground'>{useTranslation()('common.partUnavailable')}</p>;
}

// Recharts is only downloaded once a usage view opens.
const LazyChart = lazyPart('usage-chart', () => import('@web/features/usage/UsageChart'), ChartUnavailable);

/** The locale key naming each range. */
export const RANGE_KEY: Record<UsageRange, string> = {
  '30d': 'usage.range30d',
  '90d': 'usage.range90d',
  all: 'usage.rangeAll',
};

/**
 * The switch between the ranges.
 * @param props - The switch.
 * @param props.value - The range picked.
 * @param props.onChange - Takes the next one.
 * @returns The switch.
 */
export const RangeSwitch = React.memo(function RangeSwitch({ value, onChange }: { value: UsageRange; onChange: (next: UsageRange) => void }): React.JSX.Element {
  const t = useTranslation();
  const change = React.useCallback((next: string): void => onChange(next as UsageRange), [onChange]);
  return (
    <Tabs value={value} onValueChange={change}>
      <TabsList>
        {USAGE_RANGES.map((range) => <TabsTrigger key={range} value={range} className='flex-none px-3'>{t(RANGE_KEY[range])}</TabsTrigger>)}
      </TabsList>
    </Tabs>
  );
});

/**
 * The chart, or that nothing was used. While another range is on its way,
 * what the last one used says nothing about it, so neither does this.
 * @param props - What to draw.
 * @param props.bars - The bars, oldest first.
 * @param props.range - The range they cover.
 * @param props.consumed - The total, which decides between the two.
 * @param props.waiting - Whether these are the last range's figures and the picked one's are on their way.
 * @param props.small - The dialog's shorter chart.
 * @returns The chart or the sentence.
 */
export const UsageOverTime = React.memo(function UsageOverTime({ bars, range, consumed, waiting, small = false }: { bars: readonly UsageBar[]; range: UsageRange; consumed: string; waiting: boolean; small?: boolean }): React.JSX.Element {
  const t = useTranslation();
  const skeleton = <Skeleton className={small ? 'h-24 w-full' : 'h-32 w-full'} />;
  if (Number(consumed) === 0) return waiting ? skeleton : <p className='text-sm text-muted-foreground'>{t('usage.nothingInRange')}</p>;
  return (
    <React.Suspense fallback={skeleton}>
      <LazyChart bars={bars} range={range} small={small} />
    </React.Suspense>
  );
});

/**
 * Who used how much, the most first, with each one's share.
 * @param props - The people.
 * @param props.members - Everyone who used credits, in order.
 * @param props.consumed - The total their shares are of.
 * @returns The table.
 */
export const UsageMembers = React.memo(function UsageMembers({ members, consumed }: { members: readonly UsageMember[]; consumed: string }): React.JSX.Element {
  const t = useTranslation();
  const total = Number(consumed);
  return (
    <table className='w-full table-fixed text-start text-sm' data-testid='usage-members'>
      <thead className='text-xs text-muted-foreground'>
        <tr>
          <th className='pb-2 font-medium'>{t('usage.colMember')}</th>
          <th className='w-40 pb-2' />
          <th className='w-28 pb-2 text-end font-medium'>{t('usage.colCredits')}</th>
        </tr>
      </thead>
      <tbody>
        {members.map((member) => (
          <tr key={member.userId} className='border-t border-border'>
            <td className='py-2.5 pe-3'>
              <PersonName name={member.name} avatarUrl={member.avatarUrl}>
                {member.former ? <NoteBadge>{t('usage.former')}</NoteBadge> : null}
              </PersonName>
            </td>
            <td><Progress value={total === 0 ? 0 : (Number(member.consumed) / total) * 100} indicatorClassName='bg-muted-foreground' /></td>
            <td className='text-end tabular-nums'>{formatCreditColumnAmount(member.consumed)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
});
