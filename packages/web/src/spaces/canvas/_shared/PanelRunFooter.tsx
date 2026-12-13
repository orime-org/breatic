// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { toast } from '@web/lib/toast';
import { ArrowUp } from 'lucide-react';
import type * as React from 'react';

import { Button } from '@web/components/ui/button';
import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { cn } from '@web/lib/utils';

/**
 * The bottom row of a panel that runs something on its node: what the run
 * costs on the left, Run on the right.
 *
 * The mini-tool panel and the transcribe panel both end on it, so a user
 * moving between them presses the same button in the same place.
 */
export interface PanelRunFooterProps {
  /** What the run costs, as the user reads it. */
  creditText: string;
  /** On the payer's key, the full sentence its short name stands for (inner#1953). */
  creditDetail?: string;
  /** On the payer's key, the credits the run takes as well, drawn after a plus behind the credits star. */
  creditAlso?: string;
  /** Run's accessible name. */
  runLabel: string;
  /** Whether Run takes no press. */
  disabled: boolean;
  /** Why Run cannot run now although its inputs exist: Run stays pressable, dimmed, and a press shows this as a warning. */
  blockedReason?: string;
  /** Whether a press is still waiting. */
  loading: boolean;
  /** Runs it. */
  onRun: () => void;
  /** Test hook for the cost text. */
  creditTestId: string;
  /** Test hook for Run. */
  runTestId: string;
  /** Controls set beside the cost, at the other end of the row from Run. */
  children?: React.ReactNode;
  /** A reading set just before the cost, such as how long the result runs. */
  beforeCost?: React.ReactNode;
  /**
   * Controls at the row's start; the cost then moves beside Run at the other
   * end (the 3D generation dialog's mode switch, inner#1691).
   */
  leading?: React.ReactNode;
  /** Whether a line sets the row off from the panel above; a dialog's footer draws none (inner#1691). */
  divided?: boolean;
  /** A control set just before Run, such as the Retry of a preparation Run waits on (inner#2261). */
  beforeRun?: React.ReactNode;
}

/**
 * Renders the row.
 * @param props - What the row shows and what Run does.
 * @param props.creditText - What the run costs.
 * @param props.creditDetail - On the payer's key, the full sentence its short name stands for.
 * @param props.creditAlso - On the payer's key, the credits the run takes as well.
 * @param props.runLabel - Run's accessible name.
 * @param props.disabled - Whether Run takes no press.
 * @param props.blockedReason - Why a press cannot run now, shown as a warning instead of running.
 * @param props.loading - Whether a press is still waiting.
 * @param props.onRun - Runs it.
 * @param props.creditTestId - Test hook for the cost text.
 * @param props.runTestId - Test hook for Run.
 * @param props.children - Controls beside the cost.
 * @param props.beforeCost - A reading just before the cost.
 * @param props.leading - Controls at the row's start, before the cost.
 * @param props.divided - Whether a line sets the row off from the panel above.
 * @param props.beforeRun - A control just before Run.
 * @returns The footer row.
 */
export function PanelRunFooter({
  creditText,
  creditDetail,
  creditAlso,
  runLabel,
  disabled,
  blockedReason,
  loading,
  onRun,
  creditTestId,
  runTestId,
  children,
  beforeCost,
  leading,
  divided = true,
  beforeRun,
}: PanelRunFooterProps): React.JSX.Element {
  const cost = (
    <div className='flex items-center gap-3'>
      {beforeCost}
      <CreditLine text={creditText} detail={creditDetail} also={creditAlso} testId={creditTestId} />
      {children}
    </div>
  );
  const runButton = (
    <Button
      type='button'
      variant={null}
      size={null}
      data-testid={runTestId}
      aria-label={runLabel}
      disabled={disabled}
      aria-disabled={blockedReason === undefined ? undefined : true}
      loading={loading}
      icon={<ArrowUp className='h-4 w-4' aria-hidden='true' />}
      onClick={blockedReason === undefined ? onRun : () => toast.warning(blockedReason)}
      className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover-enabled:bg-primary-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50'
    />
  );
  const run = beforeRun === undefined ? runButton : <div className='flex items-center gap-2'>{beforeRun}{runButton}</div>;
  return (
    <div className={cn('flex items-center justify-between gap-1.5 px-3 py-2', divided && 'border-t border-border')}>
      {leading === undefined ? <>{cost}{run}</> : <>{leading}<div className='flex items-center gap-3'>{cost}{run}</div></>}
    </div>
  );
}
