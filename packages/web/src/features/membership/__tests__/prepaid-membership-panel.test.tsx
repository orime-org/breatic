// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The membership panel for a prepaid term (inner#2158 §8.7, §13), in zh-CN, the language the
 * demo fixes the copy in:
 *
 * - the line under the tier says when the term ends, never a next charge, and there is no cancel or resume (PD-10);
 * - the held tier's card renews, a higher tier's card upgrades for the quoted difference and says it is prorated on
 *   the held period's price over the days left, a lower tier's card waits for the term to end (PD-11, PD-12, PD-13);
 * - a term about to end says so, and an ended one says when it ended while every card is a first purchase again
 *   (PD-14, PD-15);
 * - prices read as tax included where the billing service says so (PD-16);
 * - renewing, upgrading and buying each open a confirmation that states the new end date, takes the period where
 *   there is one to take, and holds its pay button behind the prepaid consent (PD-17, PD-18).
 *
 * The other languages are held to rendering their own copy rather than catalog keys or the auto-renewing
 * lines. An auto-renewing subscription keeps its lines (CP-26).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import type { AccountMembership, MembershipLimits, SubscriptionSummary } from '@breatic/shared';

import { MembershipPanel } from '@web/features/membership/MembershipPanel';
import { SubscriptionLines } from '@web/features/membership/SubscriptionLines';
import { useCurrentUserStore } from '@web/stores/current-user';

const membershipMock = vi.fn();
vi.mock('@web/data/api/account', () => ({
  accountApi: {
    membership: (): Promise<AccountMembership> => membershipMock(),
  },
}));

const api = vi.hoisted(() => ({
  startSubscriptionCheckout: vi.fn(),
  changeSubscriptionPlan: vi.fn(),
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
  confirmMembershipCheckout: vi.fn(),
}));
vi.mock('@web/data/api/subscription', () => api);

const DAY = 86_400_000;
/** The demo's clock. Four in the morning UTC is the same calendar day in UTC and in UTC+8. */
const T0 = new Date('2027-01-10T04:00:00.000Z');
const HREF = 'https://app.test/s/mine';
const CASHIER = 'https://pay.example.test/pay/22222222-2222-4222-8222-222222222222';
const GIB = 1024 ** 3;

let assign: ReturnType<typeof vi.fn>;

/**
 * One tier's ceilings.
 * @returns All seven.
 */
function limits(): MembershipLimits {
  return { team_studios: 1, projects_per_studio: 100, concurrent_editors: 6, studio_members: 10, project_members: 12, storage_bytes: 200 * GIB, running_tasks_per_user: 5 };
}

/**
 * A running prepaid PRO monthly term, ending twenty days after {@link T0}.
 * @param over - The fields a case changes.
 * @returns The summary.
 */
function prepaid(over: Partial<SubscriptionSummary> = {}): SubscriptionSummary {
  return {
    state: 'active',
    tier: 'pro',
    period: 'month',
    currentPeriodEnd: new Date(T0.getTime() + 20 * DAY).toISOString(),
    cancelAtPeriodEnd: false,
    payableInvoiceUrl: null,
    planKind: 'prepaid',
    ...over,
  };
}

/**
 * The panel's answer for a prepaid deployment, sample prices in CNY.
 * @param over - The fields a case changes.
 * @returns The answer.
 */
function answer(over: Partial<AccountMembership> = {}): AccountMembership {
  return {
    tier: 'pro',
    limits: limits(),
    usage: { teamStudios: 0, storageBytes: GIB },
    storageLimitBytes: 200 * GIB,
    catalog: [
      { tier: 'base', limits: limits(), prices: { month: null, year: null } },
      { tier: 'pro', limits: limits(), prices: { month: { priceCents: 4900, currency: 'cny' }, year: { priceCents: 49000, currency: 'cny' } } },
      { tier: 'team', limits: limits(), prices: { month: { priceCents: 9900, currency: 'cny' }, year: { priceCents: 99000, currency: 'cny' } } },
    ],
    subscription: prepaid(),
    taxIncluded: true,
    upgradeQuotes: { team: { amountCents: 3333, currency: 'cny' } },
    ...over,
  };
}

/**
 * Render the open panel over one answer.
 * @param value - The answer.
 * @returns The render result.
 */
async function open(value: AccountMembership): Promise<ReturnType<typeof render>> {
  membershipMock.mockResolvedValue(value);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const rendered = render(
    <QueryClientProvider client={client}>
      <MembershipPanel open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
  await screen.findByTestId('current-tier-name');
  return rendered;
}

/**
 * The rows of the open confirmation, name to value.
 * @returns The rows, in order.
 */
function rows(): Array<[string, string]> {
  const quote = screen.getByTestId('membership-quote');
  const values = [...quote.querySelectorAll('dd')].map((e) => e.textContent ?? '');
  return [...quote.querySelectorAll('dt')].map((e, i) => [e.textContent ?? '', values[i] ?? '']);
}

/**
 * The card of one tier.
 * @param tier - Which.
 * @returns Its element.
 */
function card(tier: 'base' | 'pro' | 'team'): HTMLElement {
  return screen.getByTestId(`tier-card-${tier}`);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  membershipMock.mockReset();
  assign = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, href: HREF, assign, reload: vi.fn() } as never);
  useCurrentUserStore.getState().setUser({ id: 'u-prepaid', name: 'u', email: 'u@x.test', personalStudio: null, membershipTier: 'pro' });
  setLocale('zh-CN');
});
afterEach(() => {
  cleanup();
  setLocale('en');
  vi.useRealTimers();
  vi.restoreAllMocks();
  useCurrentUserStore.getState().clear();
});

describe('the line under the tier (PD-10)', () => {
  it('says when a running prepaid term ends, with no next charge', () => {
    render(<SubscriptionLines subscription={prepaid()} />);
    expect(screen.getByTestId('subscription-billing-line')).toHaveTextContent(/^会员 2027年1月30日 到期$/);
    expect(document.body.textContent).not.toContain('下次扣款');
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== 'zh-CN'))('says it in %s without a catalog key or the auto-renewing lines', (locale) => {
    setLocale(locale);
    render(<SubscriptionLines subscription={prepaid()} />);
    const line = screen.getByTestId('subscription-billing-line').textContent ?? '';
    const date = new Date(prepaid().currentPeriodEnd!).toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });
    expect(line).toContain(date);
    expect(line).not.toMatch(/membership\./);
    expect(line).not.toBe(t('membership.nextCharge', { date }));
    expect(line).not.toBe(t('membership.endsOn', { date }));
  });

  it('offers neither cancel nor resume on the panel', async () => {
    await open(answer());
    expect(screen.getByTestId('subscription-billing-line')).toHaveTextContent('会员 2027年1月30日 到期');
    expect(screen.queryByRole('button', { name: '取消会员' })).toBeNull();
    expect(screen.queryByRole('button', { name: '恢复会员' })).toBeNull();
  });
});

describe('an auto-renewing subscription keeps its lines (CP-26)', () => {
  it.each([undefined, 'auto_renewing'] as const)('with plan kind %s, says the next charge, or the end once cancelled', (planKind) => {
    const { unmount } = render(<SubscriptionLines subscription={prepaid({ planKind })} />);
    expect(screen.getByTestId('subscription-billing-line')).toHaveTextContent(/^下次扣款 2027年1月30日$/);
    unmount();
    render(<SubscriptionLines subscription={prepaid({ planKind, state: 'cancelling', cancelAtPeriodEnd: true })} />);
    expect(screen.getByTestId('subscription-billing-line')).toHaveTextContent(/^会员 2027年1月30日 结束$/);
  });
});

describe('the cards of a running prepaid term', () => {
  it('renews the held tier and upgrades to a higher one for the quoted difference over the days left (PD-11)', async () => {
    await open(answer());
    expect(within(card('pro')).getByRole('button', { name: '续费' })).toBeEnabled();
    expect(within(card('team')).getByRole('button', { name: '升级 · 补 ¥33.33' })).toBeEnabled();
    expect(card('team')).toHaveTextContent('按月付价折算剩余 20 天');
  });

  it('prorates on the yearly price when the term was bought yearly (PD-11)', async () => {
    await open(answer({ subscription: prepaid({ period: 'year' }), upgradeQuotes: { team: { amountCents: 2740, currency: 'cny' } } }));
    expect(within(card('team')).getByRole('button', { name: '升级 · 补 ¥27.40' })).toBeEnabled();
    expect(card('team')).toHaveTextContent('按年付价折算剩余 20 天');
  });

  it('still offers the upgrade, with no amount, when no quote could be read (PD-12)', async () => {
    await open(answer({ upgradeQuotes: null }));
    expect(within(card('team')).getByRole('button', { name: '升级' })).toBeEnabled();
    expect(card('team')).not.toHaveTextContent('补');
  });

  it('lets a team holder choose pro only after the term ends (PD-13)', async () => {
    const user = userEvent.setup();
    await open(answer({ tier: 'team', subscription: prepaid({ tier: 'team' }), upgradeQuotes: null }));
    expect(card('pro')).toHaveTextContent('当前会员到期后可选');
    expect(within(card('team')).getByRole('button', { name: '续费' })).toBeEnabled();

    await user.click(within(card('pro')).getByText('当前会员到期后可选'));

    expect(screen.queryAllByRole('dialog')).toHaveLength(1);
    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();
    expect(api.changeSubscriptionPlan).not.toHaveBeenCalled();
  });
});

describe('the end of a prepaid term', () => {
  it('warns when the term ends within the reminder window (PD-14)', async () => {
    await open(answer({ subscription: prepaid({ currentPeriodEnd: new Date(T0.getTime() + 3 * DAY).toISOString() }) }));
    expect(screen.getByText('会员还有 3 天到期，到期后回到入门版。需要继续使用请续费。')).toBeInTheDocument();
  });

  it('does not warn twenty days ahead (PD-14)', async () => {
    await open(answer());
    expect(screen.queryByText(/会员还有 \d+ 天到期/)).toBeNull();
  });

  it('shows base, says when the term ended, and offers each tier as a first purchase (PD-15)', async () => {
    await open(answer({
      tier: 'base',
      subscription: prepaid({ state: 'none', currentPeriodEnd: '2027-01-08T04:00:00.000Z' }),
      upgradeQuotes: null,
    }));
    expect(screen.getByTestId('current-tier-name')).toHaveTextContent('入门版');
    expect(screen.getByText('专业版已于 2027年1月8日 到期')).toBeInTheDocument();
    expect(screen.getByTestId('membership-choose-pro')).toHaveTextContent('选择专业版');
    expect(screen.getByTestId('membership-choose-team')).toHaveTextContent('选择团队版');
  });
});

describe('the tax note (PD-16)', () => {
  it('says prices include tax and a prepaid term is never charged again by itself', async () => {
    await open(answer());
    const note = screen.getByTestId('membership-tax-note');
    expect(note).toHaveTextContent('价格含税。');
    expect(note).not.toHaveTextContent('价格不含税');
    expect(document.body.textContent).toContain('会员一次性购买，到期不自动扣费。');
  });

  it.each([{ taxIncluded: false }, { taxIncluded: undefined }])('keeps the untaxed note when taxIncluded is $taxIncluded', async ({ taxIncluded }) => {
    await open(answer({ taxIncluded, subscription: prepaid({ planKind: 'auto_renewing' }), upgradeQuotes: null }));
    expect(screen.getByTestId('membership-tax-note')).toHaveTextContent(/^价格不含税。$/);
  });
});

describe('the confirmations (PD-17, PD-18)', () => {
  it('renews from the current end date, for the period chosen, behind the prepaid consent', async () => {
    const user = userEvent.setup();
    api.startSubscriptionCheckout.mockResolvedValue({ url: CASHIER });
    await open(answer());

    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));

    const dialog = await screen.findByRole('dialog', { name: /续费专业版/ });
    expect(dialog).toHaveTextContent('一个月');
    expect(dialog).toHaveTextContent('¥49.00');
    expect(dialog).toHaveTextContent('一年');
    expect(dialog).toHaveTextContent('¥490.00');
    // A month after 30 January is the last day of February.
    expect(rows()).toEqual([['会员', '专业版 · 一个月'], ['价格', '¥49.00（含税）'], ['到期日', '2027年2月28日']]);
    expect(dialog).toHaveTextContent('从原到期日顺延。');
    expect(dialog).toHaveTextContent('到期不自动扣费。');

    await user.click(within(dialog).getByText('一年'));
    expect(rows()).toEqual([['会员', '专业版 · 一年'], ['价格', '¥490.00（含税）'], ['到期日', '2028年1月30日']]);

    const consent = within(dialog).getByRole('checkbox');
    expect(consent.closest('label')?.textContent ?? '').toContain('我要求会员立即开始；已经开始的会员期不退款');
    expect(dialog).not.toHaveTextContent('随时取消');
    const pay = within(dialog).getByRole('button', { name: /^去付款/ });
    expect(pay).toBeDisabled();
    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();

    await user.click(consent);
    await user.click(pay);

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.startSubscriptionCheckout).toHaveBeenCalledWith({ tier: 'pro', period: 'year' }, HREF, expect.any(String), { consented: true });
  });

  it('upgrades at the same end date, for the quoted difference, behind the prepaid consent', async () => {
    const user = userEvent.setup();
    api.changeSubscriptionPlan.mockResolvedValue({ url: CASHIER });
    await open(answer());

    await user.click(within(card('team')).getByRole('button', { name: '升级 · 补 ¥33.33' }));

    const dialog = await screen.findByRole('dialog', { name: /升级到团队版/ });
    expect(rows()).toEqual([['会员', '专业版 → 团队版'], ['补差价', '¥33.33（含税）'], ['到期日', '2027年1月30日（不变）']]);
    expect(dialog).toHaveTextContent('按月付价折算剩余会员期的差价。');
    expect(dialog).not.toHaveTextContent('到期不自动扣费。');
    const consent = within(dialog).getByRole('checkbox');
    expect(consent.closest('label')?.textContent ?? '').toContain('我要求会员立即开始；已经开始的会员期不退款');
    const pay = within(dialog).getByRole('button', { name: /^去付款/ });
    expect(pay).toBeDisabled();

    await user.click(consent);
    await user.click(pay);

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledWith({ tier: 'team', period: 'month' }, expect.any(String), { consented: true }, HREF);
  });

  it('buys a new term from now once the previous one ended', async () => {
    const user = userEvent.setup();
    api.startSubscriptionCheckout.mockResolvedValue({ url: CASHIER });
    await open(answer({ tier: 'base', subscription: prepaid({ state: 'none', currentPeriodEnd: '2027-01-08T04:00:00.000Z' }), upgradeQuotes: null }));

    await user.click(screen.getByTestId('membership-choose-pro'));

    const dialog = await screen.findByRole('dialog', { name: /购买专业版/ });
    expect(rows()).toEqual([['会员', '专业版 · 一个月'], ['价格', '¥49.00（含税）'], ['到期日', '2027年2月10日']]);
    expect(dialog).not.toHaveTextContent('从原到期日顺延');
    expect(dialog).toHaveTextContent('到期不自动扣费。');
    const consent = within(dialog).getByRole('checkbox');
    expect(consent.closest('label')?.textContent ?? '').toContain('我要求会员立即开始；已经开始的会员期不退款');

    await user.click(consent);
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.startSubscriptionCheckout).toHaveBeenCalledWith({ tier: 'pro', period: 'month' }, HREF, expect.any(String), { consented: true });
  });
});

describe('what a prepaid confirmation states', () => {
  it('prorates a yearly term on the yearly price', async () => {
    const user = userEvent.setup();
    await open(answer({ subscription: prepaid({ period: 'year' }) }));
    await user.click(within(card('team')).getByRole('button', { name: '升级 · 补 ¥33.33' }));
    expect(await screen.findByRole('dialog', { name: /升级到团队版/ })).toHaveTextContent('按年付价折算剩余会员期的差价。');
  });

  it('leaves the difference open where no quote could be read', async () => {
    const user = userEvent.setup();
    await open(answer({ upgradeQuotes: null }));
    await user.click(screen.getByTestId('membership-choose-team'));
    await screen.findByRole('dialog', { name: /升级到团队版/ });
    expect(rows()).toEqual([['会员', '专业版 → 团队版'], ['补差价', '—'], ['到期日', '2027年1月30日（不变）']]);
  });

  it('says nothing of tax where the prices do not include it', async () => {
    const user = userEvent.setup();
    await open(answer({ taxIncluded: false }));
    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));
    await screen.findByRole('dialog', { name: /续费专业版/ });
    expect(rows()[1]).toEqual(['价格', '¥49.00']);
  });

  it('keeps the purchase it is paying for: neither the period nor the box can be changed', async () => {
    const user = userEvent.setup();
    api.startSubscriptionCheckout.mockReturnValue(new Promise(() => {}));
    await open(answer());
    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));
    const dialog = await screen.findByRole('dialog', { name: /续费专业版/ });
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(screen.getByTestId('membership-pay'));

    await waitFor(() => expect(screen.getByTestId('prepaid-period-year')).toBeDisabled());
    expect(screen.getByTestId('prepaid-period-month')).toBeDisabled();
    expect(within(dialog).getByRole('checkbox')).toBeDisabled();
    await user.click(screen.getByTestId('prepaid-period-year'));
    await user.click(within(dialog).getByRole('checkbox'));
    expect(screen.getByTestId('membership-pay')).toHaveTextContent('¥49.00');
    expect(within(dialog).getByRole('checkbox')).toBeChecked();
  });
});

describe('the panel as the visual review settled it (inner#2158)', () => {
  it('marks the held tier as current while it still offers to renew it', async () => {
    await open(answer());
    expect(card('pro')).toHaveAttribute('aria-current', 'true');
    expect(within(card('pro')).getByTestId('tier-held-pro')).toHaveTextContent('当前');
    expect(within(card('pro')).getByRole('button', { name: '续费' })).toBeEnabled();
    expect(card('team')).not.toHaveAttribute('aria-current');
  });

  it('shows both periods on every priced card and no period switch', async () => {
    await open(answer());
    expect(screen.queryByTestId('membership-period-switch')).toBeNull();
    expect(card('pro')).toHaveTextContent('¥49.00 / 月');
    expect(card('pro')).toHaveTextContent('¥490.00 / 年');
    expect(card('pro')).toHaveTextContent('年付约省 17%');
    expect(card('team')).toHaveTextContent('¥99.00 / 月');
    expect(card('team')).toHaveTextContent('¥990.00 / 年');
  });

  it('keeps the period switch for an auto-renewing subscription', async () => {
    await open(answer({ subscription: prepaid({ planKind: 'auto_renewing' }), upgradeQuotes: null }));
    expect(screen.getByTestId('membership-period-switch')).toBeInTheDocument();
  });

  it('puts the warning that a term is ending in a warning block', async () => {
    await open(answer({ subscription: prepaid({ currentPeriodEnd: new Date(T0.getTime() + 3 * DAY).toISOString() }) }));
    expect(screen.getByTestId('subscription-notice').closest('.bg-status-warning-bg')).not.toBeNull();
  });

  it('lets a card button wrap, so a long label stays inside its card', async () => {
    await open(answer({ tier: 'team', subscription: prepaid({ tier: 'team' }), upgradeQuotes: null }));
    expect(within(card('pro')).getByRole('button', { name: '当前会员到期后可选' })).toHaveClass('whitespace-normal');
    expect(within(card('team')).getByRole('button', { name: '续费' })).toHaveClass('whitespace-normal');
  });

  it('marks the chosen period, states the facts, the saving and the no-refund clause in the renewal', async () => {
    const user = userEvent.setup();
    await open(answer());

    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));

    const dialog = await screen.findByRole('dialog', { name: /续费专业版/ });
    expect(within(dialog).getByTestId('prepaid-period-month')).toHaveClass('aria-pressed:bg-accent-strong', 'aria-pressed:hover-enabled:bg-accent-strong');
    expect(within(dialog).getByTestId('prepaid-period-year')).toHaveTextContent('年付约省 17%');
    expect(within(dialog).getByText('已经开始的会员期不退款').tagName).toBe('STRONG');
    expect(within(dialog).getByRole('button', { name: /^去付款/ })).toHaveClass('min-w-36');
  });
});

describe('the panel as the second visual review settled it (inner#2158)', () => {
  it('names the held tier in the recessive colour made for the current fill', async () => {
    await open(answer());
    expect(within(card('pro')).getByText('专业版')).toHaveClass('text-row-foreground-muted');
    expect(within(card('team')).getByText('团队版')).toHaveClass('text-muted-foreground');
  });

  it('puts the yearly saving on a line of its own under the yearly price', async () => {
    await open(answer());
    expect(within(card('pro')).getByText('¥490.00 / 年')).toBeInTheDocument();
    expect(within(card('pro')).getByText('年付约省 17%')).toBeInTheDocument();
  });

  it('marks the free tier as current once no prepaid term runs', async () => {
    await open(answer({ tier: 'base', subscription: prepaid({ state: 'none', currentPeriodEnd: '2027-01-08T04:00:00.000Z' }), upgradeQuotes: null }));
    expect(card('base')).toHaveAttribute('aria-current', 'true');
    expect(within(card('base')).getByTestId('tier-held-base')).toHaveTextContent('当前');
    expect(card('pro')).not.toHaveAttribute('aria-current');
  });

  it('opens a first purchase on the month, with the options aligned at the top', async () => {
    const user = userEvent.setup();
    await open(answer({ tier: 'base', subscription: prepaid({ state: 'none', currentPeriodEnd: '2027-01-08T04:00:00.000Z' }), upgradeQuotes: null }));

    await user.click(screen.getByTestId('membership-choose-pro'));

    const dialog = await screen.findByRole('dialog', { name: /购买专业版/ });
    expect(within(dialog).getByTestId('prepaid-period-month')).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByTestId('prepaid-period-month')).toHaveClass('justify-start');
    expect(within(dialog).getByRole('button', { name: /^去付款/ })).toHaveTextContent('¥49.00');
  });

  it('opens a renewal on the period the term was bought for', async () => {
    const user = userEvent.setup();
    await open(answer({ subscription: prepaid({ period: 'year' }), upgradeQuotes: null }));

    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));

    const dialog = await screen.findByRole('dialog', { name: /续费专业版/ });
    expect(within(dialog).getByTestId('prepaid-period-year')).toHaveAttribute('aria-pressed', 'true');
  });
});
