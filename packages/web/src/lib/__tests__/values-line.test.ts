// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Values on one line (inner#2466): one right-to-left name among them would pull a number beside it to its other side, in
 * a left-to-right language as in Arabic, so each value of such a line is set apart.
 */

import { describe, expect, it } from 'vitest';
import { setLocale } from '@breatic/shared';

import { valuesLine } from '@web/lib/values-line';

describe('valuesLine', () => {
  it.each(['en', 'de', 'zh-CN'])('sets every value apart in %s when one is right-to-left, and none when none is', (locale) => {
    setLocale(locale);
    expect.soft(valuesLine(['محمد', '3 replies', 'Pinned'])).toBe('\u2068محمد\u2069 · \u20683 replies\u2069 · \u2068Pinned\u2069');
    expect.soft(valuesLine(['3 replies', 'محمد'])).toBe('\u20683 replies\u2069 · \u2068محمد\u2069');
    expect.soft(valuesLine(['Anna', '3 replies'])).toBe('Anna · 3 replies');
  });

  it('always sets them apart in Arabic', () => {
    setLocale('ar');
    expect(valuesLine(['Anna', '3 replies'])).toBe('\u2068Anna\u2069 · \u20683 replies\u2069');
  });

  it('leaves out a value that is missing or empty', () => {
    expect(valuesLine([null, 'Anna', undefined, '', '3 replies'])).toBe('Anna · 3 replies');
    expect(valuesLine([null, ''])).toBe('');
  });
});
