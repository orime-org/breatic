// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A number typed into a box, in the interface language (inner#2466): a German types 1,5 for one and a half. No grouping:
 * these boxes hold positions, scales, seconds and lens lengths.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LOCALE_CODES } from '@breatic/shared';

import { parseDecimal } from '@web/lib/parse-decimal';

const COMMA = ['de', 'fr', 'es', 'pt-BR', 'ru', 'uk', 'tr'] as const;
const POINT = INTERFACE_LOCALE_CODES.filter((code) => !(COMMA as readonly string[]).includes(code));

describe('parseDecimal', () => {
  it.each(INTERFACE_LOCALE_CODES)('reads digits with a point in %s', (locale) => {
    const read = ['0', '12', '007', '1.5', '-1.5', '-0.25', '.5', '-.5', '5.', '1.234', '  1.5 ', '\t2\n', '20000'].map((text) => parseDecimal(text, locale));
    expect(read).toEqual([0, 12, 7, 1.5, -1.5, -0.25, 0.5, -0.5, 5, 1.234, 1.5, 2, 20000]);
  });

  it.each(COMMA)('reads a decimal comma in %s', (locale) => {
    expect(['1,5', '-1,5', ',5', '5,', ' 33,3 ', '1,234'].map((text) => parseDecimal(text, locale))).toEqual([1.5, -1.5, 0.5, 5, 33.3, 1.234]);
  });

  it.each(POINT)('takes no comma in %s, where it groups', (locale) => {
    for (const text of ['1,5', '1,234', ',5', '5,']) expect(parseDecimal(text, locale), text).toBeNull();
  });

  it.each(['en', 'de', 'fr', 'ar'])('takes nothing else in %s', (locale) => {
    for (const text of [
      '', ' ', '-', '.', ',', '-.', '-,', 'abc', '1a', 'a1', '1px', '1e3', '1E3', '0x10', '0b1', 'Infinity', '-Infinity', 'NaN',
      '1.234,5', '1,234.5', '1.2.3', '1,2,3', '1 234', '1\u00a0234', '1\u202f234', '--1', '+-1', '1-', '- 1', '1/2', '1_000',
    ]) expect(parseDecimal(text, locale), JSON.stringify(text)).toBeNull();
  });

  it('reads back every number as JavaScript and as the language writes it', () => {
    fc.assert(fc.property(fc.constantFrom(...INTERFACE_LOCALE_CODES), fc.integer({ min: -99_999_999, max: 99_999_999 }), (locale, thousandths) => {
      const value = thousandths / 1000;
      expect(parseDecimal(String(value), locale)).toBe(value);
      expect(parseDecimal(new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 3 }).format(value).replace(/\u200e/g, ''), locale)).toBe(value);
    }));
  });
});
