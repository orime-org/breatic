// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An auto-renewing membership is confirmed before anything is charged (inner#1058, acceptance 1-3 and 10): the dialog
 * shows what is paid today, what is paid every period and when, the refund rule and the two sentences agreed to, all
 * from the billing service's quote; both boxes start unticked and both are needed; the request names the quote it was
 * confirmed on. A quote that cannot be read, or that no longer holds, is asked for again.
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import type { AccountMembership, MembershipLimits, SubscriptionQuote, SubscriptionSummary } from '@breatic/shared';

import { ApiException } from '@web/data/api/types';
import { MembershipConfirmDialog } from '@web/features/membership/MembershipConfirmDialog';
import { MembershipPanel } from '@web/features/membership/MembershipPanel';
import { membershipQueryKey } from '@web/features/membership/membership-query';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';

const membershipMock = vi.fn();
vi.mock('@web/data/api/account', () => ({
  accountApi: {
    membership: (): Promise<AccountMembership> => membershipMock(),
  },
}));

const api = vi.hoisted(() => ({
  quoteSubscription: vi.fn(),
  startSubscriptionCheckout: vi.fn(),
  changeSubscriptionPlan: vi.fn(),
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
  confirmMembershipCheckout: vi.fn(),
}));
vi.mock('@web/data/api/subscription', () => api);
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const HREF = 'https://app.test/s/mine';
const STRIPE = 'https://checkout.stripe.example/c/pay/abc';
const QUOTED_AT = 1_798_113_600;
const TEXTS = {
  start: '我要求会员立即开始；**已经开始的计费周期不退款**。',
  autorenew: '我同意会员在 **2027年1月24日** 及此后每个周期自动续订。',
  refund: '可以随时取消，取消后不再扣费；已经开始的计费周期不退款。',
};

let assign: ReturnType<typeof vi.fn>;
let replace: ReturnType<typeof vi.fn>;

/**
 * One tier's ceilings.
 * @returns All seven.
 */
function limits(): MembershipLimits {
  return { team_studios: 1, projects_per_studio: 100, concurrent_editors: 6, studio_members: 10, project_members: 12, storage_bytes: 200, running_tasks_per_user: 5 };
}

/**
 * The panel's answer on a deployment that sells auto-renewing memberships.
 * @param subscription - The subscription fields a case changes.
 * @param tier - The tier in force.
 * @returns The answer.
 */
function answer(subscription: Partial<SubscriptionSummary> = {}, tier: 'base' | 'pro' = 'pro'): AccountMembership {
  return {
    tier,
    limits: limits(),
    usage: { teamStudios: 0, storageBytes: 1 },
    storageLimitBytes: 200,
    catalog: [
      { tier: 'base', limits: limits(), prices: { month: null, year: null } },
      { tier: 'pro', limits: limits(), prices: { month: { priceCents: 1999, currency: 'usd' }, year: { priceCents: 19999, currency: 'usd' } } },
      { tier: 'team', limits: limits(), prices: { month: { priceCents: 7999, currency: 'usd' }, year: { priceCents: 79999, currency: 'usd' } } },
    ],
    subscription: {
      state: 'active',
      tier: 'pro',
      period: 'month',
      currentPeriodEnd: '2027-01-13T12:00:00.000Z',
      cancelAtPeriodEnd: false,
      payableInvoiceUrl: null,
      ...subscription,
    },
  };
}

/** An account that holds no membership. */
const FIRST_TIME = answer({ state: 'none', tier: 'base', period: null, currentPeriodEnd: null }, 'base');

/** The quote for a first PRO month. */
const START: SubscriptionQuote = {
  kind: 'start',
  dueNow: { listCents: 1999, discountedCents: null },
  renewal: { priceCents: 1999, currency: 'usd' },
  nextChargeAt: '2027-01-24T12:00:00.000Z',
  texts: TEXTS,
  quotedAt: QUOTED_AT,
};

/** The quote for PRO monthly moving to Team monthly. */
const CHANGE: Extract<SubscriptionQuote, { kind: 'change' }> = {
  kind: 'change',
  from: { tier: 'pro', period: 'month' },
  dueNow: { totalCents: 4181, taxCents: 310, dueCents: 4181, belowMinimum: false },
  renewal: { priceCents: 7999, currency: 'usd' },
  nextChargeAt: '2027-01-13T12:00:00.000Z',
  resumesRenewal: false,
  texts: TEXTS,
  quotedAt: QUOTED_AT,
};

/**
 * Open the panel over one answer and press a tier's button.
 * @param value - The panel's answer.
 * @param tier - Whose button.
 * @param period - The period to look at first, when not the one the panel opens on.
 * @param retry - How often the client asks again for a read that failed.
 * @returns The user driving the page.
 */
async function press(value: AccountMembership, tier: 'pro' | 'team', period?: 'month' | 'year', retry: false | number = false): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  membershipMock.mockResolvedValue(value);
  const client = new QueryClient({ defaultOptions: { queries: { retry } } });
  render(
    <QueryClientProvider client={client}>
      <MembershipPanel open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
  if (period !== undefined) await user.click(await screen.findByTestId(`membership-period-${period}`));
  await user.click(await screen.findByTestId(`membership-choose-${tier}`));
  return user;
}

/**
 * Tick both boxes of the open confirmation and pay.
 * @param user - The user driving the page.
 * @returns The same user.
 */
async function agreeAndPay(user: ReturnType<typeof userEvent.setup>): Promise<ReturnType<typeof userEvent.setup>> {
  await user.click(await screen.findByTestId('membership-consent-start'));
  await user.click(screen.getByTestId('membership-consent-renew'));
  await user.click(screen.getByTestId('membership-pay'));
  return user;
}

/**
 * The rows of the open dialog, name to value.
 * @returns The rows, in order.
 */
function rows(): Array<[string, string]> {
  const names = [...screen.getByTestId('membership-quote').querySelectorAll('dt')].map((e) => e.textContent ?? '');
  const values = [...screen.getByTestId('membership-quote').querySelectorAll('dd')].map((e) => e.textContent ?? '');
  return names.map((name, i) => [name, values[i] ?? '']);
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(api)) fn.mockReset();
  membershipMock.mockReset();
  assign = vi.fn();
  replace = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, href: HREF, assign, replace } as never);
  useCurrentUserStore.getState().setUser({ id: 'u-auto', name: 'u', email: 'u@x.test', personalStudio: null, membershipTier: 'pro' });
  setLocale('zh-CN');
});
afterEach(() => {
  cleanup();
  setLocale('en');
  vi.restoreAllMocks();
  useCurrentUserStore.getState().clear();
  onlineManager.setOnline(true);
});

describe('a first purchase', () => {
  it('states the price, the next charge, the refund rule and both sentences before anything is sent', async () => {
    api.quoteSubscription.mockResolvedValue(START);
    await press(FIRST_TIME, 'pro', 'month');

    const dialog = await screen.findByRole('dialog', { name: '购买专业版' });
    await within(dialog).findByTestId('membership-quote');
    expect(api.quoteSubscription).toHaveBeenCalledWith({ tier: 'pro', period: 'month' });
    expect(rows()).toEqual([
      ['会员', '专业版 · 月付'],
      ['价格', 'US$19.99 / 月'],
      ['下次扣款', '2027年1月24日'],
    ]);
    expect(within(dialog).getByText('标价不含税。结账页面会显示加上当地税额后的最终金额。')).toBeTruthy();
    expect(within(dialog).getByText(TEXTS.refund)).toBeTruthy();
    expect(within(dialog).getByTestId('membership-consent-start').closest('label')?.textContent).toBe('我要求会员立即开始；已经开始的计费周期不退款。');
    expect(within(dialog).getByTestId('membership-consent-renew').closest('label')?.textContent).toBe('我同意会员在 2027年1月24日 及此后每个周期自动续订。');
    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('writes the discounted first period apart from what follows', async () => {
    api.quoteSubscription.mockResolvedValue({
      ...START,
      dueNow: { listCents: 19999, discountedCents: 17999 },
      renewal: { priceCents: 19999, currency: 'usd' },
      nextChargeAt: '2027-12-24T12:00:00.000Z',
    });
    await press(FIRST_TIME, 'pro', 'year');

    await screen.findByTestId('membership-quote');
    expect(rows()).toEqual([
      ['会员', '专业版 · 年付'],
      ['首年价格', 'US$179.99（已减 10%）'],
      ['之后每年', 'US$199.99 / 年'],
      ['下次扣款', '2027年12月24日'],
    ]);
  });

  it.each([
    ['membership-consent-start', 'membership-consent-renew'],
    ['membership-consent-renew', 'membership-consent-start'],
  ])('needs both boxes, %s alone is not enough', async (first, second) => {
    api.quoteSubscription.mockResolvedValue(START);
    api.startSubscriptionCheckout.mockResolvedValue({ url: STRIPE });
    const user = await press(FIRST_TIME, 'pro', 'month');

    const pay = await screen.findByTestId('membership-pay');
    await screen.findByTestId('membership-quote');
    expect(screen.getByTestId(first)).toHaveAttribute('data-state', 'unchecked');
    expect(screen.getByTestId(second)).toHaveAttribute('data-state', 'unchecked');
    expect(pay).toBeDisabled();
    await user.click(screen.getByTestId(first));
    expect(pay).toBeDisabled();
    await user.click(screen.getByTestId(second));
    expect(pay).toBeEnabled();
    expect(pay.textContent).toBe('去付款');
    await user.click(pay);

    await waitFor(() => expect(assign).toHaveBeenCalledWith(STRIPE));
    expect(api.startSubscriptionCheckout).toHaveBeenCalledTimes(1);
    expect(api.startSubscriptionCheckout).toHaveBeenCalledWith({ tier: 'pro', period: 'month' }, HREF, expect.any(String), { consented: true, quoted_at: QUOTED_AT });
  });

  it('opens unticked and asks for a new quote every time', async () => {
    api.quoteSubscription.mockResolvedValue(START);
    const user = await press(FIRST_TIME, 'pro', 'month');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());

    await user.click(screen.getByTestId('membership-choose-pro'));

    expect(await screen.findByTestId('membership-consent-start')).toHaveAttribute('data-state', 'unchecked');
    expect(screen.getByTestId('membership-consent-renew')).toHaveAttribute('data-state', 'unchecked');
    expect(screen.getByTestId('membership-pay')).toBeDisabled();
    expect(api.quoteSubscription).toHaveBeenCalledTimes(2);
  });
});

describe('a plan change', () => {
  it('shows what is charged today and sends the amount that was shown', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    const user = await press(answer(), 'team');

    await screen.findByRole('dialog', { name: '升级到团队版' });
    await screen.findByTestId('membership-quote');
    expect(rows()).toEqual([
      ['会员', '专业版 · 月付 → 团队版 · 月付'],
      ['今天扣款', 'US$41.81'],
      ['其中税费', 'US$3.10'],
      ['之后每月', 'US$79.99 / 月'],
      ['下次扣款', '2027年1月13日'],
    ]);
    expect(screen.getByText('今天只补这个周期剩余时间的差价，从你保存的付款方式扣。')).toBeTruthy();
    expect(screen.queryByText(/你之前安排了取消/)).toBeNull();
    const pay = screen.getByTestId('membership-pay');
    expect(pay.textContent).toBe('确认并付款 US$41.81');
    expect(api.changeSubscriptionPlan).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(pay);

    await waitFor(() => expect(vi.mocked(toast.success).mock.calls).toEqual([['会员更改已完成。']]));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1);
    expect(api.changeSubscriptionPlan).toHaveBeenCalledWith({ tier: 'team', period: 'month' }, expect.any(String), { consented: true, quoted_at: QUOTED_AT, due_cents: 4181 });
  });

  it('names a move to yearly on the same tier for what it is', async () => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, dueNow: { totalCents: 20206, taxCents: 1497, dueCents: 20206, belowMinimum: false }, renewal: { priceCents: 19999, currency: 'usd' }, nextChargeAt: '2027-12-24T12:00:00.000Z' });
    await press(answer(), 'pro', 'year');

    await screen.findByRole('dialog', { name: '改为年付' });
    await screen.findByTestId('membership-quote');
    expect(rows()[0]).toEqual(['会员', '专业版 · 月付 → 专业版 · 年付']);
    expect(rows()[3]).toEqual(['之后每年', 'US$199.99 / 年']);
    expect(screen.getByText('这个月没用完的钱已经抵扣，从你保存的付款方式扣。')).toBeTruthy();
    expect(screen.getByTestId('membership-pay').textContent).toBe('确认并付款 US$202.06');
  });

  it('says a scheduled cancellation is taken back once the payment succeeds', async () => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, resumesRenewal: true });
    await press(answer({ state: 'cancelling', cancelAtPeriodEnd: true }), 'team');

    await screen.findByTestId('membership-quote');
    expect(screen.getByText('你之前安排了取消。付款成功后会员恢复自动续费。')).toBeTruthy();
  });

  it('says a scheduled cancellation is taken back on confirming when nothing is charged today', async () => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, resumesRenewal: true, dueNow: { totalCents: 4181, taxCents: 310, dueCents: 0, belowMinimum: false } });
    await press(answer({ state: 'cancelling', cancelAtPeriodEnd: true }), 'team');

    await screen.findByTestId('membership-quote');
    expect(screen.getByText('你之前安排了取消。确认后会员恢复自动续费。')).toBeTruthy();
    expect(screen.queryByText(/付款成功后/)).toBeNull();
  });

  it('says a difference below the smallest charge goes on the next bill', async () => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, dueNow: { totalCents: 8, taxCents: 0, dueCents: 8, belowMinimum: true } });
    api.changeSubscriptionPlan.mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    const user = await press(answer(), 'team');

    await screen.findByTestId('membership-quote');
    expect(rows().slice(1, 3)).toEqual([
      ['今天扣款', 'US$0.00'],
      ['加到下一期账单', 'US$0.08'],
    ]);
    expect(screen.getByText('要付的金额低于最低扣款额，今天不扣款，US$0.08 加到下一期账单。')).toBeTruthy();
    const pay = screen.getByTestId('membership-pay');
    expect(pay.textContent).toBe('确认升级');
    await user.click(screen.getByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(pay);
    await waitFor(() => expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1));
    expect(api.changeSubscriptionPlan.mock.calls[0]?.[2]).toEqual({ consented: true, quoted_at: QUOTED_AT, due_cents: 8 });
  });

  it.each([
    ['takes off what the account holds', { totalCents: 20206, dueCents: 15206 }, ['账号余额抵扣', '-US$50.00'], 'US$152.06'],
    ['adds what an earlier bill left', { totalCents: 20206, dueCents: 20214 }, ['上次没扣的金额', 'US$0.08'], 'US$202.14'],
  ])('%s, on a line of its own', async (_case, amounts, line, due) => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, dueNow: { ...amounts, taxCents: 1497, belowMinimum: false } });
    await press(answer(), 'team');

    await screen.findByTestId('membership-quote');
    expect(rows().slice(1, 5)).toEqual([
      ['差价和税费', 'US$202.06'],
      ['其中税费', 'US$14.97'],
      line,
      ['今天扣款', due],
    ]);
    const today = screen.getByText('今天扣款');
    expect(today.parentElement).toHaveClass('border-t', 'border-border', 'text-base');
    expect(screen.getByText('之后每月').parentElement).not.toHaveClass('text-base');
  });

  it('sets off what is charged today, with no line above it where nothing is summed', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    await press(answer(), 'team');

    await screen.findByTestId('membership-quote');
    expect(screen.getByText('今天扣款').parentElement).toHaveClass('text-base');
    expect(screen.getByText('今天扣款').parentElement).not.toHaveClass('border-t');
  });

  it('says where the amount went when the balance leaves less than the smallest charge', async () => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, dueNow: { totalCents: 4181, taxCents: 310, dueCents: 31, belowMinimum: true } });
    await press(answer(), 'team');

    await screen.findByTestId('membership-quote');
    expect(rows().slice(1, 6)).toEqual([
      ['差价和税费', 'US$41.81'],
      ['其中税费', 'US$3.10'],
      ['账号余额抵扣', '-US$41.50'],
      ['今天扣款', 'US$0.00'],
      ['加到下一期账单', 'US$0.31'],
    ]);
  });

  it('cannot be left while the payment is on its way', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    let refuse: (err: unknown) => void = () => {};
    api.changeSubscriptionPlan.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    const user = await press(answer(), 'team');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));

    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    for (const box of screen.getAllByRole('checkbox')) {
      expect(box).toBeDisabled();
      await user.click(box);
      expect(box).toBeChecked();
    }
    const dialog = within(screen.getByRole('dialog', { name: '升级到团队版' }));
    expect(dialog.queryByRole('button', { name: 'Close' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('membership-pay')).toBeTruthy();

    refuse(new ApiException({ status: 422, message: 'no', fromServer: true, idempotencyStatus: 'done' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '取消' })).toBeEnabled());
    expect(dialog.getByRole('button', { name: 'Close' })).toBeEnabled();
    for (const box of screen.getAllByRole('checkbox')) expect(box).toBeEnabled();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
  });

  it('can be left while the checkout page of a first purchase is on its way', async () => {
    api.quoteSubscription.mockResolvedValue(START);
    api.startSubscriptionCheckout.mockReturnValue(new Promise(() => {}));
    const user = await agreeAndPay(await press(FIRST_TIME, 'pro', 'month'));

    expect(screen.getByTestId('membership-pay')).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    // Nothing is charged by it, so the press goes on: its card keeps waiting.
    expect(screen.getByTestId('membership-choose-pro')).toHaveAttribute('aria-busy', 'true');
  });

  it.each<[string, ConstructorParameters<typeof ApiException>[0]]>([
    ['found no connection', { status: 0, message: 'offline', network: true, retryAfterSeconds: 0 }],
    ['met a failing gateway', { status: 502, message: 'bad gateway', retryAfterSeconds: 0 }],
  ])('is sent once: one that %s closes, says the outcome is unknown and reads the account again', async (_name, failure) => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockRejectedValueOnce(new ApiException(failure)).mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    await agreeAndPay(await press(answer(), 'team'));

    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error).mock.calls).toEqual([['无法确认刚才的操作是否完成，请查看结果。']]);
    expect(membershipMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('membership-choose-team')).toBeEnabled();
  });

  it('is sent once: one that came too often to be taken says so and can be confirmed again', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockRejectedValue(new ApiException({ status: 429, message: '请求过于频繁。', fromServer: true, retryAfterSeconds: 0 }));
    await agreeAndPay(await press(answer(), 'team'));

    await waitFor(() => expect(screen.getByRole('button', { name: '取消' })).toBeEnabled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls).toEqual([['请求过于频繁。']]);
    expect(screen.getByTestId('membership-pay')).toBeEnabled();
  });

  it.each([
    ['the page is left by going back', (): void => cleanup()],
    ['the page comes back from the page cache', (): void => act(() => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))],
  ])('is not sent again when %s before it was answered', async (_name, leave) => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    let fail: (err: unknown) => void = () => {};
    api.changeSubscriptionPlan
      .mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
      .mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    await agreeAndPay(await press(answer(), 'team'));
    await waitFor(() => expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1));

    leave();
    fail(new ApiException({ status: 0, message: 'offline', network: true, retryAfterSeconds: 0 }));
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([['无法确认刚才的操作是否完成，请查看结果。']]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });

  it('shows the new tier in the same panel, on a page that is not loaded again', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    const user = await press(answer(), 'team');
    let reread: (value: AccountMembership) => void = () => {};
    membershipMock.mockReturnValue(new Promise((resolve) => (reread = resolve)));
    await agreeAndPay(user);

    await waitFor(() => expect(vi.mocked(toast.success).mock.calls).toEqual([['会员更改已完成。']]));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    // Nothing can be chosen against the old tier while the new one is read.
    expect(screen.getByTestId('membership-choose-team')).toHaveAttribute('aria-disabled', 'true');
    reread({ ...answer({ tier: 'team' }), tier: 'team' });
    await waitFor(() => expect(screen.getByTestId('current-tier-name')).toHaveTextContent('团队版'));
    expect(replace).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  // What the change came to, and what is said of it on the page the buyer went to.
  it.each([
    ['went through', { status: 'applied', payableInvoiceUrl: null }, 'success', '会员更改已完成。'],
    ['still waits for its payment', { status: 'pendingPayment', payableInvoiceUrl: 'https://invoice.stripe.example/i/1' }, 'info', '这次变更的付款还没完成'],
  ] as const)('leaves another page alone when the buyer went there and the change %s, and says so', async (_name, came, kind, words) => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    let go: (value: unknown) => void = () => {};
    api.changeSubscriptionPlan.mockReturnValue(new Promise((resolve) => (go = resolve)));
    await agreeAndPay(await press(answer(), 'team'));
    await waitFor(() => expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1));

    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, href: 'https://app.test/project/p1', assign, replace } as never);
    go(came);
    await waitFor(() => expect(vi.mocked(toast[kind]).mock.calls).toEqual([[words]]));
    expect(assign).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('membership-choose-team')).toBeEnabled());
  });

  it('goes to the invoice when the card was declined', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockResolvedValue({ status: 'pendingPayment', payableInvoiceUrl: 'https://invoice.stripe.example/i/1' });
    const user = await press(answer(), 'team');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));

    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://invoice.stripe.example/i/1'));
    // Read again for the buyer who is asked about leaving the page and stays: the panel then holds the way to pay.
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
  });
});

describe('a quote that is missing or no longer holds', () => {
  it('holds the payment and shows no box while the quote is on its way', async () => {
    api.quoteSubscription.mockReturnValue(new Promise(() => {}));
    await press(answer(), 'team');

    expect(await screen.findByTestId('membership-quote-loading')).toBeTruthy();
    expect(screen.getByTestId('membership-pay')).toBeDisabled();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it.each([
    ['a first purchase', FIRST_TIME, 'pro', 3],
    ['a change', answer(), 'team', 5],
  ] as const)('waits in the shape of what %s will state', async (_case, value, tier, facts) => {
    api.quoteSubscription.mockReturnValue(new Promise(() => {}));
    await press(value, tier);

    const waiting = within(await screen.findByTestId('membership-quote-loading'));
    expect(waiting.getAllByTestId('quote-row-skeleton')).toHaveLength(facts);
    expect(waiting.getAllByTestId('quote-consent-skeleton')).toHaveLength(2);
  });

  it('says a failure in the error colour, beside a retry in the ink of every other button', async () => {
    api.quoteSubscription.mockRejectedValue(new Error('down'));
    await press(answer(), 'team');

    const failed = await screen.findByTestId('membership-quote-failed');
    expect(within(failed).getByText('没能算出今天要扣多少，请重试。')).toHaveClass('text-status-error');
    expect(within(failed).getByRole('button', { name: '重试' })).toHaveClass('text-foreground');
  });

  it('says the amount could not be worked out, and asks again on retry', async () => {
    api.quoteSubscription.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(CHANGE);
    const user = await press(answer(), 'team');

    const failed = await screen.findByTestId('membership-quote-failed');
    expect(failed.textContent).toContain('没能算出今天要扣多少，请重试。');
    expect(screen.getByTestId('membership-pay')).toBeDisabled();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await user.click(within(failed).getByRole('button', { name: '重试' }));

    await screen.findByTestId('membership-quote');
    expect(screen.getByTestId('membership-pay').textContent).toBe('确认并付款 US$41.81');
  });

  it('says so without a connection too, on opening and on every retry', async () => {
    api.quoteSubscription.mockRejectedValue(new ApiException({ status: 0, message: 'offline', network: true }));
    const user = await press(answer(), 'team');
    const failed = await screen.findByTestId('membership-quote-failed');

    act(() => onlineManager.setOnline(false));
    await user.click(within(failed).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(api.quoteSubscription).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId('membership-quote-failed')).textContent).toContain('没能算出今天要扣多少，请重试。');

    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    await user.click(screen.getByTestId('membership-choose-team'));
    expect((await screen.findByTestId('membership-quote-failed')).textContent).toContain('没能算出今天要扣多少，请重试。');
    expect(api.quoteSubscription).toHaveBeenCalledTimes(3);
  });

  it('shows the billing service\'s own reason when it gave one', async () => {
    api.quoteSubscription.mockRejectedValue(new ApiException({ status: 429, message: '操作太频繁，请稍后再试。', fromServer: true }));
    await press(answer(), 'team');

    expect((await screen.findByTestId('membership-quote-failed')).textContent).toContain('操作太频繁，请稍后再试。');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says a refused quote once and closes, though the panel still offers the card after it was read again', async () => {
    api.quoteSubscription.mockRejectedValue(new ApiException({ status: 409, message: '上次扣款没有成功。', fromServer: true }));
    await press(answer(), 'team');

    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    expect(vi.mocked(toast.error).mock.calls).toEqual([['上次扣款没有成功。']]);
    expect(screen.queryByTestId('membership-quote-failed')).toBeNull();
    expect(membershipMock).toHaveBeenCalledTimes(2);
  });

  it('offers to ask again at once, without asking behind the buyer', async () => {
    api.quoteSubscription.mockRejectedValue(new ApiException({ status: 503, message: 'down', fromServer: true }));
    // As the app sets it: a read that failed is asked again.
    await press(answer(), 'team', undefined, 3);

    await screen.findByTestId('membership-quote-failed');
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it('closes when the purchase is refused for more than its amount, though the panel still offers the card', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockRejectedValue(new ApiException({ status: 409, message: '上次扣款没有成功。', fromServer: true }));
    const user = await press(answer(), 'team');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));

    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    expect(vi.mocked(toast.error).mock.calls).toEqual([['上次扣款没有成功。']]);
    await waitFor(() => expect(membershipMock.mock.calls.length).toBeGreaterThan(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it('keeps a failure of ours to our own words, in the interface language', async () => {
    api.quoteSubscription.mockRejectedValue(new ApiException({ status: 500, message: 'Internal Server Error', fromServer: true }));
    await press(answer(), 'team');

    const failed = await screen.findByTestId('membership-quote-failed');
    expect(failed.textContent).toContain('没能算出今天要扣多少，请重试。');
    expect(failed.textContent).not.toContain('Internal');
  });

  it('reads the membership again when the quote is refused, and closes when its card no longer offers it', async () => {
    api.quoteSubscription.mockImplementation(async () => {
      membershipMock.mockResolvedValue({ ...answer({ tier: 'team' }), tier: 'team' });
      throw new ApiException({ status: 409, message: '你已经在这一档会员。', fromServer: true });
    });
    await press(answer(), 'team');

    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    expect(screen.getByTestId('current-tier-name').textContent).toBe('团队版 · 月付');
    expect(vi.mocked(toast.error).mock.calls).toEqual([['你已经在这一档会员。']]);
    expect(membershipMock).toHaveBeenCalledTimes(2);
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it('shows no amount while the quote and the panel disagree on what is held', async () => {
    // Bought in another window: the panel still says nothing is held, the quote is a change.
    api.quoteSubscription.mockResolvedValue(CHANGE);
    let arrive: (value: AccountMembership) => void = () => {};
    const user = userEvent.setup();
    membershipMock.mockResolvedValueOnce(FIRST_TIME).mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MembershipPanel open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByTestId('membership-period-month'));
    await user.click(await screen.findByTestId('membership-choose-team'));
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('membership-quote-loading')).toBeTruthy();
    expect(screen.getByTestId('membership-pay')).toBeDisabled();

    arrive(answer());
    await screen.findByRole('dialog', { name: '升级到团队版' });
    expect(rows()[0]).toEqual(['会员', '专业版 · 月付 → 团队版 · 月付']);
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it.each<[string, { tier: 'pro' | 'team'; period: 'month' | 'year' }]>([
    ['tier', { tier: 'team', period: 'month' }],
    ['period', { tier: 'pro', period: 'year' }],
  ])('shows no amount for a move from another %s than the panel shows, until the panel has read it', async (_name, from) => {
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, from });
    const user = userEvent.setup();
    let arrive: (value: AccountMembership) => void = () => {};
    membershipMock.mockResolvedValueOnce(answer()).mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MembershipPanel open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByTestId('membership-period-year'));
    await user.click(await screen.findByTestId('membership-choose-team'));
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('membership-quote-loading')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    arrive({ ...answer(from), tier: from.tier });
    await screen.findByTestId('membership-quote');
    const was = from.tier === 'team' ? '团队版 · 月付' : '专业版 · 年付';
    expect(rows()[0]).toEqual(['会员', `${was} → 团队版 · 年付`]);
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it('offers to ask again when the two still disagree after both were read', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    await press(FIRST_TIME, 'team', 'month');

    expect((await screen.findByTestId('membership-quote-failed')).textContent).toContain('没能算出今天要扣多少，请重试。');
    expect(membershipMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('asks for a new quote and clears both boxes when the confirmed one is refused', async () => {
    const again = { ...CHANGE, dueNow: { ...CHANGE.dueNow, totalCents: 4000, dueCents: 4000 }, quotedAt: QUOTED_AT + 1900 };
    api.quoteSubscription.mockResolvedValueOnce(CHANGE).mockResolvedValue(again);
    api.changeSubscriptionPlan.mockRejectedValueOnce(new ApiException({ status: 409, message: '金额已经重新计算，请再确认一次。', fromServer: true, reason: 'quote_expired' }));
    const user = await press(answer(), 'team');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));

    await waitFor(() => expect(screen.getByTestId('membership-pay').textContent).toBe('确认并付款 US$40.00'));
    expect(toast.error).toHaveBeenCalledWith('金额已经重新计算，请再确认一次。');
    expect(screen.getByTestId('membership-consent-start')).toHaveAttribute('data-state', 'unchecked');
    expect(screen.getByTestId('membership-consent-renew')).toHaveAttribute('data-state', 'unchecked');
    expect(screen.getByTestId('membership-pay')).toBeDisabled();
  });

  it.each<[string, Partial<SubscriptionSummary>, 'pro' | 'team']>([
    ['the account is already on it', { tier: 'team' }, 'team'],
    ['a move is waiting on its invoice', { state: 'upgradePending', payableInvoiceUrl: 'https://invoice.stripe.com/i/x' }, 'pro'],
  ])('closes when the refusal shows %s, leaving what the billing service said', async (_name, now, tier) => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockImplementation(async () => {
      membershipMock.mockResolvedValue({ ...answer(now), tier });
      throw new ApiException({ status: 409, message: '你已经在这一档会员。', fromServer: true });
    });
    const user = await press(answer(), 'team');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));

    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    expect(vi.mocked(toast.error).mock.calls).toEqual([['你已经在这一档会员。']]);
  });

  it('says why once, however the quote is answered while the account is read again', async () => {
    api.quoteSubscription.mockResolvedValueOnce(CHANGE).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new ApiException({ status: 409, message: '你已经在这一档会员。', fromServer: true });
    });
    let arrive: (value: AccountMembership) => void = () => {};
    api.changeSubscriptionPlan.mockImplementation(async () => {
      membershipMock.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
      throw new ApiException({ status: 409, message: '金额已经重新计算，请再确认一次。', fromServer: true, reason: 'quote_expired' });
    });
    const user = await press(answer(), 'team');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    // Nothing can be paid, and nothing is asked, until the account is known again.
    expect(screen.getByTestId('membership-pay')).toHaveAttribute('aria-disabled', 'true');
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);

    arrive({ ...answer({ tier: 'team', period: 'year' }), tier: 'team' });
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(vi.mocked(toast.error).mock.calls).toEqual([['金额已经重新计算，请再确认一次。']]);
  });

  it('keeps the quote and the boxes when a checkout page could not be opened', async () => {
    api.quoteSubscription.mockResolvedValue(START);
    api.startSubscriptionCheckout.mockRejectedValue(new ApiException({ status: 503, message: 'down', fromServer: true, idempotencyStatus: 'done' }));
    const user = await press(FIRST_TIME, 'pro', 'month');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('membership-pay')).toBeEnabled());
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it('keeps them when the account cannot be read again either, and says that too', async () => {
    api.quoteSubscription.mockResolvedValue(START);
    api.startSubscriptionCheckout.mockImplementation(async () => {
      membershipMock.mockRejectedValue(new ApiException({ status: 503, message: 'down', fromServer: true }));
      throw new ApiException({ status: 422, message: '付款页没有打开。', fromServer: true, idempotencyStatus: 'done' });
    });
    await agreeAndPay(await press(FIRST_TIME, 'pro', 'month'));

    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([['付款页没有打开。'], ['没能加载你的会员信息，可能是网络问题。稍后再试一次。']]));
    expect(screen.getByTestId('membership-pay')).toBeEnabled();
    expect(screen.getByTestId('membership-consent-start')).toHaveAttribute('data-state', 'checked');
    expect(screen.getByTestId('membership-consent-renew')).toHaveAttribute('data-state', 'checked');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['a billing service that gave no answer', { status: 503, message: '购买和会员服务暂时不可用，请稍后再试。', reason: 'billing_unavailable' }, '无法确认刚才的操作是否完成，请查看结果。'],
    ['a failure while it was stored', { status: 500, message: 'Internal server error' }, '无法确认刚才的操作是否完成，请查看结果。'],
    ['a change that went through and shows later', { status: 503, message: '更改已完成，你的会员很快就会显示这项更改。', reason: 'change_went_through' }, '更改已完成，你的会员很快就会显示这项更改。', 'success' as const],
  ])('closes, says what is known after %s, and reads the account again', async (_name, failure, said, tone: 'error' | 'success' = 'error') => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockRejectedValue(new ApiException({ ...failure, fromServer: true, idempotencyStatus: 'done' }));
    await agreeAndPay(await press(answer(), 'team'));

    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    const told = (['error', 'success', 'info', 'warning'] as const).flatMap((type) => vi.mocked(toast[type]).mock.calls.map(([text]) => [type, text]));
    expect(told).toEqual([[tone, said]]);
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    expect(api.quoteSubscription).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'quote_expired'])('reads the account again once after a refusal (%s)', async (reason) => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockRejectedValue(new ApiException({ status: 409, message: 'no', reason, fromServer: true, idempotencyStatus: 'done' }));
    await agreeAndPay(await press(answer(), 'team'));

    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(membershipMock).toHaveBeenCalledTimes(2);
  });

  it('says a refusal once, though the buyer cancels while the account is read again', async () => {
    api.quoteSubscription.mockResolvedValue(CHANGE);
    api.changeSubscriptionPlan.mockImplementation(async () => {
      membershipMock.mockReturnValue(new Promise(() => {}));
      throw new ApiException({ status: 409, message: '金额已经重新计算，请再确认一次。', reason: 'quote_expired', fromServer: true, idempotencyStatus: 'done' });
    });
    const user = await agreeAndPay(await press(answer(), 'team'));
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
    expect(vi.mocked(toast.error).mock.calls).toEqual([['金额已经重新计算，请再确认一次。']]);
  });
});

describe('coming back from the payment page', () => {
  it.each([
    ['from the page cache closes the confirmation and reads the account again', true],
    ['by an ordinary load leaves it alone', false],
  ])('%s', async (_name, persisted) => {
    api.quoteSubscription.mockResolvedValue(START);
    api.startSubscriptionCheckout.mockResolvedValue({ url: STRIPE });
    const user = await press(FIRST_TIME, 'pro', 'month');
    await user.click(await screen.findByTestId('membership-consent-start'));
    await user.click(screen.getByTestId('membership-consent-renew'));
    await user.click(screen.getByTestId('membership-pay'));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(STRIPE));

    act(() => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted })));
    if (persisted) {
      await waitFor(() => expect(screen.queryByTestId('membership-pay')).toBeNull());
      await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));
    } else {
      expect(screen.getByTestId('membership-pay')).toBeTruthy();
      expect(membershipMock).toHaveBeenCalledTimes(1);
    }
  });
});

describe('closing', () => {
  it('fades out with what it showed, taking no press', async () => {
    // Radix keeps the dialog up while a closing animation runs.
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = computed(el, pseudo);
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'animationName') return el.getAttribute('data-state') === 'closed' ? 'exit' : 'none';
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });
    const dialog = (open: boolean): React.JSX.Element => (
      <MembershipConfirmDialog
        open={open}
        title={open ? '升级到团队版' : ''}
        consents={open ? [{ name: 'start', text: TEXTS.start }] : []}
        consentKey={open ? CHANGE : null}
        payLabel={open ? '确认并付款' : ''}
        working={false}
        onConfirm={() => {}}
        onOpenChange={() => {}}
      >
        {open ? '今天扣款' : null}
      </MembershipConfirmDialog>
    );
    const { rerender } = render(dialog(true));
    await userEvent.setup().click(screen.getByTestId('membership-consent-start'));
    rerender(dialog(false));

    const closing = screen.getByRole('dialog', { hidden: true });
    expect(closing).toHaveAttribute('data-state', 'closed');
    expect(closing.textContent).toContain('升级到团队版');
    expect(closing.textContent).toContain('今天扣款');
    expect(screen.getByTestId('membership-consent-start')).toHaveAttribute('data-state', 'checked');
    expect(closing).toHaveAttribute('inert');
  });
});

describe('the refund rule beside the prices', () => {
  it('is stated before a tier is chosen', async () => {
    membershipMock.mockResolvedValue(FIRST_TIME);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MembershipPanel open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('membership-refund-note').textContent).toBe('可以随时取消，取消后不再扣费；已经开始的计费周期不退款。');
  });

  it('is the prepaid rule where terms are prepaid', async () => {
    membershipMock.mockResolvedValue(answer({ state: 'none', tier: 'base', period: null, currentPeriodEnd: null, planKind: 'prepaid' }, 'base'));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MembershipPanel open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('membership-refund-note').textContent).toBe('已经开始的会员期不退款。');
  });
});

describe('every language', () => {
  it('breaks a line between words and phrases', async () => {
    api.quoteSubscription.mockResolvedValue(START);
    await press(FIRST_TIME, 'pro', 'month');
    const body = (await screen.findByTestId('membership-consent-start')).closest('.py-3');
    expect(body).toHaveClass('[word-break:auto-phrase]', '[&:lang(ko)]:break-keep');
  });

  it.each(INTERFACE_LOCALE_CODES)('names the next charge one way in the panel and the dialog in %s', (locale) => {
    setLocale(locale);
    expect(t('membership.nextCharge', { date: '' }).startsWith(t('membership.confirm.nextCharge'))).toBe(true);
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== 'zh-CN'))('has its own words in %s', async (locale) => {
    setLocale(locale);
    api.quoteSubscription.mockResolvedValue({ ...CHANGE, resumesRenewal: true, dueNow: { totalCents: 20206, taxCents: 1497, dueCents: 15206, belowMinimum: false } });
    await press(answer({ state: 'cancelling', cancelAtPeriodEnd: true }), 'team');

    await screen.findByTestId('membership-quote');
    const text = screen.getAllByRole('dialog').at(-1)?.textContent ?? '';
    expect(text).toMatch(/152[.,]06/);
    expect(text).not.toMatch(/membership\.|credits\.|common\./);
    expect(text).not.toContain('账号余额抵扣');
  });
});

describe('a later read of the membership that fails', () => {
  const FAILED = [['没能加载你的会员信息，可能是网络问题。稍后再试一次。']];
  const down = new ApiException({ status: 503, message: 'down', fromServer: true });

  /**
   * The panel over a client that already read the membership once.
   * @returns The client, and what draws the panel open or closed on it.
   */
  async function readOnce(): Promise<{ client: QueryClient; panel: (open: boolean) => React.JSX.Element; redraw: (open: boolean) => void }> {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    /**
     * The panel on that client.
     * @param open - Whether it is open.
     * @returns The panel.
     */
    const panel = (open: boolean): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <MembershipPanel open={open} onOpenChange={() => {}} />
      </QueryClientProvider>
    );
    membershipMock.mockResolvedValue(answer());
    const { rerender } = render(panel(true));
    await screen.findByTestId('current-tier-name');
    return { client, panel, redraw: (open) => rerender(panel(open)) };
  }

  /**
   * Have the membership read again, and let the page draw what came of it.
   * @param client - The client that holds it.
   */
  async function readAgain(client: QueryClient): Promise<void> {
    await act(() => client.invalidateQueries({ queryKey: membershipQueryKey('u-auto') }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }

  it('is said each time, and leaves what was read before', async () => {
    const { client } = await readOnce();
    membershipMock.mockRejectedValue(down);

    await readAgain(client);
    expect(vi.mocked(toast.error).mock.calls).toEqual(FAILED);
    await readAgain(client);
    expect(vi.mocked(toast.error).mock.calls).toEqual([...FAILED, ...FAILED]);
    expect(screen.getByTestId('current-tier-name').textContent).toBe('专业版 · 月付');
  });

  it('is not said when the panel was closed before it failed', async () => {
    const { client, redraw } = await readOnce();
    let fail: (err: unknown) => void = () => {};
    membershipMock.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
    act(() => void client.invalidateQueries({ queryKey: membershipQueryKey('u-auto') }));
    await waitFor(() => expect(membershipMock).toHaveBeenCalledTimes(2));

    redraw(false);
    fail(down);
    await waitFor(() => expect(client.getQueryState(membershipQueryKey('u-auto'))?.status).toBe('error'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(toast.error).not.toHaveBeenCalled();
  });

  // The page was left and is back: the client still holds the failure.
  it.each([
    ['is not said again by a closed panel', false, false, []],
    ['is not said again when the panel opens and the read succeeds', true, false, []],
    ['is said when the panel opens and the read fails again', true, true, FAILED],
  ] as const)('%s', async (_name, open, failsAgain, said) => {
    const { client, panel } = await readOnce();
    membershipMock.mockRejectedValue(down);
    await readAgain(client);
    cleanup();
    vi.mocked(toast.error).mockClear();
    if (!failsAgain) membershipMock.mockResolvedValue(answer());

    render(panel(open));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(vi.mocked(toast.error).mock.calls).toEqual(said);
    expect(membershipMock).toHaveBeenCalledTimes(open ? 3 : 2);
  });
});
