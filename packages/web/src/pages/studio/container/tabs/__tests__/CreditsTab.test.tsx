// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A Studio's credits page (inner#1680, acceptance C1–C6 and C8; the spend limits have a file of their own). */

import type { CreditDecimal, CreditPage, LedgerFiltersView, StudioCreditsView, StudioLedgerView, StudioLotView } from '@breatic/shared';

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { STUDIO_CREDITS_ROOT } from '@web/features/credits/account-reads';
import { CreditsTab } from '@web/pages/studio/container/tabs/CreditsTab';
import { ownDirection } from '@web/test-utils/own-direction';
import { stubImageLoading } from '@web/test-utils/stub-image-loading';

const fetchStudioCredits = vi.fn();
const fetchStudioLedger = vi.fn();
const fetchLedgerFilters = vi.fn();
vi.mock('@web/data/api/credits', () => ({
  fetchStudioCredits: (...args: unknown[]) => fetchStudioCredits(...args),
  fetchStudioLedger: (...args: unknown[]) => fetchStudioLedger(...args),
  fetchLedgerFilters: (...args: unknown[]) => fetchLedgerFilters(...args),
}));
vi.mock('@web/pages/studio/container/tabs/SpendCapsSection', () => ({ SpendCapsSection: () => <div data-testid='spend-caps' /> }));

// jsdom does not scroll, so the watcher is replaced and what it was given is read back.
let watched: { enabled: boolean; onReachEnd: () => void; failed?: boolean } | null = null;
const scrollerRef = vi.fn();
vi.mock('@web/lib/use-scrolled-to-end', () => ({
  useScrolledToEnd: (opts: { enabled: boolean; onReachEnd: () => void; failed?: boolean }) => {
    watched = opts;
    return { scrollerRef, sentinelRef: () => {} };
  },
}));

/**
 * Six decimal places, as the wire writes an amount.
 * @param value - The amount.
 * @returns It.
 */
const amount = (value: number): CreditDecimal => value.toFixed(6) as CreditDecimal;

/**
 * One credit pack.
 * @param over - Fields that differ.
 * @returns The pack.
 */
function lot(over: Partial<StudioLotView> = {}): StudioLotView {
  return { id: 'lot-1', sourceKind: 'payment', purchasedCredits: amount(4550), remainingCredits: amount(3120), buyerName: '张伟', buyerAvatarUrl: null, createdAt: '2026-08-19T12:00:00.000Z', ...over };
}

/**
 * One line of the ledger.
 * @param over - Fields that differ.
 * @returns The line.
 */
function line(over: Partial<StudioLedgerView> = {}): StudioLedgerView {
  return {
    id: 'e1', kind: 'generation', actorUserId: 'u-guest', actorName: '李静', actorAvatarUrl: null, activity: 'video_generation',
    projectId: 'p1', projectName: '夏季广告片', model: 'seedance-3.0', modelName: 'Seedance 3.0', provider: 'volcengine',
    charged: amount(-42.5), consumed: amount(-42.5), owed: amount(0), createdAt: '2026-08-21T12:00:00.000Z', ...over,
  };
}

/** A page of the ledger. */
type LedgerPage = CreditPage<StudioLedgerView>;

/**
 * What the studio has.
 * @param over - Fields that differ.
 * @returns The answer.
 */
function credits(over: Partial<StudioCreditsView> = {}): StudioCreditsView {
  return {
    charging: true, consumedLast30Days: amount(5013.4), spendable: amount(3120), debt: amount(0), held: amount(0), available: amount(3120),
    lots: [lot()], ledger: { items: [], nextCursor: null }, ...over,
  };
}

const FILTERS: LedgerFiltersView = {
  projects: [{ id: 'p1', name: '夏季广告片' }, { id: 'p2', name: '旧片' }],
  members: [{ userId: 'u-old', name: '周也' }, { userId: 'u-guest', name: '李静' }, { userId: 'u-a', name: '阿明' }],
};

/**
 * Where the router stands, and how it got there.
 * @returns The address and the kind of navigation.
 */
function Address(): React.JSX.Element {
  const { pathname, search } = useLocation();
  return <><output data-testid='address'>{pathname + search}</output><output data-testid='arrived-by'>{useNavigationType()}</output></>;
}

/**
 * Show the page.
 * @param client - The app's query cache; a fresh one when omitted.
 * @returns The render result and the query client it reads through.
 */
function show(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })): ReturnType<typeof render> & { client: QueryClient } {
  return Object.assign(render(
    <QueryClientProvider client={client}><TooltipProvider><MemoryRouter initialEntries={['/studio/acme/credits']}>
      <CreditsTab slug='acme' scroller={null} /><Address />
    </MemoryRouter></TooltipProvider></QueryClientProvider>,
  ), { client });
}

beforeEach(() => {
  setLocale('zh-CN');
  watched = null;
  fetchStudioCredits.mockReset().mockResolvedValue(credits());
  fetchStudioLedger.mockReset().mockResolvedValue({ items: [line()], nextCursor: null });
  fetchLedgerFilters.mockReset().mockResolvedValue(FILTERS);
});
afterEach(() => setLocale('en'));

describe('the head (C1)', () => {
  it('shows what is available and what the last 30 days used, leading to the usage page', async () => {
    show();
    expect(await screen.findByTestId('studio-spendable')).toHaveTextContent('3,120积分');
    expect(screen.getByTestId('studio-last-30-days')).toHaveTextContent('5,013.4');
    expect(screen.queryByTestId('studio-held')).toBeNull();
    expect(screen.queryByTestId('studio-credits-notice')).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: '看用在哪里' }));
    expect(screen.getByTestId('address')).toHaveTextContent('/studio/acme/usage');
  });

  it('writes out what the packs hold and what running tasks hold while anything is held', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ spendable: amount(3120), held: amount(84), available: amount(3036) }));
    show();
    expect(await screen.findByTestId('studio-spendable')).toHaveTextContent('3,036');
    expect(screen.getByTestId('studio-held')).toHaveTextContent('积分包剩余 3,120，运行中的任务冻结 84');
    expect(screen.queryByTestId('studio-credits-notice')).toBeNull();
  });

  it('counts no more as held than the packs have left, so the line adds up to the balance', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ spendable: amount(8), held: amount(9.5), available: amount(0) }));
    show();
    expect(await screen.findByTestId('studio-held')).toHaveTextContent('积分包剩余 8，运行中的任务冻结 8');
  });
});

describe('what stands in the way of spending (C6)', () => {
  const EMPTY = { spendable: amount(0), available: amount(0) };
  it.each([
    ['debt', { ...EMPTY, spendable: amount(-70.05), available: amount(-70.05), debt: amount(70.05), lots: [lot({ remainingCredits: amount(0) })] }, '欠账 70.05 积分'],
    ['used up', { ...EMPTY, lots: [lot({ remainingCredits: amount(0) })] }, '已经用完'],
    ['never assigned', { ...EMPTY, lots: [] }, '需要先指定给一个工作室'],
    ['debt with a task running', { ...EMPTY, spendable: amount(-2), available: amount(-2), debt: amount(2), held: amount(8) }, '欠账 2 积分'],
    ['nothing left with a task running', { ...EMPTY, held: amount(84), lots: [lot({ remainingCredits: amount(0) })] }, '已经用完'],
    ['no pack with a task running', { ...EMPTY, held: amount(84), lots: [] }, '需要先指定给一个工作室'],
  ])('says so when there is %s and opens the account panel to assign', async (_name, over, words) => {
    fetchStudioCredits.mockResolvedValue(credits(over));
    show();
    const notice = await screen.findByTestId('studio-credits-notice');
    expect(notice).toHaveTextContent(words);
    expect(screen.queryByTestId('studio-held')).toBeNull();
    await userEvent.click(within(notice).getByRole('link', { name: '去指定' }));
    expect(screen.getByTestId('address')).toHaveTextContent('/studio/acme/credits?panel=credits');
    expect(screen.getByTestId('arrived-by')).toHaveTextContent('REPLACE');
  });

  it('writes a balance below zero in red with the minus sign, and no other', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ spendable: amount(-70.05), available: amount(-70.05), debt: amount(70.05) }));
    const { unmount } = show();
    const owed = within(await screen.findByTestId('studio-spendable')).getByText('−70.05');
    expect(owed).toHaveClass('text-status-error');
    unmount();
    fetchStudioCredits.mockResolvedValue(credits());
    show();
    expect(within(await screen.findByTestId('studio-spendable')).getByText('3,120')).not.toHaveClass('text-status-error');
  });

  it('offers nothing to assign while running tasks hold everything', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ spendable: amount(50), held: amount(50), available: amount(0) }));
    show();
    expect(await screen.findByTestId('studio-held')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-credits-notice')).toBeNull();
  });
});

describe('the credit packs (C2)', () => {
  it('gives each pack its source, owner, date, total and what remains', async () => {
    show();
    const row = await screen.findByTestId('studio-lot-lot-1');
    expect([...row.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual(['购买', expect.stringContaining('张伟'), '2026-08-19', '4,550.00', '3,120.00']);
    expect(ownDirection(row, '张伟')).toEqual({ dir: 'auto', from: '张伟' });
  });

  it('folds the used-up ones away and unfolds them', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ lots: [lot(), lot({ id: 'lot-2', remainingCredits: amount(0) }), lot({ id: 'lot-3', remainingCredits: amount(0) })] }));
    show();
    await screen.findByTestId('studio-lot-lot-1');
    expect(screen.queryByTestId('studio-lot-lot-2')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '显示已用完的 2 个' }));
    expect(screen.getByTestId('studio-lot-lot-2')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '收起已用完的' }));
    expect(screen.queryByTestId('studio-lot-lot-3')).toBeNull();
  });

  it('says no pack is left to use when all of them are used up, and offers no fold when none is', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ lots: [lot({ remainingCredits: amount(0) })] }));
    const { unmount } = show();
    expect(await screen.findByText('没有还能用的积分包。')).toBeInTheDocument();
    expect(within(screen.getByTestId('studio-packs')).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['来源', '谁的', '日期', '总量', '剩余']);
    await userEvent.click(screen.getByRole('button', { name: '显示已用完的 1 个' }));
    expect(screen.queryByText('没有还能用的积分包。')).toBeNull();
    expect(screen.getByTestId('studio-lot-lot-1')).toBeInTheDocument();
    unmount();
    fetchStudioCredits.mockResolvedValue(credits());
    show();
    await screen.findByTestId('studio-lot-lot-1');
    expect(screen.queryByRole('button', { name: /已用完的/ })).toBeNull();
  });

  it('says there is none when there never was one', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ lots: [] }));
    show();
    expect(await screen.findByText('这里还没有积分包。')).toBeInTheDocument();
  });
});

describe('the ledger (C3)', () => {
  const REAL_TZ = process.env['TZ'];
  afterEach(() => {
    if (REAL_TZ === undefined) delete process.env['TZ'];
    else process.env['TZ'] = REAL_TZ;
  });

  it('splits one UTC day into the two days it was for the user', async () => {
    process.env['TZ'] = 'Asia/Shanghai';
    fetchStudioLedger.mockResolvedValue({ items: [line({ id: 'a', createdAt: '2025-08-20T16:30:00.000Z' }), line({ id: 'b', createdAt: '2025-08-20T15:30:00.000Z' })], nextCursor: null });
    show();
    await screen.findByTestId('studio-ledger-a');
    expect(screen.getAllByTestId('studio-ledger-day').map((day) => day.textContent)).toEqual(['2025年8月21日周四', '2025年8月20日周三']);
    expect(['a', 'b'].map((id) => screen.getByTestId(`studio-ledger-${id}`).querySelector('td')?.textContent)).toEqual(['00:30', '23:30']);
  });

  it('groups lines under the user\'s own days, each with who, where, what and how much', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [
      line({ id: 'a', createdAt: '2026-08-21T12:30:00.000Z' }), line({ id: 'b', createdAt: '2026-08-21T12:00:00.000Z', activity: 'agent_chat', modelName: 'DeepSeek V4.1 Flash' }), line({ id: 'c', createdAt: '2026-08-19T12:00:00.000Z' }),
    ], nextCursor: null });
    show();
    const row = await screen.findByTestId('studio-ledger-a');
    expect(screen.getAllByTestId('studio-ledger-day')).toHaveLength(2);
    expect(row).toHaveTextContent('李静');
    expect(row).toHaveTextContent('夏季广告片');
    expect(row).toHaveTextContent('视频生成');
    expect(row).toHaveTextContent('Seedance 3.0');
    expect([...row.querySelectorAll('td')].at(-1)).toHaveTextContent(/^42.50$/);
    expect(screen.getByTestId('studio-ledger-b')).toHaveTextContent('智能体对话');
    expect(ownDirection(row, '李静')).toEqual({ dir: 'auto', from: '李静' });
    expect(ownDirection(row, '夏季广告片')).toEqual({ dir: 'auto', from: '夏季广告片' });
  });

  it('shows the picture of whoever used the credits and of whose pack it is', async () => {
    const restore = stubImageLoading('load');
    try {
      fetchStudioCredits.mockResolvedValue(credits({ lots: [lot({ buyerAvatarUrl: 'https://img.example/buyer.png' })] }));
      fetchStudioLedger.mockResolvedValue({ items: [line({ actorAvatarUrl: 'https://img.example/actor.png' })], nextCursor: null });
      show();
      for (const [row, picture] of [['studio-ledger-e1', 'actor'], ['studio-lot-lot-1', 'buyer']] as const) {
        const cell = await screen.findByTestId(row);
        await waitFor(() => expect(cell.querySelector('img')?.getAttribute('src'), row).toContain(`https://img.example/${picture}.png`));
      }
    } finally {
      restore();
    }
  });

  it('never shows a model id', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [line({ model: 'nano-banana', modelName: null }), line({ id: 'e2', activity: null, modelName: null, model: 'kling-v2.1' })], nextCursor: null });
    show();
    await screen.findByTestId('studio-ledger-e1');
    expect(document.body.textContent).not.toMatch(/nano-banana|kling/);
    expect(screen.getByTestId('studio-ledger-e2')).toHaveTextContent('其他');
  });

  it('names the model alone when what was done is not known', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [line({ activity: null })], nextCursor: null });
    show();
    const row = await screen.findByTestId('studio-ledger-e1');
    expect(row).toHaveTextContent('Seedance 3.0');
    expect(row).not.toHaveTextContent('其他');
  });

  it('shows what was used and, below it, what of it became debt', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [line({ charged: amount(-4), consumed: amount(-42.5), owed: amount(-38.5) })], nextCursor: null });
    show();
    const row = await screen.findByTestId('studio-ledger-e1');
    expect([...row.querySelectorAll('td')].at(-1)).toHaveTextContent('42.50');
    expect(within(row).getByTestId('studio-ledger-note')).toHaveTextContent('欠账 38.5');
  });

  it('says a run nobody was charged for was not charged', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [line({ charged: amount(0) })], nextCursor: null });
    show();
    expect(within(await screen.findByTestId('studio-ledger-e1')).getByTestId('studio-ledger-note')).toHaveTextContent('未扣费');
  });

  it('writes a repayment as what it was, not as consumption', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [line({ kind: 'debt_repayment', activity: null, modelName: null, model: null, projectId: null, projectName: null, charged: amount(-70.05), consumed: amount(-70.05) })], nextCursor: null });
    show();
    const row = await screen.findByTestId('studio-ledger-e1');
    expect(row).toHaveTextContent('指定积分，抵扣欠账');
    expect(row).toHaveTextContent('70.05 积分');
    const [, , project, what, credits] = row.querySelectorAll('td');
    expect(project).toHaveTextContent(/^—$/);
    expect(what).toHaveTextContent('指定积分，抵扣欠账');
    expect(credits).toHaveTextContent(/^—$/);
  });
});

describe('the ledger\'s pages (C4)', () => {
  it('scrolls with the page rather than in a box of its own', async () => {
    show();
    const row = await screen.findByTestId('studio-ledger-e1');
    expect(row.closest('[data-radix-scroll-area-viewport]')).toBeNull();
    expect(scrollerRef).toHaveBeenCalledWith(null);
  });

  it('reads the next page from the cursor once, and says when there is no more', async () => {
    fetchStudioLedger.mockResolvedValueOnce({ items: [line()], nextCursor: 'next' });
    show();
    await screen.findByTestId('studio-ledger-e1');
    expect(screen.queryByTestId('studio-ledger-end')).toBeNull();
    fetchStudioLedger.mockResolvedValueOnce({ items: [line({ id: 'e2' })], nextCursor: null });
    act(() => watched!.onReachEnd());
    expect(await screen.findByTestId('studio-ledger-e2')).toBeInTheDocument();
    expect(screen.getByTestId('studio-ledger-e1')).toBeInTheDocument();
    expect(fetchStudioLedger).toHaveBeenLastCalledWith('acme', { cursor: 'next' });
    expect(screen.getByTestId('studio-ledger-end')).toBeInTheDocument();
    expect(watched!.enabled).toBe(false);
  });

  it('keeps what it read when a page fails, and reads that page again on the button', async () => {
    fetchStudioLedger.mockResolvedValueOnce({ items: [line()], nextCursor: 'next' });
    show();
    await screen.findByTestId('studio-ledger-e1');
    fetchStudioLedger.mockRejectedValueOnce(new Error('down'));
    act(() => watched!.onReachEnd());
    const failed = await screen.findByTestId('studio-ledger-page-error');
    expect(watched!.failed).toBe(true);
    expect(screen.getByTestId('studio-spendable')).toBeInTheDocument();
    fetchStudioLedger.mockResolvedValueOnce({ items: [line({ id: 'e2' })], nextCursor: null });
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('studio-ledger-e2')).toBeInTheDocument();
  });
});

it('asks for no next page while the ledger is read again: that would cancel the re-read (inner#1045)', async () => {
  fetchStudioLedger.mockResolvedValue({ items: [line()], nextCursor: 'next' });
  const { client } = show();
  await screen.findByTestId('studio-ledger-e1');
  await waitFor(() => expect(watched!.enabled).toBe(true));
  let answer: (value: LedgerPage) => void = () => {};
  fetchStudioLedger.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  act(() => { void client.invalidateQueries({ queryKey: STUDIO_CREDITS_ROOT }); });
  await waitFor(() => expect(watched!.enabled).toBe(false));
  await act(async () => { answer({ items: [line({ id: 'new' }), line()], nextCursor: 'next' }); await Promise.resolve(); });
  await waitFor(() => expect(watched!.enabled).toBe(true));
});

describe('narrowing the ledger (C5)', () => {
  /**
   * Pick one entry of a filter.
   * @param filter - The filter's name.
   * @param option - The entry.
   */
  async function pick(filter: string, option: string): Promise<void> {
    await userEvent.click(await screen.findByRole('combobox', { name: filter }));
    await userEvent.click(await screen.findByRole('option', { name: option }));
  }

  it('narrows by a project and by a member at once, keeping the old lines until the new ones arrive', async () => {
    show();
    await screen.findByTestId('studio-ledger-e1');
    let answer: (value: LedgerPage) => void = () => {};
    fetchStudioLedger.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await pick('项目', '旧片');
    expect(fetchStudioLedger).toHaveBeenLastCalledWith('acme', { projectId: 'p2' });
    expect(screen.getByTestId('studio-ledger-e1')).toBeInTheDocument();
    act(() => answer({ items: [line({ id: 'e9' })], nextCursor: null }));
    expect(await screen.findByTestId('studio-ledger-e9')).toBeInTheDocument();
    await pick('成员', '周也');
    await waitFor(() => expect(fetchStudioLedger).toHaveBeenLastCalledWith('acme', { projectId: 'p2', actorId: 'u-old' }));
    await pick('项目', '全部项目');
    await waitFor(() => expect(fetchStudioLedger).toHaveBeenLastCalledWith('acme', { actorId: 'u-old' }));
  });

  it('lists projects and members by name as the interface language orders them', async () => {
    show();
    await userEvent.click(await screen.findByRole('combobox', { name: '成员' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['全部成员', '阿明', '李静', '周也']);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('combobox', { name: '项目' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['全部项目', '旧片', '夏季广告片']);
  });

  it('says a list is on its way, that it could not be loaded, and reads it again when opened again', async () => {
    let fail: (error: Error) => void = () => {};
    fetchLedgerFilters.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    show();
    await userEvent.click(await screen.findByRole('combobox', { name: '项目' }));
    expect(await screen.findByText('加载中…')).toBeInTheDocument();
    act(() => fail(new Error('down')));
    expect(await screen.findByText('名单没能加载。')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(fetchLedgerFilters).toHaveBeenCalledTimes(1);
    await pick('项目', '旧片');
    expect(fetchLedgerFilters).toHaveBeenCalledTimes(2);
  });

  it('says a list that could not be read again could not be, above the names it had', async () => {
    const { client } = show();
    await screen.findByTestId('studio-ledger-e1');
    fetchLedgerFilters.mockRejectedValue(new Error('down'));
    await act(() => client.invalidateQueries({ queryKey: STUDIO_CREDITS_ROOT }));
    await userEvent.click(screen.getByRole('combobox', { name: '项目' }));
    expect(await screen.findByText('名单没能加载。')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '旧片' })).toBeInTheDocument();
  });

  it('keeps the page and the filters when a selection cannot be read, and reads it again on the button', async () => {
    show();
    await screen.findByTestId('studio-ledger-e1');
    fetchStudioLedger.mockRejectedValueOnce(new Error('down'));
    await pick('项目', '旧片');
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('消耗记录没能加载。');
    for (const id of ['studio-spendable', 'studio-packs', 'spend-caps']) expect(screen.getByTestId(id), id).toBeInTheDocument();
    expect(screen.queryByTestId('studio-ledger-e1')).toBeNull();
    expect(screen.getByRole('combobox', { name: '项目' })).toHaveTextContent('旧片');
    fetchStudioLedger.mockResolvedValueOnce({ items: [line({ id: 'e9' })], nextCursor: null });
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('studio-ledger-e9')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not say there is no more while the old lines wait for a selection\'s own', async () => {
    fetchStudioLedger.mockResolvedValueOnce({ items: [line()], nextCursor: 'next' });
    show();
    await screen.findByTestId('studio-ledger-e1');
    let answer: (value: LedgerPage) => void = () => {};
    fetchStudioLedger.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await pick('项目', '旧片');
    expect(screen.getByTestId('studio-ledger-e1')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-ledger-end')).toBeNull();
    act(() => answer({ items: [line({ id: 'e9' })], nextCursor: null }));
    expect(await screen.findByTestId('studio-ledger-end')).toBeInTheDocument();
  });

  it('reads the ledger alone for a selection: the balance and the packs stay as they were read', async () => {
    fetchStudioLedger.mockImplementation((_slug: string, { cursor }: { cursor?: string }) =>
      Promise.resolve(cursor === undefined ? { items: [line()], nextCursor: 'next' } : { items: [line({ id: 'e2' })], nextCursor: null }));
    show();
    await screen.findByTestId('studio-ledger-e1');
    let nextPage: (value: LedgerPage) => void = () => {};
    fetchStudioLedger.mockImplementationOnce(() => new Promise((resolve) => { nextPage = resolve; }));
    act(() => watched!.onReachEnd());
    await pick('项目', '旧片');
    act(() => nextPage({ items: [line({ id: 'e2' })], nextCursor: null }));
    await pick('项目', '全部项目');
    expect(await screen.findByTestId('studio-ledger-e1')).toBeInTheDocument();
    expect(fetchStudioCredits).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('studio-spendable')).toHaveTextContent('3,120');
  });

  it('shows what a selection last read while it is read again, and says so when it could not be', async () => {
    show();
    await screen.findByTestId('studio-ledger-e1');
    fetchStudioLedger.mockResolvedValueOnce({ items: [line({ id: 'e9' })], nextCursor: null });
    await pick('项目', '旧片');
    await screen.findByTestId('studio-ledger-e9');
    let fail: (error: Error) => void = () => {};
    fetchStudioLedger.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await pick('项目', '全部项目');
    expect(screen.getByTestId('studio-ledger-e1')).toBeInTheDocument();
    act(() => fail(new Error('down')));
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('消耗记录没能加载。');
    expect(screen.queryByTestId('studio-ledger-end')).toBeNull();
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('studio-ledger-e1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('claims nothing about a selection that is still on its way after an empty one', async () => {
    fetchStudioLedger.mockResolvedValueOnce({ items: [], nextCursor: null });
    show();
    expect(await screen.findByText('还没有消耗记录。')).toBeInTheDocument();
    let answer: (value: LedgerPage) => void = () => {};
    fetchStudioLedger.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await pick('项目', '旧片');
    expect(screen.queryByText(/消耗记录。/)).toBeNull();
    expect(screen.getByTestId('studio-ledger-loading')).toBeInTheDocument();
    act(() => answer({ items: [line({ id: 'e9' })], nextCursor: null }));
    expect(await screen.findByTestId('studio-ledger-e9')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-ledger-loading')).toBeNull();
  });

  it('tells an empty selection from an empty ledger', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [], nextCursor: null });
    show();
    expect(await screen.findByText('还没有消耗记录。')).toBeInTheDocument();
    await pick('项目', '旧片');
    expect(await screen.findByText('没有符合筛选条件的消耗记录。')).toBeInTheDocument();
  });
});

describe('a deployment that charges no credits (C8)', () => {
  it('shows one sentence and the ledger, no balance, packs, limits or prompt', async () => {
    fetchStudioCredits.mockResolvedValue(credits({ charging: false, spendable: amount(0), available: amount(0), lots: [] }));
    fetchStudioLedger.mockResolvedValue({ items: [line({ charged: amount(0) })], nextCursor: null });
    show();
    const row = await screen.findByTestId('studio-ledger-e1');
    expect(screen.getByText('这个部署不计积分，生成不受余额限制。下面是消耗记录。')).toBeInTheDocument();
    for (const id of ['studio-spendable', 'studio-credits-notice', 'studio-packs', 'spend-caps']) expect(screen.queryByTestId(id), id).toBeNull();
    expect([...row.querySelectorAll('td')].at(-1)).toHaveTextContent(/^42.50$/);
  });

  it('still says so when the balance cannot be read again', async () => {
    fetchStudioCredits.mockResolvedValueOnce(credits({ charging: false, spendable: amount(0), available: amount(0), lots: [] })).mockRejectedValue(new Error('down'));
    const { client } = show();
    const sentence = '这个部署不计积分，生成不受余额限制。下面是消耗记录。';
    await screen.findByText(sentence);
    await act(() => client.invalidateQueries({ queryKey: STUDIO_CREDITS_ROOT }));
    await waitFor(() => expect(client.getQueryState([...STUDIO_CREDITS_ROOT, 'acme', 'balance'])?.status).toBe('error'));
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('spend-caps')).toBeNull();
  });
});

describe('loading', () => {
  it('says the first read of the balance failed beside the limits and the ledger, and reads it again on the button', async () => {
    fetchStudioCredits.mockRejectedValueOnce(new Error('down'));
    show();
    const failed = await screen.findByRole('alert');
    for (const id of ['spend-caps', 'studio-ledger-e1']) expect(await screen.findByTestId(id), id).toBeInTheDocument();
    for (const id of ['studio-spendable', 'studio-packs']) expect(screen.queryByTestId(id), id).toBeNull();
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('studio-spendable')).toBeInTheDocument();
  });

  it('shows the ledger before the balance is in, and says nothing about charging until it knows', async () => {
    let answer: (value: StudioCreditsView) => void = () => {};
    fetchStudioCredits.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    fetchStudioLedger.mockResolvedValue({ items: [line({ charged: amount(0) })], nextCursor: null });
    show();
    expect(await screen.findByTestId('studio-ledger-e1')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-ledger-note')).toBeNull();
    act(() => answer(credits()));
    expect(await screen.findByTestId('studio-ledger-note')).toBeInTheDocument();
    expect(screen.getByTestId('studio-spendable')).toBeInTheDocument();
  });

  it('says a balance read again could not be, beside the ledger, and reads it again on the button', async () => {
    const client = show().client;
    await screen.findByTestId('studio-ledger-e1');
    fetchStudioCredits.mockRejectedValueOnce(new Error('down'));
    await act(() => client.invalidateQueries({ queryKey: STUDIO_CREDITS_ROOT }));
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('没能加载');
    expect(screen.queryByTestId('studio-spendable')).toBeNull();
    for (const id of ['spend-caps', 'studio-ledger-e1']) expect(screen.getByTestId(id), id).toBeInTheDocument();
    let answer: (value: StudioCreditsView) => void = () => {};
    fetchStudioCredits.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(screen.queryByRole('alert')).toBeNull();
    for (const id of ['studio-spendable', 'studio-packs']) expect(screen.queryByTestId(id), id).toBeNull();
    act(() => answer(credits()));
    expect(await screen.findByTestId('studio-spendable')).toBeInTheDocument();
  });

  it('goes on saying a run was not charged for when the balance cannot be read again', async () => {
    fetchStudioLedger.mockResolvedValue({ items: [line({ charged: amount(0) })], nextCursor: null });
    fetchStudioCredits.mockResolvedValueOnce(credits()).mockRejectedValue(new Error('down'));
    const { client } = show();
    await screen.findByTestId('studio-ledger-note');
    await act(() => client.invalidateQueries({ queryKey: STUDIO_CREDITS_ROOT }));
    await screen.findByRole('alert');
    expect(screen.getByTestId('studio-ledger-note')).toBeInTheDocument();
  });

  it('lists the lines it had while a ledger that could not be read again is retried', async () => {
    const { client } = show();
    await screen.findByTestId('studio-ledger-e1');
    fetchStudioLedger.mockRejectedValueOnce(new Error('down'));
    await act(() => client.invalidateQueries({ queryKey: [...STUDIO_CREDITS_ROOT, 'acme', 'ledger'] }));
    const failed = await screen.findByRole('alert');
    expect(screen.queryByTestId('studio-ledger-e1')).toBeNull();
    fetchStudioLedger.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('studio-ledger-e1')).toBeInTheDocument();
  });

  it('is read again each time the page opens, however short a while ago it was', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    const { unmount } = show(client);
    await screen.findByTestId('studio-spendable');
    await screen.findByTestId('studio-ledger-e1');
    unmount();
    show(client);
    for (const read of [fetchStudioCredits, fetchStudioLedger, fetchLedgerFilters]) await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });
});
