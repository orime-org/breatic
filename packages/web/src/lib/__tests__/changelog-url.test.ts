// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it } from 'vitest';
import { changelogUrl, OFFICIAL_HOME_URL } from '@web/lib/official-home';

/** The website's page prefix for each of its 14 languages: English at the root, every other under /<code>/. */
const WEBSITE_PREFIX: Record<string, string> = {
  en: '', 'zh-CN': 'zh-CN/', 'zh-TW': 'zh-TW/', ja: 'ja/', ko: 'ko/', es: 'es/', 'pt-BR': 'pt-BR/',
  de: 'de/', fr: 'fr/', ar: 'ar/', ru: 'ru/', uk: 'uk/', tr: 'tr/', th: 'th/',
};

describe('official changelog destinations', () => {
  it.each(Object.entries(WEBSITE_PREFIX))('keeps the selected %s locale and stable release', (locale, prefix) => {
    expect(changelogUrl(locale)).toBe(`${OFFICIAL_HOME_URL}${prefix}changelog/`);
    expect(changelogUrl(locale, '0.0.36')).toBe(`${OFFICIAL_HOME_URL}${prefix}changelog/v0.0.36/`);
  });
  it.each(['xx', 'it', '../private', 'https://evil.example', 'zh-cn', 'pt-br', ''])('falls back to English for unsupported locale %j', locale => {
    expect(changelogUrl(locale)).toBe(`${OFFICIAL_HOME_URL}changelog/`);
    expect(changelogUrl(locale, '0.0.36')).toBe(`${OFFICIAL_HOME_URL}changelog/v0.0.36/`);
  });
  it.each([undefined, null, '', '01.0.0', 'v0.0.36', ' 0.0.36', '0.0.36\n', '0.0.37-rc.1', '0.0.37+build.1', 'dev', '../private', '0.0.36?x=1', '0.0.36#x', '0.0.36%2F..', 'https://evil.example'])('uses the index for unsupported release %j', version => {
    expect(changelogUrl('ja', version)).toBe(`${OFFICIAL_HOME_URL}ja/changelog/`);
  });
});
