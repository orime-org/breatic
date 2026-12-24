// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The rows of a settings popover that open a second panel: a name, what it
 * stands on and a chevron, on one line.
 */
import { INTERFACE_LOCALE_CODES } from '@breatic/shared';
import { expect, type Locator, type Page } from 'playwright/test';

import { changeLanguage } from './language';

/** The most room between a row's value and its chevron, in px. */
const VALUE_TO_CHEVRON = 10;

/**
 * Check in every interface language that each row shows its name whole, clear
 * of its value, and its value ends where the row does. It leaves the page in
 * English.
 * @param page - The page, with the popover open.
 * @param rows - The rows.
 */
export async function rowNamesWhole(page: Page, rows: readonly Locator[]): Promise<void> {
  for (const language of [...INTERFACE_LOCALE_CODES.filter((code) => code !== 'en'), 'en']) {
    await changeLanguage(page, language);
    for (const row of rows) {
      const read = await row.evaluate((el) => {
        const [name, value, chevron] = [...el.children] as [Element, Element, Element];
        const wordsOf = (of: Element): DOMRect => {
          const range = document.createRange();
          range.selectNodeContents(of);
          return range.getBoundingClientRect();
        };
        const [words, beside, after] = [wordsOf(name), value.getBoundingClientRect(), chevron.getBoundingClientRect()];
        const rtl = getComputedStyle(el).direction === 'rtl';
        return {
          name: name.textContent ?? '',
          missing: Math.max(0, words.width - name.getBoundingClientRect().width),
          value: beside.width,
          covers: Math.max(0, rtl ? beside.right - words.left : words.right - beside.left),
          toChevron: Math.round(rtl ? beside.left - after.right : after.left - beside.right),
        };
      });
      expect.soft(read.missing, `px missing from "${read.name}" in ${language}`).toBeLessThan(0.1);
      expect.soft(read.value, `px the value of "${read.name}" has in ${language}`).toBeGreaterThan(0);
      expect.soft(read.covers, `px "${read.name}" covers of its value in ${language}`).toBe(0);
      expect.soft(read.toChevron, `from the value of "${read.name}" to the row's end in ${language}`).toBeLessThanOrEqual(VALUE_TO_CHEVRON);
    }
  }
}
