// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it } from 'vitest';
import { changelogUrl, OFFICIAL_HOME_URL } from '@web/lib/official-home';

describe('official changelog destinations', () => {
  it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko'])('keeps the selected %s locale and stable release', locale => {
    const base = locale === 'en' ? '' : `${locale}/`;
    expect(changelogUrl(locale)).toBe(`${OFFICIAL_HOME_URL}${base}changelog/`);
    expect(changelogUrl(locale, '0.0.36')).toBe(`${OFFICIAL_HOME_URL}${base}changelog/v0.0.36/`);
  });
  it.each(['fr', '../private', 'https://evil.example', 'zh-cn', ''])('falls back to English for unsupported locale %j', locale => {
    expect(changelogUrl(locale, '0.0.36')).toBe(`${OFFICIAL_HOME_URL}changelog/v0.0.36/`);
  });
  it.each(['es', 'pt-BR', 'de', 'fr', 'ar', 'ru', 'uk', 'tr', 'th'])('links %s, which the website has no pages in, to the English changelog', locale => {
    expect(changelogUrl(locale)).toBe(`${OFFICIAL_HOME_URL}changelog/`);
    expect(changelogUrl(locale, '0.0.36')).toBe(`${OFFICIAL_HOME_URL}changelog/v0.0.36/`);
  });
  it.each([undefined, null, '', '01.0.0', 'v0.0.36', ' 0.0.36', '0.0.36\n', '0.0.37-rc.1', '0.0.37+build.1', 'dev', '../private', '0.0.36?x=1', '0.0.36#x', '0.0.36%2F..', 'https://evil.example'])('uses the index for unsupported release %j', version => {
    expect(changelogUrl('ja', version)).toBe(`${OFFICIAL_HOME_URL}ja/changelog/`);
  });
});
