// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A Studio's usage page (inner#1045, acceptance U1–U6, U9 and U10). */

import type * as UsageApiModule from '@web/data/api/usage';
import type { CreditDecimal, StudioCreditUsageView, StudioStorageView } from '@breatic/shared';

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { UsageTab } from '@web/pages/studio/container/tabs/UsageTab';
import { ownDirection } from '@web/test-utils/own-direction';

const fetchStorage = vi.fn();
const fetchCredits = vi.fn();
vi.mock('@web/data/api/usage', async (importOriginal) => ({
  ...(await importOriginal<typeof UsageApiModule>()),
  fetchStudioStorage: (...args: unknown[]) => fetchStorage(...args),
  fetchStudioCreditUsage: (...args: unknown[]) => fetchCredits(...args),
}));
vi.mock('@web/features/usage/UsageChart', () => ({ default: ({ bars, range }: { bars: unknown[]; range: string }) => <div data-testid='usage-chart'>{`${range}:${bars.length}`}</div> }));

const GIB = 1024 ** 3;
/**
 * Six decimal places, as the wire writes an amount.
 * @param value - The amount.
 * @returns It.
 */
const amount = (value: number): CreditDecimal => value.toFixed(6) as CreditDecimal;

/**
 * What a Studio stores.
 * @param over - Fields that differ.
 * @returns The view.
 */
function storage(over: Partial<StudioStorageView> = {}): StudioStorageView {
  return {
    studioBytes: 20 * GIB, accountBytes: 38 * GIB, limitBytes: 100 * GIB,
    projects: [{ id: 'p1', bytes: 2 * GIB }, { id: 'p2', bytes: 9 * GIB }, { id: 'p3', bytes: 5 * GIB }],
    unassignedBytes: 3 * 1024 ** 2, ...over,
  };
}

/**
 * What a Studio consumed.
 * @param over - Fields that differ.
 * @returns The view.
 */
function used(over: Partial<StudioCreditUsageView> = {}): StudioCreditUsageView {
  return {
    consumed: amount(1000), bars: [{ start: '2026-12-27', end: '2026-12-27', consumed: amount(1000) }],
    projects: [
      { id: 'p1', name: 'Spring', slug: 'spring', archived: false, consumed: amount(600) },
      { id: 'p2', name: 'Teaser', slug: 'teaser', archived: true, consumed: amount(100) },
      { id: 'p3', name: 'Brand', slug: 'brand', archived: false, consumed: amount(250) },
    ],
    unassigned: amount(50),
    members: [
      { userId: 'u1', name: '林夏', avatarUrl: null, former: false, consumed: amount(750) },
      { userId: 'u2', name: '周也', avatarUrl: null, former: true, consumed: amount(250) },
    ],
    ...over,
  };
}

/** Nothing consumed, by anyone, anywhere. */
const NOTHING: Partial<StudioCreditUsageView> = { consumed: amount(0), bars: [], projects: [], members: [], unassigned: amount(0) };

/**
 * Show the page.
 * @param client - The app's query cache; a fresh one when omitted.
 * @returns The render result.
 */
function show(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })): ReturnType<typeof render> {
  return render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter><UsageTab slug='acme' /></MemoryRouter></TooltipProvider></QueryClientProvider>);
}

/**
 * The names down the project table.
 * @returns The names, in order.
 */
function projectOrder(): (string | null)[] {
  return within(screen.getByTestId('usage-projects')).getAllByRole('link').map((link) => link.textContent);
}

beforeEach(() => {
  setLocale('zh-CN');
  fetchStorage.mockReset().mockResolvedValue(storage());
  fetchCredits.mockReset().mockResolvedValue(used());
});
afterEach(() => setLocale('en'));

describe('storage (U1)', () => {
  it('shows this Studio, the whole account and its limit', async () => {
    show();
    expect(await screen.findByText('20 GiB')).toBeInTheDocument();
    const card = screen.getByTestId('usage-storage');
    expect(card).toHaveTextContent('38 GiB / 100 GiB');
    // This Studio's 20 of 100, then the 18 the account's other Studios hold.
    expect([...within(card).getByTestId('usage-storage-bar').children].map((part) => part.getAttribute('style'))).toEqual(['width: 20%;', 'width: 18%;']);
  });

  it('says there is no limit and draws no share of one', async () => {
    fetchStorage.mockResolvedValue(storage({ limitBytes: null }));
    show();
    expect(await screen.findByText('38 GiB / 不限')).toBeInTheDocument();
    const card = screen.getByTestId('usage-storage');
    expect(within(card).queryByTestId('usage-storage-bar')).toBeNull();
  });

  it('turns the account total and its bar red once the limit is reached', async () => {
    const { unmount } = show();
    expect(await screen.findByText('38 GiB / 100 GiB')).not.toHaveClass('text-status-error');
    unmount();
    fetchStorage.mockResolvedValue(storage({ accountBytes: 100 * GIB }));
    show();
    expect(await screen.findByText('100 GiB / 100 GiB')).toHaveClass('text-status-error');
    const card = screen.getByTestId('usage-storage');
    const [mine, others] = within(card).getByTestId('usage-storage-bar').children;
    expect(mine).toHaveClass('bg-status-error');
    expect(others).toHaveClass('bg-status-error/40');
  });

  it.each([
    { of: 'mostly by this Studio', studioBytes: 150 * GIB, widths: ['width: 75%;', 'width: 25%;'] },
    { of: 'only by the others', studioBytes: 0, widths: ['width: 0%;', 'width: 100%;'] },
  ])('shows who fills an account past its limit: $of', async ({ studioBytes, widths }) => {
    fetchStorage.mockResolvedValue(storage({ studioBytes, accountBytes: 200 * GIB }));
    show();
    const card = await screen.findByTestId('usage-storage');
    const parts = [...(await within(card).findByTestId('usage-storage-bar')).children];
    expect(parts.map((part) => part.getAttribute('style'))).toEqual(widths);
    for (const [at, name] of ['这个工作室', '你管理的其他工作室'].entries()) {
      expect(within(card).getByText(name).querySelector('i')).toHaveClass(...(parts[at]?.classList ?? []));
    }
  });
});

describe('credits (U2, U6, U9)', () => {
  it('opens on the last 30 days and draws the bars of the range picked, keeping the old figures until then', async () => {
    show();
    expect(await screen.findByTestId('usage-total')).toHaveTextContent('1,000');
    expect(fetchCredits).toHaveBeenCalledWith('acme', '30d');
    expect(await screen.findByTestId('usage-chart')).toHaveTextContent('30d:1');
    let answer: (value: StudioCreditUsageView) => void = () => {};
    fetchCredits.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await userEvent.click(screen.getByRole('tab', { name: '全部' }));
    expect(fetchCredits).toHaveBeenLastCalledWith('acme', 'all');
    expect(screen.getByTestId('usage-total')).toHaveTextContent('1,000');
    // Until the new figures arrive, the old bars keep the labels they were drawn with.
    expect(screen.getByTestId('usage-chart')).toHaveTextContent('30d:1');
    act(() => answer(used({ consumed: amount(4000), bars: [], members: [], projects: [] })));
    await waitFor(() => expect(screen.getByTestId('usage-total')).toHaveTextContent('4,000'));
    expect(screen.getByTestId('usage-chart')).toHaveTextContent('all:0');
  });

  it('prompts for no top-up, whether or not the deployment charges', async () => {
    show();
    await screen.findByTestId('usage-total');
    expect(document.body.textContent).not.toMatch(/购买|充值|指定/);
  });
});

describe('by Project (U3, U4)', () => {
  it('lists every Project with both figures, marks the archived one and leads to each', async () => {
    show();
    const table = await screen.findByTestId('usage-projects');
    const teaser = within(table).getByRole('link', { name: 'Teaser' });
    expect(teaser).toHaveAttribute('href', '/project/teaser-p2');
    expect(teaser.closest('tr')).toHaveTextContent('已归档');
    expect(teaser.closest('tr')).toHaveTextContent('9 GiB');
    expect(teaser.closest('tr')).toHaveTextContent('100.00');
    expect(within(table).getByRole('link', { name: 'Spring' }).closest('tr')).not.toHaveTextContent('已归档');
  });

  it('marks an archived Project and someone who left the same way', async () => {
    show();
    expect((await screen.findByText('已归档')).className).toBe(screen.getByText('已退出').className);
  });

  it('sorts by either column, both ways', async () => {
    show();
    await screen.findByTestId('usage-projects');
    expect(projectOrder()).toEqual(['Spring', 'Brand', 'Teaser']);
    await userEvent.click(screen.getByRole('button', { name: '存储' }));
    expect(projectOrder()).toEqual(['Teaser', 'Brand', 'Spring']);
    await userEvent.click(screen.getByRole('button', { name: '存储' }));
    expect(projectOrder()).toEqual(['Spring', 'Brand', 'Teaser']);
    await userEvent.click(screen.getByRole('button', { name: '积分' }));
    expect(projectOrder()).toEqual(['Spring', 'Brand', 'Teaser']);
    await userEvent.click(screen.getByRole('button', { name: '积分' }));
    expect(projectOrder()).toEqual(['Teaser', 'Brand', 'Spring']);
  });

  it('keeps what belongs to no Project on a row of its own, last whatever the sort', async () => {
    show();
    const table = await screen.findByTestId('usage-projects');
    await userEvent.click(screen.getByRole('button', { name: '存储' }));
    const last = [...table.querySelectorAll('tbody tr')].at(-1)!;
    expect(last).toHaveTextContent('不属于任何项目（工作室头像等）');
    expect(last).toHaveTextContent('3 MiB');
    expect(last).toHaveTextContent('50.00');
  });
});

describe('by member (U5)', () => {
  it('lists everyone who used credits, those who left included', async () => {
    show();
    const table = await screen.findByTestId('usage-members');
    expect([...table.querySelectorAll('tbody tr')]).toHaveLength(2);
    expect(within(table).getByText('周也').closest('tr')).toHaveTextContent('已退出');
    expect(within(table).getByText('林夏').closest('tr')).not.toHaveTextContent('已退出');
    expect(within(table).getByText('林夏').closest('tr')).toHaveTextContent('750.00');
    expect(ownDirection(table, '林夏')).toEqual({ dir: 'auto', from: '林夏' });
    // Each bar is that person's share of the total: 750 and 250 of 1,000.
    const shares = within(screen.getByTestId('usage-members')).getAllByRole('progressbar').map((bar) => bar.firstElementChild?.getAttribute('style'));
    expect(shares).toEqual(['transform: translateX(-25%);', 'transform: translateX(-75%);']);
  });
});

it('orders Projects that used the same by name, in the interface language', async () => {
  fetchCredits.mockResolvedValue(used({ projects: ['张伟', '李娜', '阿明'].map((name) => ({ id: name, name, slug: 'x', archived: false, consumed: amount(0) })) }));
  show();
  const table = await screen.findByTestId('usage-projects');
  expect(within(table).getAllByRole('link').map((link) => link.textContent)).toEqual(['阿明', '李娜', '张伟']);
});

describe('nothing used, nothing read (U10)', () => {
  it('says nothing was used in the period, and nothing at all by a Studio without Projects', async () => {
    fetchStorage.mockResolvedValue(storage({ projects: [], unassignedBytes: 0 }));
    fetchCredits.mockResolvedValue(used(NOTHING));
    show();
    expect(await screen.findByText('这段时间没有消耗积分。')).toBeInTheDocument();
    expect(screen.getByText('这个工作室还没有用量。')).toBeInTheDocument();
    expect(screen.queryByTestId('usage-total')).toBeNull();
    expect(screen.queryByTestId('usage-chart')).toBeNull();
    expect(screen.queryByTestId('usage-members')).toBeNull();
  });

  it('says a failed read failed, and reads again on the button', async () => {
    fetchCredits.mockRejectedValueOnce(new Error('down'));
    show();
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('用量没能加载。');
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('usage-total')).toBeInTheDocument();
  });

  it('says the storage could not be read beside the credits, and reads it alone on the button', async () => {
    fetchStorage.mockRejectedValueOnce(new Error('down'));
    show();
    const failed = await screen.findByRole('alert');
    expect(within(screen.getByTestId('usage-storage')).getByRole('alert')).toBe(failed);
    const table = await screen.findByTestId('usage-projects');
    for (const row of within(table).getAllByRole('row').slice(1)) expect(row.children[1]).toHaveTextContent(/^—$/);
    expect(within(table).getByRole('row', { name: /Spring/ })).toHaveTextContent('600.00');
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('20 GiB')).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /Spring/ })).toHaveTextContent('2 GiB');
    expect(fetchCredits).toHaveBeenCalledTimes(1);
  });

  it('does not say a Studio used nothing while its storage could not be read', async () => {
    fetchStorage.mockRejectedValue(new Error('down'));
    fetchCredits.mockResolvedValue(used(NOTHING));
    show();
    await screen.findByText('这段时间没有消耗积分。');
    await screen.findByRole('alert');
    expect(screen.queryByText('这个工作室还没有用量。')).toBeNull();
  });

  it.each([
    { studio: 'with Projects', bytes: {}, consumed: {} },
    { studio: 'without any', bytes: { projects: [], unassignedBytes: 0 }, consumed: NOTHING },
  ])('claims no old storage when a Studio $studio is opened again and its storage cannot be read', async ({ bytes, consumed }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchStorage.mockResolvedValueOnce(storage(bytes)).mockRejectedValue(new Error('down'));
    fetchCredits.mockResolvedValue(used(consumed));
    const { unmount } = show(client);
    await screen.findByText('20 GiB');
    unmount();
    show(client);
    await screen.findByRole('alert');
    const rows = [...screen.getByTestId('usage-projects').querySelectorAll('tbody tr')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.querySelectorAll('td')[1]).toHaveTextContent(/^—$/);
    expect(screen.queryByText('这个工作室还没有用量。')).toBeNull();
  });

  it('shows no earlier figures of a range that could not be read again, until it is', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show(client);
    await screen.findByTestId('usage-total');
    fetchCredits.mockRejectedValueOnce(new Error('down'));
    await act(() => client.invalidateQueries({ queryKey: ['studio-usage', 'acme', 'credits'] }));
    const failed = await screen.findByRole('alert');
    const figures = ['usage-total', 'usage-projects', 'usage-members'];
    for (const id of figures) expect(screen.queryByTestId(id), id).toBeNull();
    let answer: (value: StudioCreditUsageView) => void = () => {};
    fetchCredits.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(screen.queryByRole('alert')).toBeNull();
    for (const id of figures) expect(screen.queryByTestId(id), id).toBeNull();
    act(() => answer(used({ consumed: amount(1200) })));
    expect(await screen.findByTestId('usage-total')).toHaveTextContent('1,200');
  });

  it('does not bring those figures back while another range is read', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show(client);
    await screen.findByTestId('usage-total');
    fetchCredits.mockRejectedValueOnce(new Error('down'));
    await act(() => client.invalidateQueries({ queryKey: ['studio-usage', 'acme', 'credits'] }));
    await screen.findByRole('alert');
    fetchCredits.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(screen.getByRole('tab', { name: '全部' }));
    expect(fetchCredits).toHaveBeenLastCalledWith('acme', 'all');
    for (const id of ['usage-total', 'usage-projects', 'usage-members']) expect(screen.queryByTestId(id), id).toBeNull();
  });

  it('shows no figures of a range left before its own re-read failed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show(client);
    await screen.findByTestId('usage-total');
    let fail: (error: Error) => void = () => {};
    fetchCredits.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; })).mockRejectedValueOnce(new Error('down'));
    act(() => void client.invalidateQueries({ queryKey: ['studio-usage', 'acme', 'credits'] }));
    await userEvent.click(screen.getByRole('tab', { name: '最近 90 天' }));
    await screen.findByRole('alert');
    expect(screen.getByTestId('usage-projects')).toBeInTheDocument();
    act(() => fail(new Error('down')));
    await waitFor(() => expect(screen.queryByTestId('usage-projects')).toBeNull());
    expect(screen.queryByTestId('usage-members')).toBeNull();
  });

  it('still says a Studio without Projects used nothing when another range cannot be read', async () => {
    fetchStorage.mockResolvedValue(storage({ projects: [], unassignedBytes: 0 }));
    fetchCredits.mockResolvedValueOnce(used(NOTHING)).mockRejectedValue(new Error('down'));
    show();
    await screen.findByText('这个工作室还没有用量。');
    await userEvent.click(screen.getByRole('tab', { name: '最近 90 天' }));
    await screen.findByRole('alert');
    expect(screen.getByText('这个工作室还没有用量。')).toBeInTheDocument();
  });

  it('shows no earlier storage while storage that could not be read is read again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show(client);
    await screen.findByText('20 GiB');
    fetchStorage.mockRejectedValueOnce(new Error('down'));
    await act(() => client.invalidateQueries({ queryKey: ['studio-usage', 'acme', 'storage'] }));
    const failed = await screen.findByRole('alert');
    fetchStorage.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('20 GiB')).toBeNull();
    expect(within(screen.getByTestId('usage-projects')).queryByText('2 GiB')).toBeNull();
  });

  it('is read again each time the page opens, however short a while ago it was', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    const { unmount } = show(client);
    await screen.findByTestId('usage-total');
    await screen.findByText('20 GiB');
    unmount();
    show(client);
    await waitFor(() => expect(fetchCredits).toHaveBeenCalledTimes(2));
    expect(fetchStorage).toHaveBeenCalledTimes(2);
  });

  it('keeps the project table while another range is read and the storage could not be', async () => {
    fetchStorage.mockRejectedValue(new Error('down'));
    fetchCredits.mockResolvedValueOnce(used(NOTHING)).mockReturnValueOnce(new Promise(() => {}));
    show();
    await screen.findByRole('alert');
    expect(await screen.findByTestId('usage-projects')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: '全部' }));
    expect(fetchCredits).toHaveBeenLastCalledWith('acme', 'all');
    expect(screen.getByTestId('usage-projects')).toBeInTheDocument();
  });

  it('reads the credits alone for another range: the storage stays as it was read', async () => {
    show();
    await screen.findByText('20 GiB');
    for (const name of ['最近 90 天', '全部', '最近 30 天']) await userEvent.click(screen.getByRole('tab', { name }));
    await waitFor(() => expect(fetchCredits).toHaveBeenCalledTimes(4));
    expect(fetchStorage).toHaveBeenCalledTimes(1);
    expect(screen.getByText('20 GiB')).toBeInTheDocument();
  });

  it('shows what a range last read while it is read again, and says so when it could not be', async () => {
    show();
    await screen.findByTestId('usage-total');
    fetchCredits.mockResolvedValueOnce(used({ consumed: amount(4000) }));
    await userEvent.click(screen.getByRole('tab', { name: '全部' }));
    await waitFor(() => expect(screen.getByTestId('usage-total')).toHaveTextContent('4,000'));
    let fail: (error: Error) => void = () => {};
    fetchCredits.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await userEvent.click(screen.getByRole('tab', { name: '最近 30 天' }));
    expect(screen.getByTestId('usage-total')).toHaveTextContent('1,000');
    act(() => fail(new Error('down')));
    expect(await screen.findByRole('alert')).toHaveTextContent('用量没能加载。');
    expect(screen.queryByTestId('usage-total')).toBeNull();
  });

  it('claims nothing about a range that is still on its way after an empty one', async () => {
    fetchStorage.mockResolvedValue(storage({ projects: [], unassignedBytes: 0 }));
    fetchCredits.mockResolvedValueOnce(used(NOTHING));
    show();
    await screen.findByText('这段时间没有消耗积分。');
    await screen.findByText('这个工作室还没有用量。');
    let answer: (value: StudioCreditUsageView) => void = () => {};
    fetchCredits.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await userEvent.click(screen.getByRole('tab', { name: '全部' }));
    expect(screen.queryByText('这段时间没有消耗积分。')).toBeNull();
    expect(screen.queryByText('这个工作室还没有用量。')).toBeNull();
    act(() => answer(used()));
    expect(await screen.findByTestId('usage-total')).toBeInTheDocument();
  });

  it('keeps what it read and the switch when another range cannot be read', async () => {
    show();
    await screen.findByTestId('usage-total');
    fetchCredits.mockRejectedValueOnce(new Error('down'));
    await userEvent.click(screen.getByRole('tab', { name: '全部' }));
    const failed = await screen.findByRole('alert');
    expect(screen.queryByTestId('usage-total')).toBeNull();
    for (const id of ['usage-storage', 'usage-projects', 'usage-members']) expect(screen.getByTestId(id), id).toBeInTheDocument();
    expect(screen.getByText('积分为最近 30 天，存储为当前占用')).toBeInTheDocument();
    // Both tables name the range they are of, not the one that could not be read.
    expect(screen.getByRole('heading', { name: '按成员' }).parentElement).toHaveTextContent('最近 30 天');
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('积分为全部，存储为当前占用')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    fetchCredits.mockRejectedValueOnce(new Error('down'));
    await userEvent.click(screen.getByRole('tab', { name: '最近 90 天' }));
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('tab', { name: '最近 30 天' }));
    expect(await screen.findByTestId('usage-total')).toBeInTheDocument();
  });
});
