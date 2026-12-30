// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { expect, type Page } from 'playwright/test';

import { liveModuleUrl } from './live-module';

/**
 * Switch the interface language through its menu; the account's choice outranks the browser's.
 * @param p - The page.
 * @param code - The locale to switch to.
 */
export async function switchLanguage(p: Page, code: string): Promise<void> {
  await p.getByTestId('lang-trigger').click();
  await expect(p.getByTestId('lang-popover')).toBeVisible();
  await p.getByTestId(`lang-option-${code}`).click();
  await expect(p.getByTestId('lang-popover')).toHaveCount(0);
}

/**
 * Show this page in one language without touching the account: the stored
 * choice covers the first frame and `/auth/me` is told the account reads it,
 * so nothing switches it back.
 * @param page - The page, before it loads.
 * @param code - The language.
 */
export async function inLanguage(page: Page, code: string): Promise<void> {
  await page.addInitScript((locale) => window.localStorage.setItem('breatic.locale', locale), code);
  await page.route('**/api/v1/auth/me', async (route) => {
    try {
      const response = await route.fetch();
      const body = (await response.json()) as { data: Record<string, unknown> };
      await route.fulfill({ response, json: { ...body, data: { ...body.data, locale: code } } });
    } catch (err) {
      // The page may ask again just as the test ends; nobody waits for that answer.
      if (!/Test ended|has been closed|has been disposed/.test(String(err))) throw err;
    }
  });
}

/**
 * Change the language of the page as it stands, with whatever is open on it;
 * the account keeps the one it has.
 * @param page - The page.
 * @param code - The language.
 */
export async function changeLanguage(page: Page, code: string): Promise<void> {
  const at = await liveModuleUrl(page, 'i18n/locale-bootstrap.ts');
  await page.evaluate(async ([url, locale]) => { await (await import(/* @vite-ignore */ url)).changeLocale(locale); }, [at, code] as const);
  await expect(page.locator('html')).toHaveAttribute('lang', code);
}
