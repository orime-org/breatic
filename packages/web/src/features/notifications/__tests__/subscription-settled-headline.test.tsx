// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { setLocale, t } from '@breatic/shared';
import { notificationHeadline } from '@web/features/notifications/notification-headline';
import { EMPTY_RESOLVED, type Notification } from '@web/data/api/notifications';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

const payload = {
  version: 1, fromStoredTier: 'pro', toStoredTier: 'base', asOf: '2026-11-30T04:00:00.000Z',
  subscriptionSituation: 'none', effectiveTier: 'team',
  survivingSources: [{ kind: 'manual', tier: 'team', expiresAt: '2099-01-01T00:00:00.000Z' }],
};

/** Render only the public headline through the real locale engine. */
function headline(event: Record<string, unknown>): string {
  const notification: Notification = { id: 'settlement-one', userId: 'account-one', type: 'membership.subscription_settled', payload: event, projectId: null, readAt: null, expiresAt: null, createdAt: payload.asOf, updatedAt: payload.asOf, deletedAt: null };
  return render(<MemoryRouter>{notificationHeadline(notification, EMPTY_RESOLVED, t)}</MemoryRouter>).container.textContent ?? '';
}

describe('factual subscription settlement bell', () => {
  it.each(LOCALE_CATALOGS)('shows event-time Team and its manual expiry in %s', (locale, catalog) => {
    setLocale(locale);
    const text = headline(payload);
    const word = (key: string): string => String(readPath(catalog, key));
    expect(text).toContain(word('notifications.subscriptionSettled.title'));
    expect(text).toContain(word('notifications.subscriptionSettled.situation.none'));
    for (const part of word('notifications.subscriptionSettled.source.manual').split(/\{\w+\}/)) expect(text).toContain(part);
    expect(text).toContain(word('membership.tier.team'));
    // The year in the language's own calendar: Thai counts it from the Buddha.
    expect(text).toContain(new Intl.DateTimeFormat(locale, { year: 'numeric' }).formatToParts(new Date(payload.survivingSources[0]!.expiresAt)).find((part) => part.type === 'year')!.value);
    expect(text).not.toContain('membership.subscription_settled');
  });

  it.each([
    { situation: 'firstPaymentUnsettled', label: '首次付款尚未完成' },
    { situation: 'unexpected', label: '订阅状态暂不可用' },
  ])('preserves the actual $situation label instead of claiming a subscription ended', ({ situation, label }) => {
    setLocale('zh-CN');
    const text = headline({ ...payload, subscriptionSituation: situation, effectiveTier: 'base', survivingSources: [] });
    expect(text).toContain(label);
    expect(text).toContain('入门版');
    expect(text).not.toContain('会员已结束');
  });

  it('shows an unavailable detail for a malformed new payload without leaking its fields', () => {
    setLocale('zh-CN');
    const text = headline({ version: 100, operatorReason: 'private-operator-reason' });
    expect(text).toContain('订阅相关会员状态已更新');
    expect(text).toContain('通知详情暂不可用');
    expect(text).not.toContain('private-operator-reason');
  });

  it('retains the historical membership-ended renderer', () => {
    setLocale('en');
    const old: Notification = { id: 'old', userId: 'account-one', type: 'membership.ended', payload: { fromTier: 'pro' }, projectId: null, readAt: null, expiresAt: null, createdAt: payload.asOf, updatedAt: payload.asOf, deletedAt: null };
    const result = render(<MemoryRouter>{notificationHeadline(old, EMPTY_RESOLVED, t)}</MemoryRouter>);
    expect(result.container.textContent).toBe('Your PRO membership has ended');
  });
});
