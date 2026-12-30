// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useDirection } from '@radix-ui/react-direction';
import { getLocale, type UsageBar, type UsageRange } from '@breatic/shared';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';

import { useTranslation } from '@web/i18n/use-translation';
import { formatCreditColumnAmount } from '@web/lib/format-credit-amount';

/** One bar as the chart takes it. */
interface Column {
  label: string;
  value: number;
  consumed: string;
}

/**
 * A calendar day as this browser's own date, so writing it out names that day.
 * @param day - The day, `YYYY-MM-DD`.
 * @returns Its start in the browser's zone.
 */
function localDate(day: string): Date {
  return new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

/**
 * What one bar covers, in the interface language: a day, a span of days or a month.
 * @param bar - The bar.
 * @param range - The range it is drawn in.
 * @param locale - The interface language.
 * @returns The words.
 */
export function barLabel(bar: UsageBar, range: UsageRange, locale: string = getLocale()): string {
  if (range === 'all') return localDate(bar.start).toLocaleDateString(locale, { year: 'numeric', month: 'long' });
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).formatRange(localDate(bar.start), localDate(bar.end));
}

/**
 * What the bar under the pointer covers and used.
 * @param props - What Recharts hands its tooltip.
 * @param props.active - Whether the pointer is over a bar's band.
 * @param props.payload - The bar.
 * @returns The box, or nothing off the bars.
 */
function BarTip({ active, payload }: { active?: boolean; payload?: readonly { payload?: Column }[] }): React.JSX.Element | null {
  const t = useTranslation();
  const column = payload?.[0]?.payload;
  if (active !== true || column === undefined) return null;
  return (
    <div className='whitespace-nowrap rounded-overlay border border-border bg-popover px-2 py-1 text-xs text-popover-foreground'>
      <div className='text-muted-foreground'>{column.label}</div>
      <div className='tabular-nums'>{t('studio.container.credits.spendCap.amount', { amount: formatCreditColumnAmount(column.consumed) })}</div>
    </div>
  );
}

const MARGIN = { top: 0, right: 0, bottom: 0, left: 0 };
const TIP = <BarTip />;
const CURSOR = { fill: 'var(--color-accent)', stroke: 'none' };
const ACTIVE = { fill: 'var(--color-foreground)' };
const ROUNDED: [number, number, number, number] = [3, 3, 0, 0];

/**
 * Credits used over time: one bar a day, a week or a month, the first and the
 * last named below, and each named with its figure under the pointer. The
 * file's default export, loaded when a usage view opens.
 * @param props - What to draw.
 * @param props.bars - The bars, oldest first.
 * @param props.range - The range they cover.
 * @param props.small - The dialog's shorter chart.
 * @returns The chart.
 */
export default function UsageChart({ bars, range, small = false }: { bars: readonly UsageBar[]; range: UsageRange; small?: boolean }): React.JSX.Element {
  const reversed = useDirection() === 'rtl';
  const locale = getLocale();
  const columns = React.useMemo(
    () => bars.map((bar): Column => ({ label: barLabel(bar, range, locale), value: Number(bar.consumed), consumed: bar.consumed })),
    [bars, range, locale],
  );
  return (
    <div data-testid='usage-chart'>
      <div className='border-b border-border'>
        <ResponsiveContainer width='100%' height={small ? 80 : 112}>
          <BarChart data={columns} margin={MARGIN} barCategoryGap='12%' accessibilityLayer={false}>
            <XAxis dataKey='label' hide reversed={reversed} />
            <Tooltip content={TIP} cursor={CURSOR} isAnimationActive={false} />
            <Bar dataKey='value' fill='var(--color-muted-foreground)' activeBar={ACTIVE} radius={ROUNDED} maxBarSize={40} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className='mt-1 flex justify-between text-2xs text-muted-foreground'>
        <span>{columns[0]?.label}</span>
        {columns.length > 1 ? <span>{columns.at(-1)?.label}</span> : null}
      </div>
    </div>
  );
}
