// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which endpoint a panel press reaches for a prepaid term (inner#2158 §13, §21 Q-upgrade-answer).
 *
 * A running prepaid term has nothing to change at Stripe: renewing the tier held is a new checkout for another
 * month or year, with the page's address to come back to (PD-7); a higher tier is a change whose answer is the
 * billing service's cashier page, so it carries the page's address too and the browser goes where it says (PD-8).
 * An auto-renewing subscription keeps its paths: a change, with no return address (CP-26).
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SubscriptionSummary } from '@breatic/shared';

const api = vi.hoisted(() => ({
  startSubscriptionCheckout: vi.fn(),
  changeSubscriptionPlan: vi.fn(),
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
}));
vi.mock('@web/data/api/subscription', () => api);
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { useSubscriptionActions } from '@web/features/membership/use-subscription-actions';

const HREF = 'https://app.test/s/mine?panel=membership';
const CASHIER = 'https://pay.example.test/pay/22222222-2222-4222-8222-222222222222';

let assign: ReturnType<typeof vi.fn>;

/**
 * A running PRO monthly membership.
 * @param over - The fields a case changes.
 * @returns The summary the panel was given.
 */
function summary(over: Partial<SubscriptionSummary> = {}): SubscriptionSummary {
  return {
    state: 'active',
    tier: 'pro',
    period: 'month',
    currentPeriodEnd: '2027-01-30T04:00:00.000Z',
    cancelAtPeriodEnd: false,
    payableInvoiceUrl: null,
    planKind: 'prepaid',
    ...over,
  };
}

/**
 * Render the hook over one subscription.
 * @param subscription - What the panel was given.
 * @returns The hook's result.
 */
function setup(subscription: SubscriptionSummary): { current: ReturnType<typeof useSubscriptionActions> } {
  const client = new QueryClient();
  /**
   * Provides the client.
   * @param props - The children.
   * @param props.children - The hook's host.
   * @returns The provider.
   */
  function Wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(() => useSubscriptionActions(subscription, () => {}), { wrapper: Wrapper }).result;
}

beforeEach(() => {
  vi.clearAllMocks();
  assign = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, href: HREF, assign, reload: vi.fn() } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('a running prepaid term', () => {
  it('renews the held tier through a checkout with the page address, and follows its answer (PD-7)', async () => {
    api.startSubscriptionCheckout.mockResolvedValue({ url: CASHIER });
    const result = setup(summary());

    act(() => {
      result.current.choose({ tier: 'pro', period: 'year' }, { consented: true });
    });

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.startSubscriptionCheckout).toHaveBeenCalledTimes(1);
    expect(api.startSubscriptionCheckout).toHaveBeenCalledWith({ tier: 'pro', period: 'year' }, HREF, expect.any(String), { consented: true });
    expect(api.changeSubscriptionPlan).not.toHaveBeenCalled();
  });

  it('upgrades through a change that carries the page address, and goes to the cashier page it answers (PD-8)', async () => {
    api.changeSubscriptionPlan.mockResolvedValue({ url: CASHIER });
    const result = setup(summary());

    act(() => {
      result.current.choose({ tier: 'team', period: 'month' }, { consented: true });
    });

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1);
    expect(api.changeSubscriptionPlan).toHaveBeenCalledWith({ tier: 'team', period: 'month' }, expect.any(String), { consented: true }, HREF);
    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();
  });
});

describe('an auto-renewing subscription (CP-26)', () => {
  it.each([undefined, 'auto_renewing'] as const)('with plan kind %s, still changes the plan with no return address', async (planKind) => {
    api.changeSubscriptionPlan.mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    const result = setup(summary({ planKind }));

    act(() => {
      result.current.choose({ tier: 'team', period: 'month' }, { consented: true });
    });

    await waitFor(() => expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1));
    const call = api.changeSubscriptionPlan.mock.calls[0]!;
    expect(call[0]).toEqual({ tier: 'team', period: 'month' });
    expect(call[2]).toEqual({ consented: true });
    expect(call[3]).toBeUndefined();
    expect(api.startSubscriptionCheckout).not.toHaveBeenCalled();
  });
});
