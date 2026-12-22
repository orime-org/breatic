// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid expiry reminder in the bell (inner#2158 §13, PD-33): it names the tier and the
 * end date, says the account returns to the Starter tier with its work kept, and offers the way to renew. The
 * other languages render their own copy, never the type or a catalog key.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import { notificationHeadline } from '@web/features/notifications/notification-headline';
import { EMPTY_RESOLVED, type Notification } from '@web/data/api/notifications';

const PERIOD_END = '2027-01-15T04:00:00.000Z';

/**
 * Render the bell row of one expiring term.
 * @param payload - The stored payload.
 * @returns Its text.
 */
function headline(payload: Record<string, unknown>): string {
  const notification: Notification = {
    id: 'expiring-one',
    userId: 'account-one',
    type: 'membership.expiring' as unknown as Notification['type'],
    payload,
    projectId: null,
    readAt: null,
    expiresAt: null,
    createdAt: '2027-01-10T04:00:00.000Z',
    updatedAt: '2027-01-10T04:00:00.000Z',
    deletedAt: null,
  };
  return render(<MemoryRouter>{notificationHeadline(notification, EMPTY_RESOLVED, t)}</MemoryRouter>).container.textContent ?? '';
}

afterEach(() => {
  setLocale('en');
});

describe('the membership.expiring bell (PD-33)', () => {
  it('says in zh-CN when the term ends, what follows, and offers to renew', () => {
    setLocale('zh-CN');
    const text = headline({ tier: 'pro', periodEnd: PERIOD_END });
    expect(text).toContain('你的专业版会员将于 2027年1月15日 到期');
    expect(text).toContain('到期后回到入门版，已有内容保留。');
    expect(text).toContain('去续费');
  });

  it('names the team tier', () => {
    setLocale('zh-CN');
    expect(headline({ tier: 'team', periodEnd: PERIOD_END })).toContain('你的团队版会员将于 2027年1月15日 到期');
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== 'zh-CN'))('renders real %s copy', (locale) => {
    setLocale(locale);
    const text = headline({ tier: 'pro', periodEnd: PERIOD_END });
    // The year in the language's own calendar: Thai counts it from the Buddha.
    expect(text).toContain(new Intl.DateTimeFormat(locale, { year: 'numeric' }).formatToParts(new Date(PERIOD_END)).find((part) => part.type === 'year')!.value);
    expect(text).not.toContain('membership.expiring');
    expect(text).not.toMatch(/notifications\./);
    expect(text).not.toContain('你的专业版会员');
  });
});
