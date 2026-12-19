// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The consent a buyer ticks on a prepaid renewal or upgrade travels in the request body as `consented: true`, the
 * way a credit pack's does (inner#2158 §13, §21 Q-consent-control; PD-C1). The calls take it as a trailing optional
 * argument; without it the body carries no `consented` field.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/api/request', () => ({
  apiPost: vi.fn(),
  runOnceRequest: (key: string) => ({ headers: { 'Idempotency-Key': key } }),
}));

import { apiPost } from '@web/data/api/request';
import { changeSubscriptionPlan, startSubscriptionCheckout } from '@web/data/api/subscription';

const HREF = 'https://app.test/s/mine';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiPost).mockResolvedValue({ url: 'https://pay.example.test/pay/p1' });
});

describe('startSubscriptionCheckout consent (PD-C1)', () => {
  it('sends consented: true when the buyer ticked the consent', async () => {
    await startSubscriptionCheckout({ tier: 'pro', period: 'year' }, HREF, 'key-1', true);
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/checkout',
      { tier: 'pro', period: 'year', return_url: HREF, consented: true, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { headers: { 'Idempotency-Key': 'key-1' } },
    );
  });

  it('sends no consent field when none is given', async () => {
    await startSubscriptionCheckout({ tier: 'pro', period: 'month' }, HREF, 'key-2');
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/checkout',
      { tier: 'pro', period: 'month', return_url: HREF, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { headers: { 'Idempotency-Key': 'key-2' } },
    );
  });
});

describe('changeSubscriptionPlan consent (PD-C1)', () => {
  it('sends consented: true with a prepaid upgrade the buyer consented to', async () => {
    await changeSubscriptionPlan({ tier: 'team', period: 'month' }, 'key-3', HREF, true);
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/change',
      { tier: 'team', period: 'month', return_url: HREF, consented: true, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { headers: { 'Idempotency-Key': 'key-3' } },
    );
  });
});
