// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INTERFACE_LOCALE_CODES } from '@breatic/shared';
import { expect } from 'playwright/test';
import { test } from '../helpers/slot';

// Signed out: a visitor's language is the one stored in the browser, while a
// signed-in page follows the account's.
test.use({ storageState: { cookies: [], origins: [] } });

/** The website's home page for each of its 14 languages: English at the root, every other under /<code>/. */
const WEBSITE_HOME: Record<string, string> = {
  en: '/', 'zh-CN': '/zh-CN/', 'zh-TW': '/zh-TW/', ja: '/ja/', ko: '/ko/', es: '/es/', 'pt-BR': '/pt-BR/',
  de: '/de/', fr: '/fr/', ar: '/ar/', ru: '/ru/', uk: '/uk/', tr: '/tr/', th: '/th/',
};

for (const locale of INTERFACE_LOCALE_CODES) {
  const catalog = JSON.parse(readFileSync(resolve(__dirname, '../../../../locales', `${locale}.json`), 'utf8')) as { notFound: { heading: string } };
  // A language missing from the website table fails the link assertion.
  const home = WEBSITE_HOME[locale] ?? 'missing from the website table';
  for (const theme of ['light', 'dark']) {
    test(`404 renders ${locale} in ${theme}`, async ({ page }, testInfo) => {
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem('breatic.locale', locale);
        localStorage.setItem('breatic.theme', theme);
      }, { locale, theme });
      await page.goto('/missing-top-level');
      await expect(page.getByRole('heading', { name: catalog.notFound.heading })).toBeVisible();
      await expect(page.getByRole('link')).toHaveAttribute('href', home);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.screenshot({ path: testInfo.outputPath(`404-${locale}-${theme}.png`) });
    });
  }
}
