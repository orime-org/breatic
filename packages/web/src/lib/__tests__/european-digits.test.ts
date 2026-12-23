// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The digits an Arabic, a Persian and a Thai keyboard type, as the ones a number box reads (inner#2466). Each has one
 * meaning, and the text keeps its length, so the caret stays where it was.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { europeanDigits } from '@web/lib/european-digits';

describe('europeanDigits', () => {
  it.each([
    ['Arabic-Indic', '٠١٢٣٤٥٦٧٨٩'],
    ['Persian', '۰۱۲۳۴۵۶۷۸۹'],
    ['Thai', '๐๑๒๓๔๕๖๗๘๙'],
  ])('turns the ten %s digits into 0 to 9', (_script, digits) => {
    expect(europeanDigits(digits)).toBe('0123456789');
  });

  it('turns the Arabic decimal mark into a point', () => {
    expect(['١٢٫٥', '-۱٫۲۵', '12٫5'].map(europeanDigits)).toEqual(['12.5', '-1.25', '12.5']);
  });

  it('leaves everything else as it is', () => {
    for (const text of ['', '12.5', '-1,5', ' 007 ', '1٬234', 'مشروع', 'ราคา', '１２', '²', '150%', '\u200e-3']) {
      expect(europeanDigits(text), JSON.stringify(text)).toBe(text);
    }
    expect(europeanDigits('مشروع ٣ / v2')).toBe('مشروع 3 / v2');
  });

  it('keeps the length of every text', () => {
    fc.assert(fc.property(fc.string({ unit: fc.constantFrom(...'0۱٢๓٫٬.,- aع') }), (text) => {
      expect(europeanDigits(text)).toHaveLength(text.length);
    }));
  });
});
