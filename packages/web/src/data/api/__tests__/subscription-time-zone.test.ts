// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A prepaid renewal or upgrade carries the browser's IANA zone as `time_zone`, read where the credit pack's checkout
 * reads it (`Intl.DateTimeFormat().resolvedOptions().timeZone`), so the billing service can write the payment time of
 * its mails, a payment sent back included, in the user's local time (inner#2158 §9, §13; PD-T1, PD-T2).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/api/request', () => ({
  apiPost: vi.fn(),
  runOnceRequest: (key: string) => ({ headers: { 'Idempotency-Key': key } }),
}));

import { apiPost } from '@web/data/api/request';
import { changeSubscriptionPlan, startSubscriptionCheckout } from '@web/data/api/subscription';

const HREF = 'https://app.test/s/mine';
/** A zone no test machine reports by itself, so only the browser's reading can put it in the body. */
const BROWSER_ZONE = 'Pacific/Chatham';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiPost).mockResolvedValue({ url: 'https://pay.example.test/pay/p1' });
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), timeZone: BROWSER_ZONE };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The body of the one request sent.
 * @returns It.
 */
function sentBody(): unknown {
  expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
  return vi.mocked(apiPost).mock.calls[0][1];
}

describe('startSubscriptionCheckout time_zone (PD-T1)', () => {
  it('sends the browser\'s zone with a prepaid renewal', async () => {
    await startSubscriptionCheckout({ tier: 'pro', period: 'year' }, HREF, 'key-1', { consented: true });
    expect(sentBody()).toMatchObject({ tier: 'pro', period: 'year', return_url: HREF, consented: true, time_zone: BROWSER_ZONE });
  });
});

describe('changeSubscriptionPlan time_zone (PD-T2)', () => {
  it('sends the browser\'s zone with a prepaid upgrade', async () => {
    await changeSubscriptionPlan({ tier: 'team', period: 'month' }, 'key-2', { consented: true }, HREF);
    expect(sentBody()).toMatchObject({ tier: 'team', period: 'month', return_url: HREF, consented: true, time_zone: BROWSER_ZONE });
  });
});
