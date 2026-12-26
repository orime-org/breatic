// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video panel's Shots choices are value names (what was picked), which read in
 * each interface language like every other value name (inner#2384); the hint under
 * Multi-shot says what it does and is translated. The row's own name is a control
 * name, translated, and names shots in general: it heads both Single shot and
 * Multi-shot.
 */

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath, type LocaleTag } from '@web/test-utils/locale-catalogs';

/** Each Shots value in each language: Single shot, then Multi-shot. */
const VALUES: Record<LocaleTag, readonly [string, string]> = {
  en: ['Single shot', 'Multi-shot'],
  'zh-CN': ['单镜头', '多镜头'],
  'zh-TW': ['單鏡頭', '多鏡頭'],
  ja: ['シングルショット', 'マルチショット'],
  ko: ['단일 샷', '멀티 샷'],
  ru: ['Один план', 'Несколько планов'],
  uk: ['Один план', 'Кілька планів'],
  th: ['ช็อตเดียว', 'หลายช็อต'],
  es: ['Un solo plano', 'Varios planos'],
  'pt-BR': ['Tomada única', 'Várias tomadas'],
  de: ['Einzelner Shot', 'Multishot'],
  fr: ['Plan unique', 'Plusieurs plans'],
  ar: ['لقطة واحدة', 'لقطات متعددة'],
  tr: ['Tek çekim', 'Çoklu çekim'],
};

describe('the Shots values', () => {
  for (const [tag, catalog] of LOCALE_CATALOGS) {
    it(`read in the interface language in ${tag}`, () => {
      const [single, multi] = VALUES[tag];
      expect(readPath(catalog, 'canvas.generatePanel.storyboard.single')).toBe(single);
      expect(readPath(catalog, 'canvas.generatePanel.storyboard.multi')).toBe(multi);
    });
  }
});

const ROW_NAME: Record<LocaleTag, string> = {
  en: 'Shots',
  'zh-CN': '镜头',
  'zh-TW': '鏡頭',
  ja: 'ショット',
  ko: '샷',
  ru: 'Планы',
  uk: 'Плани',
  th: 'ช็อต',
  es: 'Planos',
  'pt-BR': 'Tomadas',
  de: 'Shots',
  fr: 'Plans',
  ar: 'اللقطات',
  tr: 'Çekimler',
};

describe('the Shots row name', () => {
  for (const [tag, catalog] of LOCALE_CATALOGS) {
    it(`names shots in general in ${tag}`, () => {
      expect(readPath(catalog, 'canvas.generatePanel.storyboard.shots')).toBe(ROW_NAME[tag]);
    });
  }
});
