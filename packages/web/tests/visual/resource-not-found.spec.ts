// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INTERFACE_LOCALE_CODES, officialSiteLocale } from '@breatic/shared';
import { expect } from 'playwright/test';
import { test } from '../helpers/slot';

// Signed out: a visitor's language is the one stored in the browser, while a
// signed-in page follows the account's.
test.use({ storageState: { cookies: [], origins: [] } });

for (const locale of INTERFACE_LOCALE_CODES) {
  const catalog = JSON.parse(readFileSync(resolve(__dirname, '../../../../locales', `${locale}.json`), 'utf8')) as { notFound: { heading: string } };
  // The home page is the website's, which has pages in fewer languages.
  const site = officialSiteLocale(locale);
  for (const theme of ['light', 'dark']) {
    test(`404 renders ${locale} in ${theme}`, async ({ page }, testInfo) => {
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem('breatic.locale', locale);
        localStorage.setItem('breatic.theme', theme);
      }, { locale, theme });
      await page.goto('/missing-top-level');
      await expect(page.getByRole('heading', { name: catalog.notFound.heading })).toBeVisible();
      await expect(page.getByRole('link')).toHaveAttribute('href', site === 'en' ? '/' : `/${site}/`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.screenshot({ path: testInfo.outputPath(`404-${locale}-${theme}.png`) });
    });
  }
}
