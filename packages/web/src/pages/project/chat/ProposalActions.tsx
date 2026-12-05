// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Button, type ButtonProps } from '@web/components/ui/button';
import { cn } from '@web/lib/utils';

/**
 * The row a proposal card's buttons sit in, for the Canvas and the
 * Document card alike (inner#1602). 270px is the card's inner width at the
 * narrowest Agent column, so the row fills the card there and stops growing
 * as the column widens (inner#1372); its buttons share it equally. On the
 * Document card the row wraps whole buttons onto a second line when a
 * language's words do not fit side by side (inner#1646). Text led in before
 * the buttons (the Canvas card's Run total, inner#2193) sits beside them when
 * the row has room and on its own line above them when it does not; the
 * buttons stay together.
 * @param props - The buttons.
 * @param props.children - One or more {@link ProposalAction}s.
 * @param props.wrap - Whether whole buttons wrap rather than squeeze.
 * @param props.lead - Text before the buttons.
 * @returns The row.
 * @throws {never} Never.
 */
export function ProposalActions({ children, wrap = false, lead }: { children: React.ReactNode; wrap?: boolean; lead?: React.ReactNode }): React.JSX.Element {
  if (lead === undefined || lead === null) {
    return <div data-testid='proposal-actions' className={cn('flex w-full max-w-[270px] gap-2 self-center', wrap && 'flex-wrap *:min-w-max')}>{children}</div>;
  }
  return (
    <div data-testid='proposal-actions' className='flex w-full max-w-[270px] flex-wrap items-center gap-2 self-center'>
      {lead}
      <div className='flex min-w-max flex-1 gap-2'>{children}</div>
    </div>
  );
}

/**
 * One land button on a proposal card.
 * @param props - Any button props; type, variant and size are fixed.
 * @returns The button.
 * @throws {never} Never.
 */
export const ProposalAction = React.forwardRef<HTMLButtonElement, ButtonProps>(function ProposalAction(
  { className, ...props },
  ref,
): React.JSX.Element {
  return <Button ref={ref} type='button' variant='outline' size='form' className={cn('flex-1', className)} {...props} />;
});
