// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the bars of the usage chart are called (inner#1045). */

import { render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { setLocale, type CreditDecimal } from '@breatic/shared';

import UsageChart, { barLabel } from '@web/features/usage/UsageChart';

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
