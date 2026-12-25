// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tick a buyer gives a prepaid renewal or upgrade is recorded the way a credit pack's is (inner#2158 §13, §21
 * Q-consent-control; PD-C2, PD-C3): confirming the renewal dialog starts the checkout with the consent, confirming
 * the upgrade dialog sends the change with it, and an unticked box sends nothing at all.
 *
 * The consent rides in the confirmation both calls take, as the body field the credit pack's request carries.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';
import type { AccountMembership, MembershipLimits, SubscriptionSummary } from '@breatic/shared';

import { ApiException } from '@web/data/api/types';
import { toast } from '@web/lib/toast';
import { MembershipPanel } from '@web/features/membership/MembershipPanel';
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
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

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

describe('the prepaid consent reaches the request (PD-C2, PD-C3)', () => {
  it('starts the renewal checkout with the consent once the box is ticked (PD-C2)', async () => {
    const user = userEvent.setup();
    api.startSubscriptionCheckout.mockResolvedValue({ url: CASHIER });
    await open(answer());

    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));
    const dialog = await screen.findByRole('dialog', { name: /续费专业版/ });
    await user.click(within(dialog).getByText('一年'));
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.startSubscriptionCheckout).toHaveBeenCalledTimes(1);
    expect(api.startSubscriptionCheckout).toHaveBeenCalledWith({ tier: 'pro', period: 'year' }, HREF, expect.any(String), { consented: true });
  });

  it('sends the upgrade change with the consent once the box is ticked (PD-C2)', async () => {
    const user = userEvent.setup();
    api.changeSubscriptionPlan.mockResolvedValue({ url: CASHIER });
    await open(answer());

    await user.click(within(card('team')).getByRole('button', { name: '升级 · 补 ¥33.33' }));
    const dialog = await screen.findByRole('dialog', { name: /升级到团队版/ });
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1);
    expect(api.changeSubscriptionPlan).toHaveBeenCalledWith({ tier: 'team', period: 'month' }, expect.any(String), { consented: true }, HREF);
  });

  it('closes the upgrade once another window has made it, leaving what the billing service said', async () => {
    const user = userEvent.setup();
    api.changeSubscriptionPlan.mockImplementation(async () => {
      membershipMock.mockResolvedValue(answer({ tier: 'team', upgradeQuotes: null, subscription: prepaid({ tier: 'team' }) }));
      throw new ApiException({ status: 409, message: '你已经在这一档会员。', fromServer: true });
    });
    await open(answer());

    await user.click(within(card('team')).getByRole('button', { name: '升级 · 补 ¥33.33' }));
    const dialog = await screen.findByRole('dialog', { name: /升级到团队版/ });
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));

    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
    expect(vi.mocked(toast.error).mock.calls).toEqual([['你已经在这一档会员。']]);
  });

  it('sends nothing while the box is unticked (PD-C3)', async () => {
    const user = userEvent.setup();
    await open(answer());

    await user.click(within(card('pro')).getByRole('button', { name: '续费' }));
    const dialog = await screen.findByRole('dialog', { name: /续费专业版/ });
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));

    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();
    expect(api.changeSubscriptionPlan).not.toHaveBeenCalled();
  });
});

describe('a first purchase on a prepaid deployment (inner#2158 §13)', () => {
  /**
   * The answer for an account that never bought a membership, on a deployment that sells prepaid terms.
   * @returns The answer.
   */
  function firstTime(): AccountMembership {
    return answer({
      tier: 'base',
      planKind: 'prepaid',
      upgradeQuotes: null,
      subscription: { state: 'none', tier: 'base', period: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, payableInvoiceUrl: null },
    });
  }

  it('shows that a term is not charged again', async () => {
    await open(firstTime());
    expect(screen.getByTestId('membership-prepaid-note')).toBeTruthy();
  });

  it('opens the purchase dialog and starts the checkout with the consent once the box is ticked', async () => {
    const user = userEvent.setup();
    api.startSubscriptionCheckout.mockResolvedValue({ url: CASHIER });
    await open(firstTime());

    await user.click(within(card('pro')).getByRole('button'));
    const dialog = await screen.findByRole('dialog', { name: /购买专业版/ });
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));
    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: /^去付款/ }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    // A first purchase starts on the month its card quotes.
    expect(api.startSubscriptionCheckout).toHaveBeenCalledWith({ tier: 'pro', period: 'month' }, HREF, expect.any(String), { consented: true });
  });
});

describe('a prepaid term below a granted tier (inner#2158 §13)', () => {
  it('labels the cards by the tier the term was bought on, as the press acts', async () => {
    await open(answer({ tier: 'team' }));

    expect(within(card('pro')).getByRole('button', { name: '续费' })).toBeTruthy();
    expect(within(card('team')).getByRole('button', { name: '升级 · 补 ¥33.33' })).toBeTruthy();
  });
});

describe('a membership held as prepaid (inner#2158 §13)', () => {
  it('is treated as prepaid whatever the deployment answer says', async () => {
    await open(answer({ planKind: 'auto_renewing' }));

    expect(within(card('pro')).getByRole('button', { name: '续费' })).toBeTruthy();
  });
});

describe('a card with no price for the period shown (inner#2158 §13)', () => {
  const unpriced = { month: null, year: null };

  it('offers no first purchase', async () => {
    await open(answer({
      tier: 'base',
      planKind: 'prepaid',
      upgradeQuotes: null,
      subscription: { state: 'none', tier: 'base', period: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, payableInvoiceUrl: null },
      catalog: answer().catalog.map((offer) => (offer.tier === 'pro' ? { ...offer, prices: unpriced } : offer)),
    }));

    expect(within(card('pro')).queryByRole('button')).toBeNull();
    expect(within(card('team')).getByRole('button')).toBeTruthy();
  });

  it('offers no renewal and no upgrade', async () => {
    await open(answer({ catalog: answer().catalog.map((offer) => (offer.tier === 'base' ? offer : { ...offer, prices: unpriced })) }));

    expect(within(card('pro')).queryByRole('button')).toBeNull();
    expect(within(card('team')).queryByRole('button')).toBeNull();
  });
});
