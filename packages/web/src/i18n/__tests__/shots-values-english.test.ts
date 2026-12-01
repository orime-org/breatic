// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video panel's Shots choices are value names (what was picked), which stay
 * English in every locale (packages/web/AGENTS.md#product-terms-are-never-translated); the
 * hint under Multi-shot says what it does and is translated. The row's own name
 * is a control name, translated, and names shots in general: it heads both
 * Single shot and Multi-shot.
 */

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

const VALUES = [
  ['canvas.generatePanel.storyboard.single', 'Single shot'],
  ['canvas.generatePanel.storyboard.multi', 'Multi-shot'],
] as const;

describe('the Shots values', () => {
  for (const [tag, catalog] of LOCALE_CATALOGS) {
    it(`read in English in ${tag}`, () => {
      for (const [key, english] of VALUES) expect(readPath(catalog, key)).toBe(english);
    });
  }
});

const ROW_NAME = {
  en: 'Shots',
  'zh-CN': '镜头',
  'zh-TW': '鏡頭',
  ja: 'ショット',
  ko: '샷',
} as const;

describe('the Shots row name', () => {
  for (const [tag, catalog] of LOCALE_CATALOGS) {
    it(`names shots in general in ${tag}`, () => {
      expect(readPath(catalog, 'canvas.generatePanel.storyboard.shots')).toBe(ROW_NAME[tag]);
    });
  }
});
