// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A Project's usage dialog (inner#1045, acceptance U7 and U10). */

import type { CreditDecimal, ProjectCreditUsageView } from '@breatic/shared';

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { ProjectUsageDialog } from '@web/features/usage/ProjectUsageDialog';

const fetchStorage = vi.fn();
const fetchCredits = vi.fn();
vi.mock('@web/data/api/usage', () => ({
  fetchProjectStorage: (...args: unknown[]) => fetchStorage(...args),
  fetchProjectCreditUsage: (...args: unknown[]) => fetchCredits(...args),
}));
vi.mock('@web/features/usage/UsageChart', () => ({ default: () => <div data-testid='usage-chart' /> }));

const VIEW: ProjectCreditUsageView = {
  consumed: '321.500000' as CreditDecimal,
  bars: [{ start: '2026-12-27', end: '2026-12-27', consumed: '321.500000' as CreditDecimal }],
  members: [{ userId: 'u1', name: '林夏', avatarUrl: null, former: false, consumed: '321.500000' as CreditDecimal }],
};

/**
 * Show the dialog.
 * @param client - The app's query cache; a fresh one when omitted.
 * @returns The query client it reads through.
 */
function show(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })): QueryClient {
  render(<QueryClientProvider client={client}><TooltipProvider><ProjectUsageDialog projectId='p1' name='春季短片' open onOpenChange={() => {}} /></TooltipProvider></QueryClientProvider>);
  return client;
}

beforeEach(() => {
  setLocale('zh-CN');
  fetchStorage.mockReset().mockResolvedValue({ bytes: 7 * 1024 ** 3 });
  fetchCredits.mockReset().mockResolvedValue(VIEW);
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
  expect(fetchCredits).toHaveBeenLastCalledWith('p1', '90d');
});

it('is read again with the Project\'s credits, whenever they move', async () => {
  const client = show();
  await screen.findByTestId('usage-total');
  await client.invalidateQueries({ queryKey: ['project', 'p1', 'credits'] });
  await waitFor(() => expect(fetchCredits).toHaveBeenCalledTimes(2));
  expect(fetchStorage).toHaveBeenCalledTimes(2);
});

/** Nothing consumed. */
const EMPTY = { consumed: '0.000000', bars: [], members: [] };

it('says nothing was used in the period', async () => {
  fetchCredits.mockResolvedValue(EMPTY);
  show();
  expect(await screen.findByText('这段时间没有消耗积分。')).toBeInTheDocument();
  expect(screen.queryByTestId('usage-members')).toBeNull();
});

it('says a failed read failed, and reads again on the button', async () => {
  fetchCredits.mockRejectedValueOnce(new Error('down'));
  show();
  const failed = await screen.findByRole('alert');
  expect(screen.getByText('—')).toBeInTheDocument();
  await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
  expect(await screen.findByTestId('usage-total')).toBeInTheDocument();
  expect(screen.queryByText('—')).toBeNull();
});

it('names the range the total is of until the picked one is in, and shows no people beside a failure', async () => {
  show();
  await screen.findByTestId('usage-total');
  let fail: (error: Error) => void = () => {};
  fetchCredits.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await userEvent.click(screen.getByRole('tab', { name: '全部' }));
  expect(screen.getByTestId('usage-total').parentElement).toHaveTextContent('最近 30 天');
  expect(screen.getByTestId('usage-members')).toBeInTheDocument();
  act(() => fail(new Error('down')));
  await screen.findByRole('alert');
  expect(screen.getByTestId('usage-total').parentElement).toHaveTextContent('最近 30 天');
  expect(screen.queryByTestId('usage-members')).toBeNull();
});

it('shows no earlier storage while storage that could not be read is read again', async () => {
  const client = show();
  await screen.findByText('7 GiB');
  fetchStorage.mockRejectedValueOnce(new Error('down'));
  await act(() => client.invalidateQueries({ queryKey: ['project', 'p1', 'credits', 'usage', 'storage'] }));
  const failed = await screen.findByRole('alert');
  fetchStorage.mockReturnValueOnce(new Promise(() => {}));
  await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('7 GiB')).toBeNull();
});

it('shows no earlier credits of a range that could not be read again, until it is', async () => {
  const client = show();
  await screen.findByTestId('usage-total');
  fetchCredits.mockRejectedValueOnce(new Error('down'));
  await act(() => client.invalidateQueries({ queryKey: ['project', 'p1', 'credits'] }));
  const failed = await screen.findByRole('alert');
  expect(screen.queryByTestId('usage-total')).toBeNull();
  fetchCredits.mockReturnValueOnce(new Promise(() => {}));
  await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
  for (const id of ['usage-total', 'usage-members', 'usage-chart']) expect(screen.queryByTestId(id), id).toBeNull();
});

it('is read again each time it opens, however short a while ago it was', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  show(client);
  await screen.findByTestId('usage-total');
  await screen.findByText('7 GiB');
  cleanup();
  show(client);
  await waitFor(() => expect(fetchCredits).toHaveBeenCalledTimes(2));
  expect(fetchStorage).toHaveBeenCalledTimes(2);
});

it('keeps the storage and the switch when another range cannot be read', async () => {
  show();
  await screen.findByTestId('usage-total');
  fetchCredits.mockRejectedValueOnce(new Error('down'));
  await userEvent.click(screen.getByRole('tab', { name: '全部' }));
  await screen.findByRole('alert');
  expect(screen.getByText('7 GiB')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('tab', { name: '最近 30 天' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByTestId('usage-total')).toHaveTextContent('321.5');
});

it('reads the credits alone for another range: the storage stays as it was read', async () => {
  show();
  await screen.findByText('7 GiB');
  for (const name of ['最近 90 天', '最近 30 天']) await userEvent.click(screen.getByRole('tab', { name }));
  await waitFor(() => expect(fetchCredits).toHaveBeenCalledTimes(3));
  expect(fetchStorage).toHaveBeenCalledTimes(1);
});

it('claims nothing about a range that is still on its way after an empty one', async () => {
  fetchCredits.mockResolvedValueOnce(EMPTY);
  show();
  await screen.findByText('这段时间没有消耗积分。');
  fetchCredits.mockImplementationOnce(() => new Promise(() => {}));
  await userEvent.click(screen.getByRole('tab', { name: '全部' }));
  expect(screen.queryByText('这段时间没有消耗积分。')).toBeNull();
});

it('says the storage could not be read beside the credits, and reads it alone on the button', async () => {
  fetchStorage.mockRejectedValueOnce(new Error('down'));
  show();
  const failed = await screen.findByRole('alert');
  expect(await screen.findByTestId('usage-members')).toBeInTheDocument();
  await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
  expect(await screen.findByText('7 GiB')).toBeInTheDocument();
  expect(fetchCredits).toHaveBeenCalledTimes(1);
});
