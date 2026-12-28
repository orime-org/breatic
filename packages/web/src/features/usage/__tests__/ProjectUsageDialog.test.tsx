// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A Project's usage dialog (inner#1045, acceptance U7 and U10). */

import type { CreditDecimal, ProjectUsageView } from '@breatic/shared';

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { ProjectUsageDialog } from '@web/features/usage/ProjectUsageDialog';

const fetchProjectUsage = vi.fn();
vi.mock('@web/data/api/usage', () => ({ fetchProjectUsage: (...args: unknown[]) => fetchProjectUsage(...args) }));
vi.mock('@web/features/usage/UsageChart', () => ({ default: () => <div data-testid='usage-chart' /> }));

const VIEW: ProjectUsageView = {
  storageBytes: 7 * 1024 ** 3,
  credits: { consumed: '321.500000' as CreditDecimal, bars: [{ start: '2026-12-27', end: '2026-12-27', consumed: '321.500000' as CreditDecimal }] },
  members: [{ userId: 'u1', name: '林夏', avatarUrl: null, former: false, consumed: '321.500000' as CreditDecimal }],
};

/**
 * Show the dialog.
 * @returns The query client it reads through.
 */
function show(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TooltipProvider><ProjectUsageDialog projectId='p1' name='春季短片' open onOpenChange={() => {}} /></TooltipProvider></QueryClientProvider>);
  return client;
}

beforeEach(() => {
  setLocale('zh-CN');
  fetchProjectUsage.mockReset().mockResolvedValue(VIEW);
});
afterEach(() => setLocale('en'));

it('shows the Project\'s storage, credits and people, over the range picked', async () => {
  show();
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('用量 · 春季短片');
  expect(await within(dialog).findByText('7 GiB')).toBeInTheDocument();
  expect(within(dialog).getByTestId('usage-total')).toHaveTextContent('321.5');
  expect(within(dialog).getByTestId('usage-members')).toHaveTextContent('林夏');
  await userEvent.click(within(dialog).getByRole('tab', { name: '最近 90 天' }));
  expect(fetchProjectUsage).toHaveBeenLastCalledWith('p1', '90d');
});

it('is read again with the Project\'s credits, whenever they move', async () => {
  const client = show();
  await screen.findByTestId('usage-total');
  await client.invalidateQueries({ queryKey: ['project', 'p1', 'credits'] });
  await waitFor(() => expect(fetchProjectUsage).toHaveBeenCalledTimes(2));
});

it('says nothing was used in the period', async () => {
  fetchProjectUsage.mockResolvedValue({ ...VIEW, credits: { consumed: '0.000000', bars: [] }, members: [] });
  show();
  expect(await screen.findByText('这段时间没有消耗积分。')).toBeInTheDocument();
  expect(screen.queryByTestId('usage-members')).toBeNull();
});

it('says a failed read failed, and reads again on the button', async () => {
  fetchProjectUsage.mockRejectedValueOnce(new Error('down'));
  show();
  await userEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '重试' }));
  expect(await screen.findByTestId('usage-total')).toBeInTheDocument();
});

it('keeps the storage and the switch when another range cannot be read', async () => {
  show();
  await screen.findByTestId('usage-total');
  fetchProjectUsage.mockRejectedValueOnce(new Error('down'));
  await userEvent.click(screen.getByRole('tab', { name: '全部' }));
  await screen.findByRole('alert');
  expect(screen.getByText('7 GiB')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('tab', { name: '最近 30 天' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByTestId('usage-total')).toHaveTextContent('321.5');
});

it('keeps the newest storage when an earlier range is picked again, read or not', async () => {
  show();
  await screen.findByText('7 GiB');
  fetchProjectUsage.mockResolvedValueOnce({ ...VIEW, storageBytes: 8 * 1024 ** 3 });
  await userEvent.click(screen.getByRole('tab', { name: '最近 90 天' }));
  await screen.findByText('8 GiB');
  fetchProjectUsage.mockRejectedValueOnce(new Error('down'));
  await userEvent.click(screen.getByRole('tab', { name: '最近 30 天' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('用量没能加载。');
  expect(screen.getByText('8 GiB')).toBeInTheDocument();
});
