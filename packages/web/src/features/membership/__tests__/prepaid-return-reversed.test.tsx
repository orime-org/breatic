// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Coming back from a prepaid order the billing service could not fulfil (inner#2158 §9, §21 Q-membership-confirm;
 * PD-C4): the confirm answer carries no conversion and `outcome: "reversed"`, and the page says the membership did
 * not start and the payment went back, in the interface language, and never says the membership took effect.
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { setLocale, t } from '@breatic/shared';

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }));

vi.mock('@web/data/api/subscription', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmMembershipCheckout: confirm,
}));
vi.mock('@web/stores/current-user', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refreshCurrentUser: vi.fn(async () => undefined),
}));
vi.mock('@web/lib/toast', () => ({ toast }));

import { useMembershipCheckoutReturn } from '@web/features/membership/use-membership-checkout-return';
import { useCurrentUserStore } from '@web/stores';

const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';

/**
 * Render the hook on the page a prepaid order's cashier sent the browser back to.
 */
function returnFromCashier(): void {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/studio?membership=1&session_id=${PAYMENT_ID}`]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  renderHook(() => useMembershipCheckoutReturn(), { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('zh-CN');
  useCurrentUserStore.setState({ user: { id: 'u1' } as never, role: null, loading: false, bootstrapped: true });
});
afterEach(() => {
  setLocale('en');
});

describe('a reversed prepaid order on return (PD-C4)', () => {
  it('says the membership did not start and the payment went back, and shows no success', async () => {
    confirm.mockResolvedValue({ tier: 'base', subscription: null, conversion: null, outcome: 'reversed' });

    returnFromCashier();

    const reversed = t('membership.checkout.reversed');
    expect(reversed).toBe('会员没有开通，款项已原路退回。');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reversed));
    expect(confirm).toHaveBeenCalledWith(PAYMENT_ID);
    expect(toast.success).not.toHaveBeenCalled();
  });
});
