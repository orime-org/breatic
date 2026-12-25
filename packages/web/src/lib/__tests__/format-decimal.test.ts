// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A decimal as the interface language writes it, for a reading and for a number box alike (inner#2466): a German reads and
 * types 1,5 for one and a half, so the box that opens at 1.5 has to show 1,5.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LOCALE_CODES, setLocale } from '@breatic/shared';

import { formatDecimal, formatPercent } from '@web/lib/format-decimal';
import { parseAmount, parseDecimal } from '@web/lib/parse-decimal';

const COMMA: readonly string[] = ['de', 'fr', 'es', 'pt-BR', 'ru', 'uk', 'tr'];

describe('formatDecimal', () => {
  it.each(INTERFACE_LOCALE_CODES)('writes the decimal mark of %s, European digits and no grouping', (locale) => {
    setLocale(locale);
    const mark = COMMA.includes(locale) ? ',' : '.';
    expect([formatDecimal(1234.5, 2), formatDecimal(1.5, 2, 2), formatDecimal(1234567.891, 2), formatDecimal(25000, 2), formatDecimal(12, 0)])
      .toEqual([`1234${mark}5`, `1${mark}50`, `1234567${mark}89`, '25000', '12']);
  });

  it('keeps no more decimals than asked for and fills up to the least asked for', () => {
    expect([formatDecimal(0.12345, 4), formatDecimal(2, 3), formatDecimal(2, 3, 1), formatDecimal(2.25, 3, 1), formatDecimal(0.04, 2, 2)])
      .toEqual(['0.1235', '2', '2.0', '2.25', '0.04']);
  });

  it.each(['en', 'de', 'ar'])('writes no minus before a zero in %s', (locale) => {
    setLocale(locale);
    expect([formatDecimal(-0, 2), formatDecimal(-0.001, 2), formatDecimal(-0.4, 0)]).toEqual(['0', '0', '0']);
    expect(formatDecimal(-0.001, 2, 2)).toBe(locale === 'de' ? '0,00' : '0.00');
  });

  // The readings are `toFixed` texts today and English stays as it is; `toLocaleString` alone would turn 1.005 into 1.01.
  it('rounds in English as `toFixed` does', () => {
    expect(formatDecimal(1.005, 2, 2)).toBe('1.00');
    fc.assert(fc.property(fc.integer({ min: 0, max: 9_999_999 }), fc.integer({ min: 0, max: 3 }), (tenThousandths, digits) => {
      const value = tenThousandths / 10_000;
      expect(formatDecimal(value, digits, digits)).toBe(value.toFixed(digits));
      expect(formatDecimal(value, digits)).toBe(String(Number(value.toFixed(digits))));
    }));
  });
});

describe('formatPercent', () => {
  it.each([
    ['en', '50%'], ['zh-CN', '50%'], ['tr', '%50'], ['de', '50\u00a0%'], ['es', '50\u00a0%'], ['fr', '50\u00a0%'], ['ru', '50\u00a0%'],
  ])('writes the sign where %s has it', (locale, text) => {
    setLocale(locale);
    // Which no-break blank stands between them is up to the language data.
    expect(formatPercent(0.5).replace('\u202f', '\u00a0')).toBe(text);
  });

  it('writes whole percent', () => {
    expect([0, 0.004, 0.55, 0.756, 1, 3.98].map((ratio) => formatPercent(ratio))).toEqual(['0%', '0%', '55%', '76%', '100%', '398%']);
  });
});

// Arabic writes a mark that shows nothing before the minus, and a box holds the text as written.
describe('a written number read back', () => {
  it.each(INTERFACE_LOCALE_CODES)('is the same number in %s', (locale) => {
    setLocale(locale);
    expect(parseDecimal(formatDecimal(-1.25, 4), locale)).toBe(-1.25);
    fc.assert(fc.property(fc.integer({ min: -99_999_999, max: 99_999_999 }), (tenThousandths) => {
      const value = tenThousandths / 10_000;
      expect(parseDecimal(formatDecimal(value, 4), locale)).toBe(value);
    }));
  });

  it.each(INTERFACE_LOCALE_CODES)('is the same amount in %s', (locale) => {
    setLocale(locale);
    fc.assert(fc.property(fc.integer({ min: 0, max: 99_999_999 }), (cents) => {
      expect(parseAmount(formatDecimal(cents / 100, 2), locale)).toBe(cents / 100);
    }));
  });
});
