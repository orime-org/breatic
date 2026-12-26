// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { getAvailableLocales, INTERFACE_LOCALE_CODES } from '@breatic/shared';

import { glossaryNoun, LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

describe('the list of catalogs', () => {
  // Every test that walks LOCALE_CATALOGS skips a language left out of it.
  it('holds every interface language, in their order', () => {
    expect(LOCALE_CATALOGS.map(([tag]) => tag)).toEqual(INTERFACE_LOCALE_CODES);
  });
});

describe('glossaryNoun', () => {
  it.each(LOCALE_CATALOGS)('finds the glossary word itself in %s', (tag, catalog) => {
    for (const noun of ['studio', 'space'] as const) expect(readPath(catalog, `glossary.${noun}`)).toMatch(glossaryNoun(tag, noun));
  });
});

describe('the test environment registers the whole list', () => {
  // `vitest.setup.ts` loops LOCALE_CATALOGS, so this is the assertion that
  // notices the loop being narrowed again. It was a hand-written list of four
  // that silently dropped `ko`, and nothing in 3102 tests went red for it:
  // an unregistered locale falls back to English, which reads like a pass.
  it('every catalog in the list is registered with the i18n engine', () => {
    const listed = LOCALE_CATALOGS.map(([tag]) => tag).slice().sort();
    const registered = getAvailableLocales().slice().sort();
    expect(registered).toEqual(listed);
  });
});
