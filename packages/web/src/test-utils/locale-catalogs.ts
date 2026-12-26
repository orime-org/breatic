// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every shipped locale catalog, plus the one way to read a key out of
 * them.
 *
 * Four suites had each imported the JSON by hand-counted relative path; two of
 * them carried byte-identical `readPath` helpers and a third inlined the same
 * walk into a loop. `vitest.setup.ts` wrote its own list too, named four of the
 * five, and never registered `ko` — anything rendered under `setLocale('ko')`
 * fell back to English and passed for the wrong reason, with nothing going red.
 * A hand-written list is a list that gets missed, and the miss is silent.
 *
 * This is the list for tests: `INTERFACE_LOCALES` in `@breatic/shared` with
 * each language's catalog imported beside it.
 */

import type { Locale } from '@breatic/shared';

import en from '@locales/en.json';
import zhCN from '@locales/zh-CN.json';
import zhTW from '@locales/zh-TW.json';
import ja from '@locales/ja.json';
import ko from '@locales/ko.json';
import es from '@locales/es.json';
import ptBR from '@locales/pt-BR.json';
import de from '@locales/de.json';
import fr from '@locales/fr.json';
import ar from '@locales/ar.json';
import ru from '@locales/ru.json';
import uk from '@locales/uk.json';
import tr from '@locales/tr.json';
import th from '@locales/th.json';

/**
 * Every locale we ship, paired with its parsed catalog.
 *
 * Ordered with `en` first because it is the source language: a diff against
 * English is the usual reason to walk this list.
 *
 * `satisfies` rather than a type annotation, because `Locale` is declared as
 * plain `string`: annotating the constant would widen each tag back to
 * `string` and make the `as const` inert, which costs real checks — a
 * `filter(([tag]) => tag !== 'em')` typo would then compile clean instead of
 * failing with TS2367.
 */
export const LOCALE_CATALOGS = [
  ['en', en],
  ['zh-CN', zhCN],
  ['zh-TW', zhTW],
  ['ja', ja],
  ['ko', ko],
  ['es', es],
  ['pt-BR', ptBR],
  ['de', de],
  ['fr', fr],
  ['ar', ar],
  ['ru', ru],
  ['uk', uk],
  ['tr', tr],
  ['th', th],
] as const satisfies ReadonlyArray<readonly [Locale, unknown]>;

/** The tags above, as a union — a mistyped locale is a compile error. */
export type LocaleTag = (typeof LOCALE_CATALOGS)[number][0];

/**
 * The part of each glossary noun that stays the same in every form a sentence puts it in, for the languages that
 * decline nouns by changing their end or a vowel inside. In every other language the noun stands as the glossary
 * writes it, whatever its case.
 */
const DECLINED_NOUNS: Partial<Record<LocaleTag, Record<'studio' | 'space', string>>> = {
  ru: { studio: 'студи', space: 'пространств' },
  uk: { studio: 'студі', space: 'прост[іо]р' },
  ar: { studio: 'استوديو', space: 'مساح' },
};

/**
 * What a sentence of one language holds when it names a product noun by the glossary's word for it.
 * @param tag - The language.
 * @param noun - The noun, by its key under `glossary`.
 * @returns A pattern for the noun in any form.
 */
export function glossaryNoun(tag: LocaleTag, noun: 'studio' | 'space'): RegExp {
  const catalog = LOCALE_CATALOGS.find(([code]) => code === tag)?.[1];
  return new RegExp(DECLINED_NOUNS[tag]?.[noun] ?? String(readPath(catalog, `glossary.${noun}`)), 'iu');
}

/**
 * Resolve a dotted key path against a parsed locale catalog.
 * @param catalog - Parsed locale JSON.
 * @param path - Dotted key path (e.g. `studio.container.badge.roleOwner`).
 * @returns The value at the path, or undefined if any segment is missing.
 */
export function readPath(catalog: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, seg) =>
        node && typeof node === 'object'
          ? (node as Record<string, unknown>)[seg]
          : undefined,
      catalog,
    );
}
