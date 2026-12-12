// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Button, type ButtonProps } from '@web/components/ui/button';
import { cn } from '@web/lib/utils';

/**
 * The row a proposal card's buttons sit in, for the Canvas and the
 * Document card alike (inner#1602). 270px is the card's inner width at the
 * narrowest Agent column, so the row fills the card there and stops growing
 * as the column widens (inner#1372). Without lead text its buttons share it
 * equally; on the Document card the row wraps whole buttons onto a second
 * line when a language's words do not fit side by side (inner#1646). Text led
 * in before the buttons (the Canvas card's Run total, inner#2193) sits at the
 * left with the buttons at the right, both as wide as the wider label, and
 * takes a line of its own above them when the row has no room; the buttons
 * keep one size however long the text is.
 * @param props - The buttons.
 * @param props.children - One or more {@link ProposalAction}s.
 * @param props.wrap - Whether whole buttons wrap rather than squeeze.
 * @param props.lead - Text before the buttons.
 * @param ref - The row, which a menu a button opens is placed against.
 * @returns The row.
 * @throws {never} Never.
 */
export const ProposalActions = React.forwardRef<HTMLDivElement, { children: React.ReactNode; wrap?: boolean; lead?: React.ReactNode }>(function ProposalActions(
  { children, wrap = false, lead },
  ref,
): React.JSX.Element {
  if (lead === undefined || lead === null) {
    return <div ref={ref} data-testid='proposal-actions' className={cn('flex w-full max-w-[270px] gap-2 self-center', wrap && 'flex-wrap *:min-w-max')}>{children}</div>;
  }
  return (
    <div ref={ref} data-testid='proposal-actions' className='flex w-full max-w-[270px] flex-wrap items-center justify-end gap-2 self-center'>
      <div className='mr-auto'>{lead}</div>
      <div className='grid grid-cols-2 gap-2'>{children}</div>
    </div>
  );
});

/**
 * One land button on a proposal card: the one that runs, and spends credits, filled; any other outline.
 * @param props - Any button props, and whether it is the one that runs; type, variant and size are fixed.
 * @returns The button.
 * @throws {never} Never.
 */
export const ProposalAction = React.forwardRef<HTMLButtonElement, ButtonProps & { runs?: boolean }>(function ProposalAction(
  { className, runs = false, ...props },
  ref,
): React.JSX.Element {
  return <Button ref={ref} type='button' variant={runs ? 'default' : 'outline'} size='form' className={cn('flex-1', className)} {...props} />;
});
