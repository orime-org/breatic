// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the panel does when an action fails (#307 A10b, inner#1058): it says
 * what is known and reads the account again, whatever the failure was.
 *
 * A refused checkout shows why: before refusing, the server asked Stripe
 * about a subscription the panel was showing as ended, found it still live and
 * stored it. The panel and the avatar menu then have to show that, or the user
 * keeps looking at a tier and buttons the server no longer agrees with.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  startSubscriptionCheckout: vi.fn(),
  changeSubscriptionPlan: vi.fn(),
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
}));
vi.mock('@web/data/api/subscription', () => api);

const refreshCurrentUser = vi.hoisted(() => vi.fn());
vi.mock('@web/stores/current-user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/stores/current-user')>()),
  refreshCurrentUser,
}));

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import type { SubscriptionSummary } from '@breatic/shared';

import { ApiException } from '@web/data/api/types';
import { PLAN_QUERY_ROOT } from '@web/data/tier-limit/plan-query';
import { membershipQueryKey, MEMBERSHIP_QUERY_ROOT } from '@web/features/membership/membership-query';
import { useSubscriptionActions } from '@web/features/membership/use-subscription-actions';
import { toast } from '@web/lib/toast';

/** The rendered hook and the client it reads through. */
interface Rendered {
  result: { current: ReturnType<typeof useSubscriptionActions> };
  client: QueryClient;
}

/**
 * Renders the hook inside a query client of its own.
 * @param closeConfirming - What closes the open confirmation.
 * @param subscription - The account's subscription.
 * @returns The hook result and the query client.
 */
function setup(closeConfirming: () => void = () => {}, subscription: SubscriptionSummary | null = null): Rendered {
  const client = new QueryClient();
  /**
   * Provides the client to the hook.
   * @param props - The children to wrap.
   * @param props.children - The hook's test host.
   * @returns The provider.
   */
  function Wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const { result } = renderHook(() => useSubscriptionActions(subscription, closeConfirming), { wrapper: Wrapper });
  return { result, client };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useSubscriptionActions — a failure re-reads the account (#307 A10b)', () => {
  it('re-reads the panel and the avatar menu when a checkout is refused as a conflict', async () => {
    api.startSubscriptionCheckout.mockRejectedValue(
      new ApiException({ status: 409, message: 'already subscribed', fromServer: true }),
    );
    const { result, client } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    act(() => {
      result.current.choose({ tier: 'pro', period: 'month' }, { consented: true });
    });

    await waitFor(() => {
      expect(refreshCurrentUser).toHaveBeenCalled();
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: membershipQueryKey(null), exact: true });
  });

  /** What the page says when nobody knows whether the action took effect. */
  const UNKNOWN = 'Couldn\'t confirm whether that went through. Check the result.';
  const down = { status: 503, message: 'told', fromServer: true };
  it.each([
    ['cancel', 'is made and shows later', { ...down, reason: 'change_went_through' }, 'success', 'told'],
    ['resume', 'is made and shows later', { ...down, reason: 'change_went_through' }, 'success', 'told'],
    ['cancel', 'got no answer', { status: 0, message: 'offline', network: true }, 'error', UNKNOWN],
    ['resume', 'got no answer', { status: 0, message: 'offline', network: true }, 'error', UNKNOWN],
    ['cancel', 'failed on the way', down, 'error', UNKNOWN],
    ['cancel', 'was refused', { ...down, status: 409 }, 'error', 'told'],
    ['resume', 'came too often', { ...down, status: 429 }, 'error', 'told'],
  ] as const)('reads the account again after a %s that %s, and says what is known', async (action, _what, failure, tone, said) => {
    api[`${action}Subscription`].mockRejectedValue(new ApiException(failure));
    const { result, client } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    act(() => result.current[action]());

    await waitFor(() => expect(refreshCurrentUser).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: membershipQueryKey(null), exact: true });
    expect(vi.mocked(toast[tone]).mock.calls).toEqual([[said]]);
    expect(toast[tone === 'success' ? 'error' : 'success']).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.busy).toBe(false));
  });

  it.each([
    // The server's own final answer: without `Idempotency-Status: done` a 503
    // leaves the outcome unknown and the press keeps asking (inner#1490).
    ['no payment page could be opened', { status: 503, message: 'down', fromServer: true, idempotencyStatus: 'done' }],
    ['the checkout was refused for what was sent', { status: 422, message: 'no', fromServer: true, idempotencyStatus: 'done' }],
  ] as const)('reads the account again when %s, and leaves the confirmation to press again', async (_name, failure) => {
    api.startSubscriptionCheckout.mockRejectedValue(new ApiException(failure));
    const close = vi.fn();
    const { result } = setup(close);

    act(() => {
      result.current.choose({ tier: 'pro', period: 'month' }, { consented: true });
    });

    await waitFor(() => expect(refreshCurrentUser).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.error).mock.calls).toEqual([[failure.message]]);
    expect(close).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.busy).toBe(false));
  });
});

describe('useSubscriptionActions — a change that went through (inner#1040)', () => {
  it('reads the account again, then what is worked out from it, and leaves the page as it is', async () => {
    api.changeSubscriptionPlan.mockResolvedValue({ status: 'applied', payableInvoiceUrl: null });
    let reread: () => void = () => {};
    refreshCurrentUser.mockReturnValueOnce(new Promise<void>((resolve) => (reread = resolve)));
    const close = vi.fn();
    const { result, client } = setup(close, {
      state: 'active', tier: 'pro', period: 'month', currentPeriodEnd: null, cancelAtPeriodEnd: false, payableInvoiceUrl: null,
    });
    const derived = [...MEMBERSHIP_QUERY_ROOT, 'referral', null];
    client.setQueryData(derived, {});
    const planned = [...PLAN_QUERY_ROOT, 'studio-storage', 'acme'];
    client.setQueryData(planned, {});

    act(() => result.current.choose({ tier: 'team', period: 'month' }, { consented: true }));

    await waitFor(() => expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1));
    expect(close).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(derived)?.isInvalidated).toBe(false);
    // What the page under the panel shows of the plan.
    expect(client.getQueryState(planned)?.isInvalidated).toBe(true);
    // The buttons wait until the panel can show what the account holds now.
    expect(result.current.busy).toBe(true);
    await act(async () => reread());
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(client.getQueryState(derived)?.isInvalidated).toBe(true);
  });
});

// inner#1490: a checkout or a plan change is one press of the account, held
// outside the panel; closing and reopening the panel finds it still waiting.
describe('useSubscriptionActions — one press, outside the panel', () => {
  it('keeps the chosen offer waiting when the panel is opened again', async () => {
    api.startSubscriptionCheckout.mockReturnValue(new Promise(() => {}));
    const first = setup();
    act(() => {
      first.result.current.choose({ tier: 'pro', period: 'month' }, { consented: true });
    });
    await waitFor(() => expect(api.startSubscriptionCheckout).toHaveBeenCalledTimes(1));

    const reopened = setup();
    expect(reopened.result.current.busy).toBe(true);
    expect(reopened.result.current.pending).toEqual({
      kind: 'choose',
      offer: { tier: 'pro', period: 'month' },
    });
    act(() => {
      reopened.result.current.choose({ tier: 'team', period: 'month' }, { consented: true });
    });
    expect(api.startSubscriptionCheckout).toHaveBeenCalledTimes(1);
    expect(api.startSubscriptionCheckout.mock.calls[0]?.[2]).toEqual(expect.any(String));
  });

  it('holds cancel and resume while a checkout is out', async () => {
    api.startSubscriptionCheckout.mockReturnValue(new Promise(() => {}));
    const { result } = setup();
    act(() => {
      result.current.choose({ tier: 'pro', period: 'month' }, { consented: true });
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => {
      result.current.cancel();
    });
    expect(api.cancelSubscription).not.toHaveBeenCalled();
  });
});
