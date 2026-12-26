// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The quote an auto-renewing purchase is confirmed on (inner#1058): asked for with the offer and the browser's time
 * zone, which the billing service writes the dates in the agreed sentences in.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/api/request', () => ({
  apiPost: vi.fn(),
  runOnceRequest: (key: string) => ({ headers: { 'Idempotency-Key': key } }),
}));

import { apiPost } from '@web/data/api/request';
import { changeSubscriptionPlan, quoteSubscription, startSubscriptionCheckout } from '@web/data/api/subscription';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const HREF = 'https://app.test/s/mine';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('quoteSubscription', () => {
  it('posts the offer and the time zone and answers with the quote', async () => {
    const quote = { kind: 'start' };
    vi.mocked(apiPost).mockResolvedValue(quote);

    expect(await quoteSubscription({ tier: 'pro', period: 'year' })).toBe(quote);

    expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/account/subscription/quote', { tier: 'pro', period: 'year', time_zone: ZONE });
  });
});

describe('a purchase confirmed on a quote', () => {
  it('names the quote on a checkout', async () => {
    await startSubscriptionCheckout({ tier: 'pro', period: 'year' }, HREF, 'key-1', { consented: true, quoted_at: 1_800_000_000 });
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/checkout',
      { tier: 'pro', period: 'year', return_url: HREF, consented: true, quoted_at: 1_800_000_000, time_zone: ZONE },
      { headers: { 'Idempotency-Key': 'key-1' } },
    );
  });

  it('names the quote and the amount shown on a change', async () => {
    await changeSubscriptionPlan({ tier: 'team', period: 'month' }, 'key-2', { consented: true, quoted_at: 1_800_000_000, due_cents: 4181 });
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/account/subscription/change',
      { tier: 'team', period: 'month', consented: true, quoted_at: 1_800_000_000, due_cents: 4181, time_zone: ZONE },
      { headers: { 'Idempotency-Key': 'key-2' } },
    );
  });
});
