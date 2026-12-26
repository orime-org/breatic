// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The membership panel for a prepaid term, and tax-included credit prices
 * (inner#2158), driven through the real panel in the Simplified Chinese
 * interface.
 *
 * A local deployment sells nothing, so every read and write the panel makes
 * about money is answered here: the membership answer, the two membership
 * writes, the pack list, and the cashier page the writes send the browser to.
 * Nothing reaches a billing service, and nothing is written to the account:
 * the interface language comes from this browser's storage and a patched
 * `/auth/me`, never from the language menu.
 *
 *   pnpm --filter @breatic/web test:smoke tests/smoke/prepaid-membership-panel.spec.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AccountMembership, MembershipLimits, SubscriptionSummary } from '@breatic/shared';
import { expect, type Locator, type Page } from 'playwright/test';

import { test } from '../helpers/slot';

// A fixed zone, so the zone the writes carry can be compared exactly.
test.use({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Singapore' });

const DAY_MS = 86_400_000;

/** Where the membership writes send the browser in place of the cashier. */
const CASHIER = 'https://cashier.example.test';

/**
 * A reader of one language's catalog.
 * @param code - The language.
 * @returns A function giving a message from that catalog, with its placeholders filled.
 */
function catalog(code: string): (path: string, vars?: Record<string, string | number>) => string {
  const messages: unknown = JSON.parse(readFileSync(join(__dirname, `../../../../locales/${code}.json`), 'utf8'));
  return (path, vars = {}) => {
    const value = path.split('.').reduce<unknown>(
      (node, part) => (node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
      messages,
    );
    if (typeof value !== 'string') throw new Error(`locales/${code}.json has no string at ${path}`);
    return value.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole));
  };
}

/** A message from the Simplified Chinese catalog, with its placeholders filled. */
const zh = catalog('zh-CN');

const LIMITS: MembershipLimits = {
  team_studios: 1,
  projects_per_studio: 50,
  concurrent_editors: 5,
  studio_members: 10,
  project_members: 10,
  storage_bytes: 100 * 1024 ** 3,
  running_tasks_per_user: 3,
};

/**
 * A price in CNY minor units, the sample currency these cases are written in.
 * @param priceCents - The amount.
 * @returns The price.
 */
const cny = (priceCents: number): { priceCents: number; currency: string } => ({ priceCents, currency: 'cny' });

const CATALOG: AccountMembership['catalog'] = [
  { tier: 'base', limits: { ...LIMITS, team_studios: 0 }, prices: { month: null, year: null } },
  { tier: 'pro', limits: LIMITS, prices: { month: cny(4900), year: cny(49000) } },
  { tier: 'team', limits: { ...LIMITS, team_studios: 3 }, prices: { month: cny(9900), year: cny(99000) } },
];

/** What upgrading the running Pro term to Team costs now. */
const TEAM_QUOTE = { amountCents: 3333, currency: 'cny' };

/**
 * The panel's answer for an account on a prepaid term.
 * @param tier - The tier in force on the account.
 * @param subscription - The term.
 * @returns The answer.
 */
function prepaidMembership(tier: 'base' | 'pro' | 'team', subscription: SubscriptionSummary): AccountMembership {
  return {
    tier,
    limits: LIMITS,
    usage: { teamStudios: 0, storageBytes: 0 },
    storageLimitBytes: LIMITS.storage_bytes,
    catalog: CATALOG,
    subscription,
    taxIncluded: true,
    upgradeQuotes: subscription.state === 'active' && tier === 'pro' ? { team: TEAM_QUOTE } : null,
    planKind: 'prepaid',
  };
}

/**
 * A prepaid term of one tier that ends some days from now.
 * @param tier - The tier bought.
 * @param days - Days until it ends; negative for one that has ended.
 * @returns The term.
 */
function term(tier: 'pro' | 'team', days: number): SubscriptionSummary {
  return {
    state: days > 0 ? 'active' : 'none',
    tier,
    period: 'month',
    // An hour short of whole days, so "days left" rounds up to `days`.
    currentPeriodEnd: new Date(Date.now() + days * DAY_MS - 3_600_000).toISOString(),
    cancelAtPeriodEnd: false,
    payableInvoiceUrl: null,
    planKind: 'prepaid',
    expiryReminderDays: 5,
  };
}

/**
 * Show this page in one language without touching the account: the stored
 * choice covers the first frame and `/auth/me` is told the account reads it,
 * so nothing switches it back.
 * @param page - The page, before it loads.
 * @param code - The language.
 */
async function inLanguage(page: Page, code: string): Promise<void> {
  await page.addInitScript((locale) => window.localStorage.setItem('breatic.locale', locale), code);
  await page.route('**/api/v1/auth/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, data: { ...body.data, locale: code } } });
  });
}

/**
 * Show this page in Simplified Chinese without touching the account.
 * @param page - The page, before it loads.
 */
async function inChinese(page: Page): Promise<void> {
  await inLanguage(page, 'zh-CN');
}

/**
 * Open the membership panel from the account menu, answered with a prepaid term.
 * @param page - The page.
 * @param membership - The panel's answer.
 * @param code - The interface language.
 * @returns The panel.
 */
async function openPanel(page: Page, membership: AccountMembership, code = 'zh-CN'): Promise<Locator> {
  const say = catalog(code);
  await inLanguage(page, code);
  await page.route('**/api/v1/account/membership', (route) => route.fulfill({ json: { data: membership } }));
  await page.route((url) => url.origin === CASHIER, (route) => route.fulfill({ contentType: 'text/html', body: '<p>cashier</p>' }));
  await page.goto('/studio');
  await page.getByRole('button', { name: say('studio.topBar.account'), exact: true }).click();
  await page.getByTestId('account-menu').getByRole('menuitem', { name: new RegExp(`^${say('studio.topBar.membership')}`) }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByTestId('current-tier-name')).toBeVisible({ timeout: 20_000 });
  return panel;
}

/**
 * Catch the JSON body of the next POST to a path, answering it with a cashier page.
 * @param page - The page that will send it.
 * @param path - The path under `/api/v1`.
 * @param cashierPath - Where the answer sends the browser, on the cashier origin.
 * @returns The body, once it was sent.
 */
function catchPost(page: Page, path: string, cashierPath: string): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    void page.route(`**/api/v1${path}`, async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback();
        return;
      }
      resolve(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { data: { url: `${CASHIER}${cashierPath}` } } });
    });
  });
}

/**
 * A date the way the panel writes one in Chinese, formatted by the page.
 * @param page - The page.
 * @param iso - The instant.
 * @returns The date.
 */
function zhDate(page: Page, iso: string): Promise<string> {
  return page.evaluate(
    (at) => new Date(at).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }),
    iso,
  );
}

/**
 * An amount the way the panel writes money in Chinese, formatted by the page.
 * @param page - The page.
 * @param cents - The amount in cents.
 * @returns The amount.
 */
function zhMoney(page: Page, cents: number): Promise<string> {
  return page.evaluate((c) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(c / 100), cents);
}

test('a running prepaid Pro term shows its end, renews Pro, upgrades to Team with the quote and holds nothing else', async ({ page }) => {
  const running = term('pro', 20);
  const panel = await openPanel(page, prepaidMembership('pro', running));

  await expect(panel.getByTestId('subscription-billing-line')).toHaveText(
    zh('membership.prepaid.expiresOn', { date: await zhDate(page, running.currentPeriodEnd!) }),
  );
  // Twenty days out is outside the reminder window.
  await expect(panel.getByTestId('subscription-notice')).toHaveCount(0);

  await expect(panel.getByTestId('membership-choose-pro')).toHaveText(zh('membership.action.renew'));
  await expect(panel.getByTestId('membership-choose-team')).toHaveText(
    zh('membership.action.upgradeFor', { amount: await zhMoney(page, TEAM_QUOTE.amountCents) }),
  );
  await expect(panel.getByTestId('tier-card-team')).toContainText(zh('membership.prepaid.prorateMonth', { days: 20 }));
  // The free tier carries no control while a term runs, as the demo draws it.
  await expect(panel.getByTestId('tier-card-base').getByRole('button')).toHaveCount(0);

  await expect(panel.getByTestId('membership-cancel')).toHaveCount(0);
  await expect(panel.getByTestId('membership-resume')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: zh('membership.action.choose', { tier: zh('membership.tier.pro') }) })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: zh('membership.action.choose', { tier: zh('membership.tier.team') }) })).toHaveCount(0);

  await expect(panel.getByTestId('membership-tax-note')).toHaveText(zh('membership.taxIncludedNote'));
  await expect(panel.getByTestId('membership-prepaid-note')).toHaveText(zh('membership.prepaid.noAutoCharge'));
});

test('a running prepaid Team term offers the lower priced tier only after it ends', async ({ page }) => {
  const panel = await openPanel(page, prepaidMembership('team', term('team', 20)));

  await expect(panel.getByTestId('membership-choose-team')).toHaveText(zh('membership.action.renew'));
  const pro = panel.getByTestId('tier-card-pro').getByRole('button', { name: zh('membership.action.afterExpiry') });
  await expect(pro).toBeVisible();
  await expect(pro).toBeDisabled();
  await expect(panel.getByTestId('membership-choose-pro')).toHaveCount(0);
});

test('renewing a prepaid term waits for consent and sends the period, consent, return address and zone', async ({ page }) => {
  const panel = await openPanel(page, prepaidMembership('pro', term('pro', 20)));
  const sent = catchPost(page, '/account/subscription/checkout', '/renew');

  await panel.getByTestId('membership-choose-pro').click();
  const dialog = page.getByRole('dialog', { name: zh('membership.prepaidDialog.renewTitle', { tier: zh('membership.tier.pro') }) });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(zh('membership.prepaidDialog.noAutoCharge'));
  await dialog.getByTestId('prepaid-period-year').click();

  const pay = dialog.getByTestId('membership-pay');
  await expect(pay).toBeDisabled();
  await dialog.getByTestId('membership-consent-start').click();
  await expect(pay).toBeEnabled();
  await pay.click();

  const body = await sent;
  expect(body).toMatchObject({ tier: 'pro', period: 'year', consented: true, time_zone: 'Asia/Singapore' });
  expect(typeof body.return_url === 'string' && body.return_url.startsWith('http://localhost')).toBe(true);
  await page.waitForURL(`${CASHIER}/renew`);
});

test('upgrading a prepaid term waits for consent and sends the change with its return address and zone', async ({ page }) => {
  const panel = await openPanel(page, prepaidMembership('pro', term('pro', 20)));
  const sent = catchPost(page, '/account/subscription/change', '/upgrade');

  await panel.getByTestId('membership-choose-team').click();
  const dialog = page.getByRole('dialog', { name: zh('membership.prepaidDialog.upgradeTitle', { tier: zh('membership.tier.team') }) });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('membership-quote')).toContainText(
    zh('membership.prepaidDialog.taxIncluded', { amount: await zhMoney(page, TEAM_QUOTE.amountCents) }),
  );
  await expect(dialog).toContainText(zh('membership.prepaidDialog.upgradeNoteMonth'));

  const pay = dialog.getByTestId('membership-pay');
  await expect(pay).toBeDisabled();
  await dialog.getByTestId('membership-consent-start').click();
  await pay.click();

  const body = await sent;
  // An upgrade keeps the running term's period.
  expect(body).toMatchObject({ tier: 'team', period: 'month', consented: true, time_zone: 'Asia/Singapore' });
  expect(typeof body.return_url === 'string' && body.return_url.startsWith('http://localhost')).toBe(true);
  await page.waitForURL(`${CASHIER}/upgrade`);
});

test('a prepaid term inside its reminder window warns that it is ending', async ({ page }) => {
  const panel = await openPanel(page, prepaidMembership('pro', term('pro', 3)));

  await expect(panel.getByTestId('subscription-notice')).toHaveText(zh('membership.prepaid.expiringSoon', { days: 3 }));
});

test('an ended prepaid term says so and sells a new term behind the same consent', async ({ page }) => {
  const ended = term('pro', -2);
  const panel = await openPanel(page, prepaidMembership('base', ended));
  const sent = catchPost(page, '/account/subscription/checkout', '/buy');

  await expect(panel.getByTestId('subscription-ended-line')).toHaveText(
    zh('membership.prepaid.endedOn', { tier: zh('membership.tier.pro'), date: await zhDate(page, ended.currentPeriodEnd!) }),
  );
  await expect(panel.getByTestId('subscription-billing-line')).toHaveCount(0);

  const buy = panel.getByTestId('membership-choose-pro');
  await expect(buy).toHaveText(zh('membership.action.choose', { tier: zh('membership.tier.pro') }));
  await buy.click();
  const dialog = page.getByRole('dialog', { name: zh('membership.prepaidDialog.buyTitle', { tier: zh('membership.tier.pro') }) });
  await expect(dialog).toBeVisible();
  const pay = dialog.getByTestId('membership-pay');
  await expect(pay).toBeDisabled();
  await dialog.getByTestId('membership-consent-start').click();
  await pay.click();

  const body = await sent;
  expect(body).toMatchObject({ tier: 'pro', consented: true, time_zone: 'Asia/Singapore' });
  await page.waitForURL(`${CASHIER}/buy`);
});

test('an account that never bought one buys its first prepaid term behind the same consent', async ({ page }) => {
  const never: SubscriptionSummary = { state: 'none', tier: 'base', period: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, payableInvoiceUrl: null };
  const panel = await openPanel(page, prepaidMembership('base', never));
  const sent = catchPost(page, '/account/subscription/checkout', '/first');

  await expect(panel.getByTestId('membership-prepaid-note')).toHaveText(zh('membership.prepaid.noAutoCharge'));
  await panel.getByTestId('membership-choose-pro').click();
  const dialog = page.getByRole('dialog', { name: zh('membership.prepaidDialog.buyTitle', { tier: zh('membership.tier.pro') }) });
  await expect(dialog).toBeVisible();
  const pay = dialog.getByTestId('membership-pay');
  await expect(pay).toBeDisabled();
  await dialog.getByTestId('membership-consent-start').click();
  await pay.click();

  expect(await sent).toMatchObject({ tier: 'pro', consented: true, time_zone: 'Asia/Singapore' });
  await page.waitForURL(`${CASHIER}/first`);
});

test('tax-included credit packs say the price includes tax and never "before tax"', async ({ page }) => {
  await inChinese(page);
  // A local deployment sells no credits; the overview is told it does.
  await page.route('**/api/v1/credits/overview**', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, data: { ...body.data, selling: true } } });
  });
  await page.route('**/api/v1/payment/tiers', (route) => route.fulfill({
    json: {
      data: {
        packs: [{ credits: 1000, priceCents: 8000, currency: 'cny' }],
        refundLines: ['Refund rule.'],
        consentText: 'I agree.',
        confirmTimeoutMs: 60_000,
        taxIncluded: true,
      },
    },
  }));
  await page.goto('/studio');
  await page.getByRole('button', { name: zh('studio.topBar.account'), exact: true }).click();
  await page.getByTestId('account-menu').getByRole('menuitem', { name: new RegExp(`^${zh('studio.topBar.credits')}`) }).click();
  await page.getByRole('tab', { name: zh('credits.section.buy') }).click();

  const notice = page.getByTestId('buy-tax-notice');
  await expect(notice).toHaveText(zh('credits.buy.taxIncludedNotice'), { timeout: 20_000 });
  const pack = page.getByTestId('credit-pack');
  await expect(pack).toHaveCount(1);
  await pack.getByRole('button', { name: zh('credits.buy.action') }).click();

  const note = page.getByTestId('confirm-tax-note');
  await expect(note).toHaveText(zh('credits.buy.confirmTaxIncluded', { amount: await zhMoney(page, 8000) }));
  const dialog = page.getByRole('dialog', { name: zh('credits.buy.confirmTitle') });
  await expect(dialog).not.toContainText(zh('credits.buy.confirmTax'));
  await expect(page.getByText(zh('credits.buy.taxNotice'))).toHaveCount(0);
  await expect(page.getByText(zh('credits.purchase.beforeTax', { amount: '' }).trim())).toHaveCount(0);
});

/**
 * Whether every button of a card is drawn inside the card.
 * @param card - The card.
 * @returns The labels of the buttons that reach past its edges.
 */
async function buttonsOutside(card: Locator): Promise<string[]> {
  return card.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    return [...element.querySelectorAll('button, a')].flatMap((button) => {
      const box = button.getBoundingClientRect();
      const inside = box.left >= frame.left - 0.5 && box.right <= frame.right + 0.5 && button.scrollWidth <= button.clientWidth + 1;
      return inside ? [] : [button.textContent ?? ''];
    });
  });
}

for (const held of ['pro', 'team'] as const) {
  test(`in English, every card's button stays inside its card while a prepaid ${held} term runs`, async ({ page }) => {
    const panel = await openPanel(page, prepaidMembership(held, term(held, 20)), 'en');
    for (const tier of ['base', 'pro', 'team', 'enterprise']) {
      expect(await buttonsOutside(panel.getByTestId(`tier-card-${tier}`)), tier).toEqual([]);
    }
  });
}

test('choosing the other period in a prepaid confirmation leaves its buttons where they are', async ({ page }) => {
  const panel = await openPanel(page, prepaidMembership('pro', term('pro', 20)));
  await panel.getByTestId('membership-choose-pro').click();
  const dialog = page.getByRole('dialog', { name: zh('membership.prepaidDialog.renewTitle', { tier: zh('membership.tier.pro') }) });
  const cancel = dialog.getByRole('button', { name: zh('common.cancel'), exact: true });
  const pay = dialog.getByTestId('membership-pay');
  await dialog.getByTestId('prepaid-period-month').click();
  const before = { cancel: await cancel.boundingBox(), pay: await pay.boundingBox() };

  await dialog.getByTestId('prepaid-period-year').click();

  await expect(pay).toContainText(await zhMoney(page, 49000));
  expect({ cancel: await cancel.boundingBox(), pay: await pay.boundingBox() }).toEqual(before);
});
