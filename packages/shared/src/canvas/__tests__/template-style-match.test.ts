// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The style a paragraph of plain words was written from (inner#2196 design
 * 4.3 and 4.4): one function, shared by domain's proposal fix-up and collab's
 * load-time upgrade, that tells which template, set, style and part a
 * paragraph is, word for word, in any loaded locale, or that it is none.
 *
 * Every locale's real template style words are loaded as full catalogs, the
 * way `loadLocales()` merges them on a node service, and English stays the
 * active language throughout: the words may have been written before the
 * user switched language, or by a collaborator in another one.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import * as shared from '@shared/index.js';
import { expandTemplate } from '@shared/canvas/template-expansion.js';
import { GENERATION_TEMPLATES } from '@shared/canvas/generation-templates.js';
import { templateStyleKey } from '@shared/canvas/template-styles.js';
import { EVERY_LOCALE_KEYS, getLocale, mergeLocaleMessages, resetLocales, setLocale, setLocaleMessages, t } from '@shared/i18n/index.js';
import { INTERFACE_LOCALE_CODES } from '@shared/i18n/interface-locales.js';

/** A style identity, as the matcher returns it. */
interface StyleIdentity {
  template: string;
  set: string;
  style: string;
  part: string;
}

/** Where a node stands in its template, as its `templateNode` mark or the agent's tag names it. */
interface Placed {
  template: string;
  key: string;
}

/** The matcher under test, read off the shared entry so a missing export fails as "not a function". */
const matchTemplateStyle = (shared as unknown as { matchTemplateStyle: (text: string, placed?: Placed) => StyleIdentity | null }).matchTemplateStyle;

const LOCALES = INTERFACE_LOCALE_CODES;
const LOCALES_DIR = resolve(import.meta.dirname, '../../../../../locales');

/**
 * One locale's template style catalog, as the node loader merges it.
 * @param locale - The locale.
 * @returns The catalog.
 */
function styleCatalog(locale: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(LOCALES_DIR, 'template-styles', `${locale}.json`), 'utf-8')) as Record<string, unknown>;
}

/**
 * The words of one part of one style in one locale, read straight from its file.
 * @param locale - The locale.
 * @param set - The set.
 * @param style - The style.
 * @param part - The part.
 * @returns The words.
 */
function wordsIn(locale: string, set: string, style: string, part: string): string {
  const catalog = styleCatalog(locale) as { canvas: { template: { styleSet: Record<string, { style: Record<string, Record<string, string>> }> } } };
  const words = catalog.canvas.template.styleSet[set]?.style[style]?.[part];
  if (words === undefined) throw new Error(`no ${part} words for ${set}.${style} in ${locale}`);
  return words;
}

beforeAll(() => {
  for (const locale of LOCALES) setLocaleMessages(locale, styleCatalog(locale));
  setLocale('en');
});

afterAll(() => {
  resetLocales();
});

describe('matchTemplateStyle: a match in each loaded locale', () => {
  const cases: Array<{ locale: (typeof LOCALES)[number]; set: string; style: string; part: string; template: string }> = [
    { locale: 'en', set: 'film-styles', style: 'impasto-oil', part: 'still', template: 'film-style-still' },
    { locale: 'ja', set: 'film-styles', style: 'gothic-charcoal', part: 'still', template: 'film-style-still' },
    { locale: 'ko', set: 'impact-accents', style: 'white-flash', part: 'accent', template: 'impact-frame-hit' },
    { locale: 'zh-CN', set: 'film-styles', style: 'art-deco-poster', part: 'still', template: 'film-style-still' },
    { locale: 'zh-TW', set: 'film-styles', style: 'rubber-hose', part: 'still', template: 'film-style-still' },
  ];
  for (const one of cases) {
    it(`reads ${one.locale} ${one.set}.${one.style}.${one.part} back as ${one.template}, with English active`, () => {
      expect(matchTemplateStyle(wordsIn(one.locale, one.set, one.style, one.part))).toEqual({
        template: one.template,
        set: one.set,
        style: one.style,
        part: one.part,
      });
      expect(getLocale()).toBe('en');
    });
  }
});

describe('matchTemplateStyle: which template a part belongs to', () => {
  const still = (): string => wordsIn('en', 'film-styles', 'impasto-oil', 'still');

  it("reads a still part on a node with no template mark as film-style-still's anchor", () => {
    expect(matchTemplateStyle(still())).toEqual({ template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' });
  });

  it('reads no style on a node of a template that was taken out, so its paragraph stays plain text (inner#2274)', () => {
    expect(matchTemplateStyle(still(), { template: 'film-style-shot', key: 'still' })).toBeNull();
    expect(matchTemplateStyle(still(), { template: 'film-style-shot', key: 'result' })).toBeNull();
  });

  it("reads them on film-style-still's own anchor, named by its key, as film-style-still", () => {
    expect(matchTemplateStyle(still(), { template: 'film-style-still', key: 'result' })).toEqual({
      template: 'film-style-still',
      set: 'film-styles',
      style: 'impasto-oil',
      part: 'still',
    });
  });

});

describe('matchTemplateStyle: no match', () => {
  it('gives null for words a user edited', () => {
    const edited = `${wordsIn('en', 'film-styles', 'impasto-oil', 'still')} Make it brighter.`;
    expect(matchTemplateStyle(edited)).toBeNull();
    expect(matchTemplateStyle(wordsIn('en', 'film-styles', 'impasto-oil', 'still').replace('palette knife', 'brush'))).toBeNull();
  });

  it('gives null for a single sentence of a style', () => {
    const first = wordsIn('en', 'film-styles', 'impasto-oil', 'still').split('. ')[0] ?? '';
    expect(first.length).toBeGreaterThan(10);
    expect(matchTemplateStyle(`${first}.`)).toBeNull();
  });

  it("gives null for one set's words on a node whose template picks from another set", () => {
    const accent = wordsIn('en', 'impact-accents', 'white-flash', 'accent');
    expect(matchTemplateStyle(accent, { template: 'film-style-still', key: 'result' })).toBeNull();
    expect(matchTemplateStyle(wordsIn('en', 'film-styles', 'impasto-oil', 'still'), { template: 'impact-frame-hit', key: 'result' })).toBeNull();
  });

  it("gives null for a style's name, which is not a paragraph it writes", () => {
    expect(matchTemplateStyle(wordsIn('en', 'film-styles', 'impasto-oil', 'name'))).toBeNull();
  });

  it('gives null for empty words and for words of no style at all', () => {
    expect(matchTemplateStyle('')).toBeNull();
    expect(matchTemplateStyle('A lighthouse at dawn.')).toBeNull();
  });
});

describe('matchTemplateStyle after the catalogs change', () => {
  it('reads words a catalog brought in after an earlier read', () => {
    expect(matchTemplateStyle('A lighthouse at dawn, scored for strings.')).toBeNull();
    mergeLocaleMessages('en', { canvas: { template: { styleSet: { 'film-styles': { style: { 'impasto-oil': { still: 'A lighthouse at dawn, scored for strings.' } } } } } } });
    try {
      expect(matchTemplateStyle('A lighthouse at dawn, scored for strings.')).toEqual({ template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' });
    } finally {
      setLocaleMessages('en', styleCatalog('en'));
    }
    expect(matchTemplateStyle('A lighthouse at dawn, scored for strings.')).toBeNull();
  });
});

describe('the every-locale keys the web build bundles', () => {
  // Unchanged behaviour that must stay: the matcher reads the full catalogs
  // already loaded, so the web build does not bundle every locale's style words.
  it('still lists only the reference mark wording', () => {
    expect([...EVERY_LOCALE_KEYS]).toEqual(['canvas.promptMark.reference']);
  });
});

describe('expandTemplate gives the style paragraph its identity (design 4.3, template menu row)', () => {
  const input = { anchorAt: 0, base: 1, inputs: new Map(), wired: [], reuse: new Map(), guide: false };
  const STILL = GENERATION_TEMPLATES.find((one) => one.id === 'film-style-still');

  it("closes film-style-still's prompt with the still words of the picked style", () => {
    if (STILL === undefined) throw new Error('film-style-still is not registered');
    const result = expandTemplate(STILL, { ...input, style: 'impasto-oil' });
    expect(result.rewritten.get(0)?.prompt?.at(-1)).toEqual({
      style: { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' },
      text: `\n${t(templateStyleKey('film-styles', 'impasto-oil', 'still'))}`,
    });
    expect(result.appended).toEqual([]);
  });
});
