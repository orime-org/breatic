// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The usage chart's code cannot be downloaded: the figures around it stay (inner#2214). */

import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CreditDecimal } from '@breatic/shared';

vi.mock('@web/features/usage/UsageChart', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

import { UsageOverTime } from '@web/features/usage/usage-parts';

it('says the chart did not load, in its place', async () => {
  render(<UsageOverTime range='30d' consumed='5.000000' waiting={false} bars={[{ start: '2026-12-28', end: '2026-12-28', consumed: '5.000000' as CreditDecimal }]} />);
  expect(await screen.findByText('This part didn\'t load. Refresh the page and try again.')).toBeInTheDocument();
});
