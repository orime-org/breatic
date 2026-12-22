// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The BYOK settings copy (inner#1953): every sentence the dialog and the generation panel show, in every locale.
 *
 * `i18n-no-missing-keys` reads only the English catalog, so a key missing from another locale shows its user a bare
 * key; this pins them all. Each language names BYOK and the product noun "Studio" in its own words (the glossary in
 * inner#2384), and each `{upstream}` placeholder survives translation.
 */

import { describe, expect, it } from 'vitest';

import { glossaryNoun, LOCALE_CATALOGS, readPath, type LocaleTag } from '@web/test-utils/locale-catalogs';

/** Every BYOK key, with its English sentence; the component tests find elements by these. */
const ENGLISH: Record<string, string> = {
  'byok.heading': 'BYOK settings',
  'byok.tabKeys': 'Upstream keys',
  'byok.tabModels': 'Models',
  'byok.languageModel': 'Language model',
  'byok.keyUsage': 'Used on this key: {total}, {month} this month',
  'byok.runsSummary': '{count, plural, one {# media model} other {# media models}}',
  'byok.runsSummaryOpenRouter': 'Language models and {count, plural, one {# media model} other {# media models}}',
  'byok.connected': 'Connected',
  'byok.notConnected': 'Not connected',
  'byok.refresh': 'Refresh',
  'byok.replace': 'Replace',
  'byok.delete': 'Delete',
  'byok.save': 'Save',
  'byok.keyLabel': 'API key',
  'byok.getKey': 'Get a key from {upstream}',
  'byok.replaceTitle': 'Replace the {upstream} key',
  'byok.platformKey': 'Platform key (uses credits)',
  'byok.searchModels': 'Search models',
  'byok.goAddKey': 'Add a key',
  'byok.failure.invalid': 'The key is invalid or has been revoked.',
  'byok.disabled': 'Bring your own key is not turned on for this deployment.',
  'canvas.generatePanel.usesOwnKey': 'Uses your key, no credits',
  'canvas.generatePanel.usesStudioKey': 'Uses the Studio\'s key, no credits',
};

/** Sentences whose English wording only needs to carry the point the tests look for. */
const ENGLISH_CARRIES: Record<string, RegExp> = {
  'byok.replaceBody': /tasks using the old key may be interrupted or fail/i,
  'byok.deleteTitle': /\{upstream\}/,
  'byok.deleteBody': /tasks using this key may be interrupted or fail/i,
  'byok.deleteBodyOpenRouter': /language model calls and models set to it go back to the platform key/i,
  'byok.modelsIntro': /platform key/i,
  'byok.modelsEmpty': /^Add an upstream key, then choose here/,
};

const KEYS = [...Object.keys(ENGLISH), ...Object.keys(ENGLISH_CARRIES)];

/** How each language names BYOK, as every BYOK sentence of that catalog does. */
const BYOK_NAME: Record<LocaleTag, string> = {
  en: 'BYOK', 'zh-CN': '自带密钥', 'zh-TW': '自帶金鑰', ja: 'API キー', ko: '자체 키',
  ru: 'собственных ключей', uk: 'власних ключів', th: 'คีย์ของคุณ',
  es: 'BYOK', 'pt-BR': 'BYOK', de: 'BYOK', fr: 'BYOK', ar: 'مفاتيحك الخاصة', tr: 'API anahtarı',
};

describe.each(LOCALE_CATALOGS)('%s', (tag, catalog) => {
  it.each(KEYS)('has %s, not empty', (key) => {
    const message = readPath(catalog, key);
    expect(typeof message).toBe('string');
    expect((message as string).trim()).not.toBe('');
  });

  it.each(KEYS.filter((key) => (ENGLISH[key] ?? '').includes('{upstream}') || key === 'byok.deleteTitle' || key === 'byok.deleteBodyOpenRouter'))(
    'keeps the {upstream} placeholder in %s',
    (key) => {
      expect(readPath(catalog, key) as string).toContain('{upstream}');
    },
  );

  it.each([['byok.keyUsage', ['{total}', '{month}']], ['byok.runsSummary', ['{count']], ['byok.runsSummaryOpenRouter', ['{count']]] as const)(
    'keeps the placeholders of %s',
    (key, placeholders) => {
      for (const placeholder of placeholders) expect(readPath(catalog, key) as string).toContain(placeholder);
    },
  );

  it.each(['byok.searchUpstreams', 'byok.noUpstreamMatch', 'byok.added', 'byok.noneAdded', 'byok.notAddedGroup', 'byok.groupLanguageModel', 'byok.groupOfficial', 'byok.groupReseller', 'byok.deleteBodyLanguage'])(
    'no longer has %s, which only the grouped list read (inner#2160)',
    (key) => {
      expect(readPath(catalog, key)).toBeUndefined();
    },
  );

  it('names BYOK in the heading and Studio by the language\'s own words', () => {
    expect(readPath(catalog, 'byok.heading') as string).toContain(BYOK_NAME[tag]);
    expect(readPath(catalog, 'canvas.generatePanel.usesStudioKey') as string).toMatch(glossaryNoun(tag, 'studio'));
  });
});

describe('the English sentences', () => {
  const [, en] = LOCALE_CATALOGS[0];

  it.each(Object.entries(ENGLISH))('%s reads "%s"', (key, sentence) => {
    expect(readPath(en, key)).toBe(sentence);
  });

  it.each(Object.entries(ENGLISH_CARRIES))('%s says what it must', (key, pattern) => {
    expect(readPath(en, key) as string).toMatch(pattern);
  });
});
