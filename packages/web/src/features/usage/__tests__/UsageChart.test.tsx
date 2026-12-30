// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the bars of the usage chart are called (inner#1045). */

import * as React from 'react';
import { DirectionProvider } from '@radix-ui/react-direction';
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale, type CreditDecimal } from '@breatic/shared';

import UsageChart, { barLabel } from '@web/features/usage/UsageChart';

// jsdom measures every box as 0 wide, so the chart is told its size.
vi.mock('recharts', async (original) => ({
  ...(await original<typeof import('recharts')>()),
  ResponsiveContainer: ({ children }: { children: React.ReactElement<{ width: number; height: number }> }) => React.cloneElement(children, { width: 300, height: 100 }),
}));

const NONE = '0.000000' as CreditDecimal;
afterEach(() => setLocale('en'));

it('names a day, a span of days and a month, in the interface language, as the calendar days they are', () => {
  expect(barLabel({ start: '2026-12-28', end: '2026-12-28', consumed: NONE }, '30d')).toBe('Dec 28');
  expect(barLabel({ start: '2026-12-22', end: '2026-12-28', consumed: NONE }, '90d')).toMatch(/^Dec 22.–.28$/);
  expect(barLabel({ start: '2026-12-01', end: '2026-12-28', consumed: NONE }, 'all')).toBe('December 2026');
  setLocale('zh-CN');
  expect(barLabel({ start: '2026-12-28', end: '2026-12-28', consumed: NONE }, '30d')).toBe('12月28日');
  expect(barLabel({ start: '2026-12-01', end: '2026-12-28', consumed: NONE }, 'all')).toBe('2026年12月');
});

it('writes the first and the last bar\'s name under the chart', () => {
  render(<UsageChart range='all' bars={[{ start: '2026-10-01', end: '2026-10-31', consumed: NONE }, { start: '2026-11-01', end: '2026-11-30', consumed: NONE }, { start: '2026-12-01', end: '2026-12-28', consumed: NONE }]} />);
  expect(screen.getByText('October 2026')).toBeInTheDocument();
  expect(screen.getByText('December 2026')).toBeInTheDocument();
  expect(screen.queryByText('November 2026')).toBeNull();
});

it('draws the oldest day where the line starts, so on the right in a right-to-left language', () => {
  const bars = ['5.000000', '1.000000'].map((consumed, n) => ({ start: `2026-12-0${n + 1}`, end: `2026-12-0${n + 1}`, consumed: consumed as CreditDecimal }));
  /**
   * Where the taller, older bar stands from the left.
   * @param dir - The way the language is written.
   * @returns Its place among the bars on screen, left to right.
   */
  const olderAt = (dir: 'ltr' | 'rtl'): number => {
    const { container, unmount } = render(<DirectionProvider dir={dir}><UsageChart range='30d' bars={bars} /></DirectionProvider>);
    const drawn = [...container.querySelectorAll('.recharts-bar-rectangle path')].map((bar) => ({ x: Number(bar.getAttribute('x')), height: Number(bar.getAttribute('height')) }));
    unmount();
    expect(drawn).toHaveLength(2);
    const tallest = Math.max(...drawn.map((bar) => bar.height));
    return drawn.sort((a, b) => a.x - b.x).findIndex((bar) => bar.height === tallest);
  };
  expect(olderAt('ltr')).toBe(0);
  expect(olderAt('rtl')).toBe(1);
});
