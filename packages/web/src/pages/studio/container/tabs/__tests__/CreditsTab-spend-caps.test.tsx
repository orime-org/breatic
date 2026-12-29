// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The spend caps section of a Studio's credits tab (inner#1968, test spec
 * H-34; the confirmed demo's Studio credits spend limit page).
 *
 * A team studio's admin sees the spend limits section
 * (`studio.container.credits.spendCap.title`): the studio's monthly total, the
 * per-person default, what the studio spent this month, when it resets, and a
 * row per person, marked when they are a Project collaborator or have left,
 * with what they spent and the cap in force,
 * with Set limit… (`spendCap.override`), whose dialog also puts the person
 * back on the default; a former member's row is read-only. A personal studio
 * has no such section; a member who is not admin sees neither the section nor
 * a way to edit.
 *
 * Shape this suite chose where the design names none: the tab reads
 * `GET /studio/:slug/spend-limits` through `apiGet`, and the server's 403 (not
 * admin) or 404 (personal studio) is what hides the section.
 */

import type { CreditDecimal, StudioCreditsView } from '@breatic/shared';

import type { ReactElement } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCurrentUserStore } from '@web/stores/current-user';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import { ApiException } from '@web/data/api/types';
import { toast } from '@web/lib/toast';
import { CreditsTab } from '@web/pages/studio/container/tabs/CreditsTab';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { ownDirection } from '@web/test-utils/own-direction';
import type * as CreditsApi from '@web/data/api/credits';
import type * as RequestApi from '@web/data/api/request';

const fetchStudioCredits = vi.fn();
vi.mock('@web/data/api/credits', async (importOriginal) => ({
  ...(await importOriginal<typeof CreditsApi>()),
  fetchStudioCredits: (...args: unknown[]) => fetchStudioCredits(...args),
  fetchStudioLedger: () => Promise.resolve({ items: [], nextCursor: null }),
  fetchLedgerFilters: () => Promise.resolve({ projects: [], members: [] }),
}));
const spendLimits = vi.fn();
const users = vi.fn((): Promise<unknown[]> => Promise.resolve([]));
const put = vi.fn();
const remove = vi.fn();
vi.mock('@web/data/api/request', async (importOriginal) => {
  const actual = await importOriginal<typeof RequestApi>();
  return {
    ...actual,
    apiGet: (url: string, ...rest: unknown[]) => (/\/spend-limits$/.test(url) ? spendLimits(url) : url === '/users' ? users() : (actual.apiGet as (...a: unknown[]) => unknown)(url, ...rest)),
    apiPut: (...args: unknown[]) => put(...args),
    apiDelete: (...args: unknown[]) => remove(...args),
  };
});
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/lib/use-scrolled-to-end', () => ({
  useScrolledToEnd: () => ({ scrollerRef: () => {}, sentinelRef: () => {} }),
}));

const CREDITS: StudioCreditsView = {
  spendable: '3416.500000' as CreditDecimal,
  debt: '0.000000' as CreditDecimal,
  lots: [],
  ledger: { items: [], nextCursor: null },
};

const LIMITS = {
  memberDefault: '300.000000',
  studioMonthly: '2000.000000',
  monthStart: '2026-11-01T00:00:00.000Z',
  nextResetAt: '2026-12-01T00:00:00.000Z',
  studioSpent: '840.000000',
  members: [
    { userId: 'u1', relation: 'studio_member', override: { monthlyCredits: null }, effective: null, spent: '312.000000' },
    { userId: 'u2', relation: 'studio_member', override: null, effective: '300.000000', spent: '186.500000' },
    { userId: 'u3', relation: 'project_collaborator', override: { monthlyCredits: '500.000000' }, effective: '500.000000', spent: '42.000000' },
    { userId: 'u4', relation: 'studio_member', override: { monthlyCredits: '0.000000' }, effective: '0.000000', spent: '0.000000' },
    { userId: 'u6', relation: 'former', override: null, effective: null, spent: '96.000000' },
  ],
};

/**
 * Render the tab with its providers.
 * @param ui - The tab.
 * @param client - The app's query cache; a fresh one when omitted.
 * @returns The render result.
 */
function renderTab(ui: ReactElement, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })): ReturnType<typeof render> {
  return render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter>{ui}</MemoryRouter></TooltipProvider></QueryClientProvider>);
}

beforeEach(() => {
  setLocale('zh-CN');
  fetchStudioCredits.mockReset();
  fetchStudioCredits.mockResolvedValue(CREDITS);
  spendLimits.mockReset();
  put.mockReset();
  remove.mockReset();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
});
afterEach(() => setLocale('en'));

describe('H-34 the spend caps section', () => {
  it('shows the admin both caps, the month spent, the reset and each member with their relation, spent and cap in force', async () => {
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    expect(await screen.findByText('每月花费上限')).toBeInTheDocument();
    const section = screen.getByTestId('studio-spend-caps');
    expect(section).toHaveTextContent('工作室总额840 / 2,000 积分');
    expect(section).toHaveTextContent('每人默认300 积分');
    expect(section).toHaveTextContent(/2026年1[12]月\d+日 \d\d:\d\d 重置/);
    for (const text of ['成员', '本月已消耗', '上限']) expect(screen.getByRole('columnheader', { name: text })).toBeInTheDocument();
    expect(screen.getByText('项目协作者')).toBeInTheDocument();
    expect(screen.getByText('已退出')).toBeInTheDocument();
    expect(screen.getAllByText('单独设置')).toHaveLength(3);
    expect(screen.getByText('不限')).toBeInTheDocument();
    expect(screen.getByText('0（不能消耗积分）')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '设置上限…' })).toHaveLength(4);
    const former = screen.getByText('已退出').closest('tr')!;
    expect(within(former).queryAllByRole('button')).toHaveLength(0);
  });

  // inner#1968 visual round 1: the spent column lines its decimal points up, and the admin finds their own row.
  it('writes each member\'s spend to two decimals and marks the viewer\'s own row', async () => {
    useCurrentUserStore.getState().setUser({ id: 'u2', name: 'u2', email: 'u2@x.test', personalStudio: null, membershipTier: 'team' });
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    const own = (await screen.findByText('186.50')).closest('tr')!;
    expect(screen.getByText('312.00')).toBeInTheDocument();
    expect(own).toHaveTextContent('（你）');
    expect(screen.getAllByText('（你）')).toHaveLength(1);
  });

  // inner#1968 visual round 2: one action per row keeps every row one line high in every language.
  it('gives each current member one action, the own-limit dialog', async () => {
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await screen.findByText('每月花费上限');
    const rows = screen.getAllByRole('row').filter((row) => within(row).queryAllByRole('button').length > 0);
    expect(rows.map((row) => within(row).getAllByRole('button').length)).toEqual([1, 1, 1, 1]);
  });

  // inner#1680, C7: the figures stand in the section and are changed only from a dialog.
  it('holds no box to type in until Edit opens the two limits', async () => {
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await screen.findByText('每月花费上限');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '修改' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('textbox').map((box) => (box as HTMLInputElement).value)).toEqual(['2000', '300']);
    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(put).not.toHaveBeenCalled();
  });

  it.each([['1999.990000', false], ['2000.000000', true]])('marks the total at its limit once %s of 2000 is used: %s', async (studioSpent, capped) => {
    spendLimits.mockResolvedValue({ ...LIMITS, studioSpent });
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    const figure = await screen.findByText(/ \/ 2,000 积分/);
    expect(figure.classList.contains('text-status-error')).toBe(capped);
  });

  it('writes a total without a limit as such, with no bar', async () => {
    spendLimits.mockResolvedValue({ ...LIMITS, studioMonthly: null });
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    expect(await screen.findByText('840，不限')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  // inner#1968 visual round 2: a name cut short shows in full under the pointer.
  it('shows a member\'s whole name when the pointer rests on it', async () => {
    const long = 'alexandria-montgomery-fitzwilliam-the-third';
    users.mockResolvedValueOnce([{ id: 'u3', email: 'a@x.test', username: long, avatar_url: null }]);
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await userEvent.hover(await screen.findByText(long));
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent(long);
    expect(ownDirection(tip, long).dir).toBe('auto');
  });

  it('cuts a member\'s name at the end of its own words (inner#2466)', async () => {
    users.mockResolvedValueOnce([{ id: 'u3', email: 'a@x.test', username: 'alexandria', avatar_url: null }]);
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    expect(ownDirection((await screen.findByText('alexandria')).closest('td')!, 'alexandria')).toEqual({ dir: 'auto', from: 'alexandria' });
  });

  it('shows nothing of it in a personal studio', async () => {
    spendLimits.mockRejectedValue(new ApiException({ status: 404, message: 'not found', fromServer: true }));
    renderTab(<CreditsTab slug='me' scroller={null} />);
    await screen.findByTestId('studio-spendable');
    await waitFor(() => expect(spendLimits).toHaveBeenCalled());
    expect(screen.queryByText('每月花费上限')).not.toBeInTheDocument();
  });

  it('shows a member who is not admin neither the section nor a way to edit', async () => {
    spendLimits.mockRejectedValue(new ApiException({ status: 403, message: 'forbidden', fromServer: true }));
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await screen.findByTestId('studio-spendable');
    await waitFor(() => expect(spendLimits).toHaveBeenCalled());
    expect(screen.queryByText('每月花费上限')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '设置上限…' })).not.toBeInTheDocument();
  });
});

describe('the spend caps section when it cannot be read', () => {
  it('says so and reads again on Try again, for an answer other than 403 or 404', async () => {
    spendLimits.mockRejectedValueOnce(new ApiException({ status: 502, message: 'bad gateway', fromServer: false }));
    let answer: (value: unknown) => void = () => {};
    spendLimits.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    expect(await screen.findByText('无法加载花费上限。')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('studio-spend-caps-loading')).toBeInTheDocument();
    act(() => answer(LIMITS));
    expect(await screen.findByText('工作室总额')).toBeInTheDocument();
  });

  it('says so when the limits just saved cannot be read back, and shows them on Try again', async () => {
    spendLimits.mockResolvedValueOnce(LIMITS).mockRejectedValueOnce(new ApiException({ status: 502, message: 'down' }));
    put.mockResolvedValue({});
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await userEvent.click(within(await screen.findByTestId('studio-spend-caps')).getByRole('button', { name: '修改' }));
    const box = within(screen.getByRole('dialog')).getAllByRole('textbox')[0]!;
    await userEvent.clear(box);
    await userEvent.type(box, '5000');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '保存' }));
    const failed = await screen.findByTestId('studio-spend-caps-error');
    expect(screen.queryByTestId('studio-spend-caps')).toBeNull();
    const again = Promise.withResolvers<typeof LIMITS>();
    spendLimits.mockReturnValueOnce(again.promise);
    await userEvent.click(within(failed).getByRole('button', { name: '重试' }));
    // Until they are read the old limits stay away: a dialog opened on them would write them back.
    expect(screen.queryByTestId('studio-spend-caps-error')).toBeNull();
    expect(screen.getByTestId('studio-spend-caps-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-spend-caps')).toBeNull();
    again.resolve({ ...LIMITS, studioMonthly: '5000.000000' });
    expect(await screen.findByText('840 / 5,000 积分')).toBeInTheDocument();
  });

  it('keeps the dialog the admin is typing in when a re-read fails under it', async () => {
    spendLimits.mockResolvedValueOnce(LIMITS).mockRejectedValue(new ApiException({ status: 502, message: 'down' }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderTab(<CreditsTab slug='acme' scroller={null} />, client);
    await userEvent.click(within(await screen.findByTestId('studio-spend-caps')).getByRole('button', { name: '修改' }));
    await act(async () => {
      await client.invalidateQueries();
      // The page hears of the answer one task later.
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });
    expect(spendLimits).toHaveBeenCalledTimes(2);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
    expect(await screen.findByTestId('studio-spend-caps-error')).toBeInTheDocument();
  });

  it('is read again each time the tab opens, however short a while ago it was', async () => {
    spendLimits.mockResolvedValue(LIMITS);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    const tab = <QueryClientProvider client={client}><TooltipProvider><MemoryRouter><CreditsTab slug='acme' scroller={null} /></MemoryRouter></TooltipProvider></QueryClientProvider>;
    const { unmount } = render(tab);
    await screen.findByText('工作室总额');
    unmount();
    render(tab);
    await waitFor(() => expect(spendLimits).toHaveBeenCalledTimes(2));
  });
});

describe('the own-limit dialog', () => {
  /**
   * Open one member's own-limit dialog.
   * @param memberDefault - The per-person default the studio has.
   * @returns The dialog.
   */
  async function openDialog(memberDefault: string | null): Promise<HTMLElement> {
    spendLimits.mockResolvedValue({ ...LIMITS, memberDefault });
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    const [first] = await screen.findAllByRole('button', { name: '设置上限…' });
    await userEvent.click(first!);
    return screen.findByRole('dialog');
  }

  // inner#1968 visual round 2: the default is one of the dialog's choices.
  it('opens on the default for a person without a limit of their own, on their own limit otherwise', async () => {
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    const [own, onDefault] = await screen.findAllByRole('button', { name: '设置上限…' });
    await userEvent.click(onDefault!);
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: '使用默认（300 积分）' })).toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(own!);
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: '不限' })).toBeChecked();
  });

  it('puts a person back on the default from the dialog, waiting on Save until the answer is in', async () => {
    let answer: () => void = () => {};
    remove.mockImplementation(() => new Promise<void>((resolve) => { answer = resolve; }));
    const dialog = await openDialog('300.000000');
    await userEvent.click(within(dialog).getByRole('radio', { name: '使用默认（300 积分）' }));
    const save = within(dialog).getByRole('button', { name: '保存' });
    await userEvent.click(save);
    await waitFor(() => expect(remove).toHaveBeenCalledWith('/studio/acme/members/u1/spend-limit'));
    expect(put).not.toHaveBeenCalled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    await act(async () => { answer(); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('sends nothing for a person already on the default', async () => {
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    const [, onDefault] = await screen.findAllByRole('button', { name: '设置上限…' });
    await userEvent.click(onDefault!);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(remove).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('sets its options inside the padded body, not against the border', async () => {
    const dialog = await openDialog('300.000000');
    const group = within(dialog).getByRole('radiogroup');
    // DialogBody's own padding, the inset the title and hint above it share.
    expect(group.parentElement).toHaveClass('px-4');
  });

  it.each([
    ['300.000000', '现在默认 300 积分'],
    [null, '现在默认 不限'],
    ['0.000000', '现在默认 0（不能消耗积分）'],
  ])('names the current default %s in its hint', async (memberDefault, text) => {
    const dialog = await openDialog(memberDefault);
    expect(within(dialog).getByText(new RegExp(text.replace(/[()（）]/g, '.')))).toBeInTheDocument();
  });
});

describe('editing the two limits', () => {
  /**
   * Show the section and type an amount into the Studio's total.
   * @param text - What the admin types.
   * @returns The total's input.
   */
  async function typeStudioTotal(text: string): Promise<HTMLElement> {
    spendLimits.mockResolvedValue(LIMITS);
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await userEvent.click(await screen.findByRole('button', { name: '修改' }));
    const [total] = screen.getAllByRole('textbox');
    await userEvent.clear(total!);
    if (text !== '') await userEvent.type(total!, text);
    return total!;
  }

  it.each(['-1', '1e3', '0x10', '10.001', '1,0,0', '10,00', '1000000001', ''])('says why %j cannot be saved and sends nothing', async (text) => {
    await typeStudioTotal(text);
    const save = screen.getByRole('button', { name: '保存' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(save);
    expect(put).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith('请输入 0 到 1,000,000,000 之间的积分，最多两位小数。');
  });

  it('sends an amount with two decimals as it shows', async () => {
    put.mockResolvedValue({});
    await typeStudioTotal('10.05');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/studio/acme/spend-limits', { studioMonthly: 10.05, memberDefault: 300 }));
  });

  // The page shows every amount with thousands separators, so an amount typed
  // the same way is the same amount.
  it.each([['1,000', 1000], ['1,234.5', 1234.5], ['1,000,000,000', 1000000000]])('sends %j typed with thousands separators as %d', async (text, credits) => {
    put.mockResolvedValue({});
    await typeStudioTotal(text);
    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/studio/acme/spend-limits', { studioMonthly: credits, memberDefault: 300 }));
  });

  it('counts a total typed as the same amount as unchanged', async () => {
    await typeStudioTotal('2000.0');
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('says the server\'s own sentence when the server refuses the save', async () => {
    put.mockRejectedValue(new ApiException({ status: 422, message: 'The server says no.', fromServer: true }));
    await typeStudioTotal('500');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The server says no.'));
  });

  it('closes once the limits are saved and shows the new ones', async () => {
    put.mockResolvedValue({});
    await typeStudioTotal('500');
    spendLimits.mockResolvedValue({ ...LIMITS, studioMonthly: '500.000000' });
    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('840 / 500 积分')).toBeInTheDocument();
  });
});

// inner#2466: a German reads 1.234,5 where an American reads 1,234.5, and saving a limit nobody touched changed it.
describe('a limit in the interface language', () => {
  const CAP = 'studio.container.credits.spendCap';

  /**
   * Show the section in a language, with u3 holding a limit of their own, and open the two limits.
   * @param locale - The interface language.
   * @param own - The Studio's total and u3's own limit.
   * @param memberDefault - The per-person default.
   * @returns The Studio total's box.
   */
  async function showIn(locale: string, own = '2000.000000', memberDefault: string | null = LIMITS.memberDefault): Promise<HTMLElement> {
    setLocale(locale);
    put.mockResolvedValue({});
    spendLimits.mockResolvedValue({
      ...LIMITS,
      memberDefault,
      studioMonthly: own,
      members: LIMITS.members.map((m) => (m.userId === 'u3' ? { ...m, override: { monthlyCredits: own }, effective: own } : m)),
    });
    renderTab(<CreditsTab slug='acme' scroller={null} />);
    await screen.findByTestId('studio-spend-caps');
    await userEvent.click(screen.getByRole('button', { name: t(`${CAP}.edit`) }));
    return screen.getByRole('textbox', { name: t(`${CAP}.studioMonthly`) });
  }

  /**
   * Close the two limits and open u3's own-limit dialog.
   * @returns The dialog.
   */
  async function openOwn(): Promise<HTMLElement> {
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('common.cancel') }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getAllByRole('button', { name: t(`${CAP}.override`) })[2]!);
    return screen.findByRole('dialog');
  }

  /**
   * Replace what a box holds.
   * @param box - The box.
   * @param text - What the admin types.
   */
  async function retype(box: HTMLElement, text: string): Promise<void> {
    await userEvent.clear(box);
    await userEvent.type(box, text);
  }

  const STORED: [string, string][] = [['12.340000', '12.34'], ['25000.000000', '25000'], ['1.500000', '1.5'], ['1234567.890000', '1234567.89']];
  /** The languages that write a comma before the decimals; a point in one of their boxes would be read back as a group mark. */
  const COMMA: readonly string[] = ['de', 'fr', 'es', 'pt-BR', 'ru', 'uk', 'tr'];

  it.each(INTERFACE_LOCALE_CODES.flatMap((locale) => STORED.map(([stored, shown]) => [locale, stored, COMMA.includes(locale) ? shown.replace('.', ',') : shown] as const)))(
    'in %s opens a stored %s as %s, for the Studio and for a person, with nothing to save', async (locale, stored, shown) => {
      expect(await showIn(locale, stored)).toHaveValue(shown);
      expect(screen.getByRole('button', { name: t(`${CAP}.save`) })).toBeDisabled();
      expect(within(await openOwn()).getByRole('textbox')).toHaveValue(shown);
    });

  it.each([['12.340000', 12.34], ['25000.000000', 25000], ['1.500000', 1.5]] as const)('in German saves a person\'s untouched %s as %d', async (stored, credits) => {
    await showIn('de', stored);
    await userEvent.click(within(await openOwn()).getByRole('button', { name: t(`${CAP}.save`) }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.lastCall?.[0]).toBe('/studio/acme/members/u3/spend-limit');
    expect(Object.values(put.mock.lastCall?.[1] as object)).toEqual([credits]);
  });

  it('in German takes one more digit after an opened 12.34 as a third decimal, never as thousands', async () => {
    const box = await showIn('de', '12.340000');
    await userEvent.type(box, '5');
    await userEvent.click(screen.getByRole('button', { name: t(`${CAP}.save`) }));
    expect(put).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('takes an amount typed with an Arabic keyboard\'s digits', async () => {
    await retype(await showIn('ar'), '١٢٥٫٥');
    await userEvent.click(screen.getByRole('button', { name: t(`${CAP}.save`) }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/studio/acme/spend-limits', { studioMonthly: 125.5, memberDefault: 300 }));
  });

  const TYPED: [string, string, number][] = [
    ['de', '25.000', 25000], ['de', '1.234,5', 1234.5], ['de', '12.34', 12.34], ['de', '12,5', 12.5], ['de', '1.000.000,25', 1000000.25], ['de', '1234,56', 1234.56], ['de', '7', 7],
    ['es', '25.000', 25000], ['es', '12,5', 12.5], ['pt-BR', '1.234,5', 1234.5], ['tr', '1.234,5', 1234.5],
    ['fr', '25 000', 25000], ['fr', '25\u00a0000', 25000], ['fr', '1\u202f234,5', 1234.5], ['fr', '12.34', 12.34],
    ['ru', '25 000', 25000], ['ru', '1\u00a0234,56', 1234.56], ['uk', '25\u202f000', 25000], ['uk', '12,5', 12.5],
    ['en', '1,234.5', 1234.5], ['en', '25,000', 25000], ['ar', '1,234.5', 1234.5], ['th', '1,234.5', 1234.5],
  ];

  it.each(TYPED)('in %s takes %j for the Studio as %d', async (locale, text, credits) => {
    await retype(await showIn(locale), text);
    await userEvent.click(screen.getByRole('button', { name: t(`${CAP}.save`) }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/studio/acme/spend-limits', { studioMonthly: credits, memberDefault: 300 }));
  });

  it.each(TYPED.filter(([locale]) => locale === 'de' || locale === 'fr' || locale === 'en'))('in %s takes %j for a person as %d', async (locale, text, credits) => {
    await showIn(locale);
    const dialog = await openOwn();
    await retype(within(dialog).getByRole('textbox'), text);
    await userEvent.click(within(dialog).getByRole('button', { name: t(`${CAP}.save`) }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(Object.values(put.mock.lastCall?.[1] as object)).toEqual([credits]);
  });

  it.each([
    // The other language's group mark, a wrong group, more than two decimals, two decimal marks, words.
    ['en', '1,5'], ['en', '12,34'], ['zh-CN', '1,5'], ['ar', '1,5'], ['th', '12,5'],
    ['de', '1,234.5'], ['de', '12,345'], ['de', '1.23.4'], ['de', '1.2345'], ['de', '1,2,3'], ['de', '25 000'], ['de', '-1'], ['de', '1e3'],
    ['fr', '25 00'], ['fr', '12,345'], ['fr', '1.234,5'], ['ru', '1 23'],
  ])('in %s refuses %j and sends nothing', async (locale, text) => {
    await retype(await showIn(locale), text);
    const save = screen.getByRole('button', { name: t(`${CAP}.save`) });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(save);
    expect(put).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  describe('when the language changes while it is open', () => {
    const saveButton = (root: HTMLElement = document.body): HTMLElement => within(root).getByRole('button', { name: t(`${CAP}.save`) });
    const box = (name: string): HTMLElement => screen.getByRole('textbox', { name: t(`${CAP}.${name}`) });

    /**
     * Pick another interface language on the open page.
     * @param locale - The language.
     */
    function changeTo(locale: string): void {
      act(() => { setLocale(locale); });
    }

    it.each([['de', 'en', '2000.5', '12.34'], ['en', 'de', '2000,5', '12,34']])('from %s to %s writes both stored limits the new way, with nothing to save', async (from, to, studio, member) => {
      await showIn(from, '2000.500000', '12.340000');

      changeTo(to);

      expect(box('studioMonthly')).toHaveValue(studio);
      expect(box('memberDefault')).toHaveValue(member);
      expect(saveButton()).toBeDisabled();
      expect(saveButton()).not.toHaveAttribute('aria-disabled');
    });

    // 25.000 is twenty-five thousand in German and twenty-five in English.
    it.each([['25.000', '25000', 25000], ['1.234,5', '1234.5', 1234.5], ['12,5', '12.5', 12.5]])('keeps an unsaved %s typed in German as %s in English', async (typed, shown, credits) => {
      await retype(await showIn('de'), typed);

      changeTo('en');

      expect(box('studioMonthly')).toHaveValue(shown);
      expect(box('memberDefault')).toHaveValue('300');
      expect(saveButton()).toBeEnabled();
      expect(saveButton()).not.toHaveAttribute('aria-disabled');
      await userEvent.click(saveButton());
      await waitFor(() => expect(put).toHaveBeenCalledExactlyOnceWith('/studio/acme/spend-limits', { studioMonthly: credits, memberDefault: 300 }));
    });

    it('keeps an unsaved per-person default the same way', async () => {
      await showIn('de');
      await retype(box('memberDefault'), '1.234,5');

      changeTo('en');

      expect(box('memberDefault')).toHaveValue('1234.5');
      expect(box('studioMonthly')).toHaveValue('2000');
      await userEvent.click(saveButton());
      await waitFor(() => expect(put).toHaveBeenCalledExactlyOnceWith('/studio/acme/spend-limits', { studioMonthly: 2000, memberDefault: 1234.5 }));
    });

    it('keeps an unsaved choice of no limit', async () => {
      await showIn('de');
      await userEvent.click(screen.getAllByRole('radio', { name: t(`${CAP}.unlimited`) })[0]!);

      changeTo('en');

      expect(screen.getAllByRole('radio', { name: t(`${CAP}.unlimited`) })[0]).toBeChecked();
      expect(saveButton()).toBeEnabled();
    });

    it.each(['-1', '1e3', 'abc'])('leaves a refused %j as it was typed, for the Studio and for a person', async (typed) => {
      await retype(await showIn('de'), typed);
      changeTo('en');
      expect(box('studioMonthly')).toHaveValue(typed);
      expect(saveButton()).toHaveAttribute('aria-disabled', 'true');

      const dialog = await openOwn();
      await retype(within(dialog).getByRole('textbox'), typed);
      changeTo('de');
      expect(within(dialog).getByRole('textbox')).toHaveValue(typed);
      expect(saveButton(dialog)).toHaveAttribute('aria-disabled', 'true');
    });

    it('writes a person\'s stored limit the new way, and saves it as it was', async () => {
      await showIn('de', '1234.500000');
      const dialog = await openOwn();
      expect(within(dialog).getByRole('textbox')).toHaveValue('1234,5');

      changeTo('en');

      expect(within(dialog).getByRole('textbox')).toHaveValue('1234.5');
      expect(saveButton(dialog)).not.toHaveAttribute('aria-disabled');
      await userEvent.click(saveButton(dialog));
      await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
      expect(Object.values(put.mock.lastCall?.[1] as object)).toEqual([1234.5]);
    });

    it('keeps an unsaved limit of a person', async () => {
      await showIn('de');
      const dialog = await openOwn();
      await retype(within(dialog).getByRole('textbox'), '25.000');

      changeTo('en');

      expect(within(dialog).getByRole('textbox')).toHaveValue('25000');
      await userEvent.click(saveButton(dialog));
      await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
      expect(Object.values(put.mock.lastCall?.[1] as object)).toEqual([25000]);
    });
  });
});
