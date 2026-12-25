// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The bell before an automatic membership charge (inner#1111): which tier renews when, how much is charged and how
 * often, with the way to the membership page.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { setLocale, t } from '@breatic/shared';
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
    expect(text).toContain('届时扣 US$21.59（含税），每月一次。');
    expect(screen.getByRole('link', { name: '管理会员' }).getAttribute('href')).toBe('/studio?panel=membership');
  });

  it('says a yearly membership is charged once a year', () => {
    setLocale('zh-CN');
    expect(headline({ ...PAYLOAD, tier: 'team', period: 'year' })).toContain('届时扣 US$21.59（含税），每年一次。');
  });

  it.each(['en', 'zh-TW', 'ja', 'ko'])('renders real %s copy', (locale) => {
    setLocale(locale);
    const text = headline(PAYLOAD);
    expect(text).toContain('2027');
    expect(text).toContain('21.59');
    expect(text).not.toMatch(/notifications\./);
    expect(text).not.toContain('你的专业版会员');
  });
});
