// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));

vi.mock('@web/data/api/subscription', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmMembershipCheckout: confirm,
}));
vi.mock('@web/stores/current-user', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refreshCurrentUser: vi.fn(async () => undefined),
}));

import { useMembershipCheckoutReturn } from '@web/features/membership/use-membership-checkout-return';
import { STUDIO_USAGE_QUERY_ROOT } from '@web/data/api/usage';
import { referralQueryKey } from '@web/features/referral/referral-query';
import { useCurrentUserStore } from '@web/stores';

beforeEach(() => {
  vi.clearAllMocks();
  useCurrentUserStore.setState({ user: { id: 'u1' } as never, role: null, loading: false, bootstrapped: true });
});

describe('returning from a membership checkout (inner#1868 §8)', () => {
  it('reads again the referral view, since the first-period discount may now be used, and the Usage tab', async () => {
    confirm.mockResolvedValue({ tier: 'pro', subscription: null, conversion: null });
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/studio?membership=1&session_id=cs_1']}>{children}</MemoryRouter>
      </QueryClientProvider>
    );
    renderHook(() => useMembershipCheckoutReturn(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: referralQueryKey('u1') })));
    // The Usage tab the buyer may have come back to shows the plan's storage (inner#1040).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: STUDIO_USAGE_QUERY_ROOT });
  });

  it('takes every return parameter out of the address after a cancel on the payment page, and confirms nothing', async () => {
    const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/studio?tab=plan&membership=1&cancelled=1&payment_id=pay_1']}>{children}</MemoryRouter>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => {
        useMembershipCheckoutReturn();
        return useLocation().search;
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current).toBe('?tab=plan'));
    expect(confirm).not.toHaveBeenCalled();
  });
});
