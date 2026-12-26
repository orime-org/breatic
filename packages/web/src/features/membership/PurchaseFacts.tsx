// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { cn } from '@web/lib/utils';

/**
 * What a membership confirmation states, one fact a line: its name at the
 * start of the line, its value at the end.
 * @param props - The facts.
 * @param props.children - The {@link PurchaseFact} lines.
 * @returns The list.
 */
export function PurchaseFacts({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <dl className='grid grid-cols-[auto_1fr] gap-x-6 gap-y-2' data-testid='membership-quote'>
      {children}
    </dl>
  );
}

/**
 * One fact of the purchase.
 * @param props - The fact.
 * @param props.name - What it is.
 * @param props.value - What it comes to.
 * @param props.dueToday - Whether it is the amount charged on confirming, which stands out.
 * @param props.summed - Whether the lines above add up to it, which a rule says.
 * @returns The line.
 */
export const PurchaseFact = React.memo(function PurchaseFact({
  name,
  value,
  dueToday = false,
  summed = false,
}: {
  name: string;
  value: string;
  dueToday?: boolean;
  summed?: boolean;
}): React.JSX.Element {
  return (
    <div className={cn('col-span-2 grid grid-cols-subgrid items-baseline', dueToday && 'text-base', summed && 'border-t border-border pt-2')}>
      <dt className={dueToday ? 'text-foreground' : 'text-muted-foreground'}>{name}</dt>
      <dd className='text-end font-semibold text-foreground'>{value}</dd>
    </div>
  );
});
