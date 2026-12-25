// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the panel does when the server refuses an action because the account
 * is not in the state the panel showed (#307 A10b).
 *
 * A refused checkout is the case that matters: before refusing, the server
 * asked Stripe about a subscription the panel was showing as ended, found it
 * still live and stored it. The panel and the avatar menu then have to show
 * that, or the user keeps looking at a tier and buttons the server no
 * longer agrees with.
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
import { membershipQueryKey } from '@web/features/membership/membership-query';
import { useSubscriptionActions } from '@web/features/membership/use-subscription-actions';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';

/** The rendered hook and the client it reads through. */
interface Rendered {
  result: { current: ReturnType<typeof useSubscriptionActions> };
  client: QueryClient;
}

/**
 * Renders the hook inside a query client of its own.
 * @param subscription - The account's subscription.
 * @param closeConfirming - Closes the open confirmation.
 * @returns The hook result and the query client.
 */
function setup(subscription: SubscriptionSummary | null = null, closeConfirming: () => void = () => {}): Rendered {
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

describe('useSubscriptionActions — a refusal re-reads the account (#307 A10b)', () => {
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

  it('leaves the account alone when a checkout fails for any other reason', async () => {
    // The server's own final answer: without `Idempotency-Status: done` a 503
    // leaves the outcome unknown and the press keeps asking (inner#1490).
    api.startSubscriptionCheckout.mockRejectedValue(
      new ApiException({ status: 503, message: 'down', fromServer: true, idempotencyStatus: 'done' }),
    );
    const { result } = setup();

    act(() => {
      result.current.choose({ tier: 'pro', period: 'month' }, { consented: true });
    });

    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(refreshCurrentUser).not.toHaveBeenCalled();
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

describe('useSubscriptionActions — leaving a confirmation', () => {
  it('keeps the confirmation while the server has the change in hand', async () => {
    resetRunOnceForTests();
    api.changeSubscriptionPlan.mockReturnValue(new Promise(() => {}));
    const close = vi.fn();
    const { result } = setup({ state: 'active', tier: 'pro', period: 'month', currentPeriodEnd: null, cancelAtPeriodEnd: false, payableInvoiceUrl: null }, close);
    act(() => result.current.choose({ tier: 'team', period: 'month' }, { consented: true }));
    await waitFor(() => expect(api.changeSubscriptionPlan).toHaveBeenCalledTimes(1));

    act(() => result.current.leave());
    expect(close).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(true);
    resetRunOnceForTests();
  });
});
