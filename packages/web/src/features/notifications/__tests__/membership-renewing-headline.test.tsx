// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The bell before an automatic membership charge (inner#1111): which tier renews when, how much is charged and how
 * often, with the way to the membership page.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import { notificationHeadline } from '@web/features/notifications/notification-headline';
import { EMPTY_RESOLVED, type Notification } from '@web/data/api/notifications';

const PAYLOAD = { tier: 'pro', period: 'month', chargeAt: '2027-01-24T12:00:00.000Z', amountCents: 2159, currency: 'usd' };

/**
 * Render the bell row of one coming charge.
 * @param payload - The stored payload.
 * @returns Its text.
 */
function headline(payload: Record<string, unknown>): string {
  const notification: Notification = {
    id: 'renewing-one',
    userId: 'account-one',
    type: 'membership.renewing',
    payload,
    projectId: null,
    readAt: null,
    expiresAt: null,
    createdAt: '2027-01-17T04:00:00.000Z',
    updatedAt: '2027-01-17T04:00:00.000Z',
    deletedAt: null,
  };
  return render(<MemoryRouter>{notificationHeadline(notification, EMPTY_RESOLVED, t)}</MemoryRouter>).container.textContent ?? '';
}

afterEach(() => {
  cleanup();
  setLocale('en');
});

describe('the membership.renewing bell', () => {
  it('says when a monthly membership is charged, how much, and leads to the membership page', () => {
    setLocale('zh-CN');
    const text = headline(PAYLOAD);
    expect(text).toContain('你的专业版会员将于 2027年1月24日 自动续费');
    expect(text).toContain('届时扣 US$21.59（含税）。会员每月续费一次。');
    expect(screen.getByRole('link', { name: '管理会员' }).getAttribute('href')).toBe('/studio?panel=membership');
  });

  it('says a yearly membership renews every year', () => {
    setLocale('zh-CN');
    expect(headline({ ...PAYLOAD, tier: 'team', period: 'year' })).toContain('届时扣 US$21.59（含税）。会员每年续费一次。');
  });

  // The amount is the next charge alone, after any balance or carried-over
  // difference, so no sentence may say it is what every period costs.
  it.each([
    ['en', ' including tax will be charged. The membership renews every month.', ' including tax will be charged. The membership renews every year.'],
    ['zh-TW', '（含稅）。會員每月續費一次。', '（含稅）。會員每年續費一次。'],
    ['ja', '（税込み）を請求します。メンバーシップは毎月更新されます。', '（税込み）を請求します。メンバーシップは毎年更新されます。'],
    ['ko', '(세금 포함)이 청구됩니다. 멤버십은 매월 갱신됩니다.', '(세금 포함)이 청구됩니다. 멤버십은 매년 갱신됩니다.'],
  ])('states the amount and how often it renews apart in %s', (locale, month, year) => {
    setLocale(locale);
    expect(headline(PAYLOAD)).toContain(`21.59${month}`);
    cleanup();
    expect(headline({ ...PAYLOAD, period: 'year' })).toContain(`21.59${year}`);
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== 'zh-CN'))('renders real %s copy', (locale) => {
    setLocale(locale);
    const text = headline(PAYLOAD);
    // The year in the language's own calendar: Thai counts it from the Buddha.
    expect(text).toContain(locale === 'th' ? '2570' : '2027');
    expect(text).toMatch(/21[.,]59/);
    expect(text).not.toMatch(/notifications\./);
    expect(text).not.toContain('你的专业版会员');
  });
});
