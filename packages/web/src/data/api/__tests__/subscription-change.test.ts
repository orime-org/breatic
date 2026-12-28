// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The plan change request (inner#2158 §13, PD-8, CP-26): a prepaid upgrade is paid on the billing service's
 * cashier page, so its request carries where that page sends the browser back to; a change of an auto-renewing
 * subscription sends no return address.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/api/request', () => ({
  apiPost: vi.fn(),
  runOnceRequest: (key: string) => ({ headers: { 'Idempotency-Key': key } }),
}));

import { apiPost } from '@web/data/api/request';
import { changeSubscriptionPlan } from '@web/data/api/subscription';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiPost).mockResolvedValue({ url: 'https://pay.example.test/pay/p1' });
});

describe('changeSubscriptionPlan', () => {
  it('sends the return address with a prepaid upgrade', async () => {
    await changeSubscriptionPlan({ tier: 'team', period: 'month' }, 'key-1', { consented: true }, 'https://app.test/s/mine');
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/change',
      { tier: 'team', period: 'month', return_url: 'https://app.test/s/mine', consented: true, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { headers: { 'Idempotency-Key': 'key-1' } },
    );
  });

  it('sends no return address when none is given', async () => {
    await changeSubscriptionPlan({ tier: 'team', period: 'year' }, 'key-2', { consented: true });
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/change',
      { tier: 'team', period: 'year', consented: true, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { headers: { 'Idempotency-Key': 'key-2' } },
    );
  });
});
