// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Web i18n bootstrap — runs once at app startup, before React renders.
 *
 * Resolution chain (per the i18n-migration DD, rev 3):
 *
 *   1. `localStorage["breatic.locale"]` — explicit user choice persists
 *      across machines + reloads
 *   2. `navigator.languages` / `navigator.language` — browser preference,
 *      first match against supported locales wins
 *   3. Hardcoded fallback `"en"` (English is the OSS default per maintainer
 *      decision 2026-05-22)
 *
 * No URL `?lang=` override — explicitly retired per the same decision
 * to keep the resolution chain simple and avoid bookmark-locale drift.
 *
 * English ships in the entry: `t()` falls back to it for any key the active
 * catalog lacks. Every other catalog is its own `import()` chunk, downloaded
 * at startup when it is the initial locale and otherwise on the first switch
 * to it (#1374). The few keys `tInEveryLocale` reads back in every language
 * travel separately, as the `__EVERY_LOCALE_MESSAGES__` define.
 */

import { captureException } from '@sentry/react';
import {
  directionOf,
  getAvailableLocales,
  INTERFACE_LOCALE_CODES,
  matchInterfaceLocale,
  setEveryLocaleMessages,
  setLocale,
  setLocaleMessages,
  setModelWords,
  type InterfaceLocale,
  type Locale,
  type ModelWords,
} from '@breatic/shared';

// Vite resolves this via the `@locales` alias to repo-root locales/en.json.
import en from '@locales/en.json';

import { STORAGE_KEYS } from '@web/lib/storage-keys';

/** Every locale's wording of `EVERY_LOCALE_KEYS`, set by the Vite and vitest configs. */
declare const __EVERY_LOCALE_MESSAGES__: Record<string, Record<string, string>>;

const SUPPORTED_LOCALES: readonly Locale[] = INTERFACE_LOCALE_CODES;
const FALLBACK_LOCALE: Locale = 'en';
const STORAGE_KEY = STORAGE_KEYS.locale;

/** Downloads one catalog. */
type CatalogLoader = () => Promise<{ default: unknown }>;

/** A loader for every language but English, whose catalog ships in the entry. */
type DownloadedCatalogs = Record<Exclude<InterfaceLocale, 'en'>, CatalogLoader>;

/** The catalogs downloaded on demand, one chunk each. */
const CATALOG_LOADERS: Record<string, CatalogLoader> = {
  'zh-CN': () => import('@locales/zh-CN.json'),
  'zh-TW': () => import('@locales/zh-TW.json'),
  ja: () => import('@locales/ja.json'),
  ko: () => import('@locales/ko.json'),
  es: () => import('@locales/es.json'),
  'pt-BR': () => import('@locales/pt-BR.json'),
  de: () => import('@locales/de.json'),
  fr: () => import('@locales/fr.json'),
  ar: () => import('@locales/ar.json'),
  ru: () => import('@locales/ru.json'),
  uk: () => import('@locales/uk.json'),
  tr: () => import('@locales/tr.json'),
  th: () => import('@locales/th.json'),
} satisfies DownloadedCatalogs;

/**
 * The model catalog's words per non-English locale (inner#2384): value names,
 * model and voice descriptions and switch hints, loaded with the locale's
 * catalog. English needs none: the catalog's own words are English.
 */
const MODEL_WORDS_LOADERS: Record<string, CatalogLoader> = {
  'zh-CN': () => import('@locales/model-catalog/zh-CN.json'),
  'zh-TW': () => import('@locales/model-catalog/zh-TW.json'),
  ja: () => import('@locales/model-catalog/ja.json'),
  ko: () => import('@locales/model-catalog/ko.json'),
  es: () => import('@locales/model-catalog/es.json'),
  'pt-BR': () => import('@locales/model-catalog/pt-BR.json'),
  de: () => import('@locales/model-catalog/de.json'),
  fr: () => import('@locales/model-catalog/fr.json'),
  ar: () => import('@locales/model-catalog/ar.json'),
  ru: () => import('@locales/model-catalog/ru.json'),
  uk: () => import('@locales/model-catalog/uk.json'),
  tr: () => import('@locales/model-catalog/tr.json'),
  th: () => import('@locales/model-catalog/th.json'),
} satisfies DownloadedCatalogs;

/** How a {@link changeLocale} call ended. */
export type LocaleSwitch = 'switched' | 'superseded' | 'failed';

/** The locale the most recent {@link changeLocale} call asked for. */
let latestRequest: Locale | undefined;

/**
 * Initialize the i18n runtime. Must be awaited once at app startup, before
 * any component renders `useTranslation()`; it settles in English when the
 * initial locale's catalog cannot be downloaded.
 * @returns Resolves once the initial locale is active.
 */
export async function bootstrapLocale(): Promise<void> {
  setLocaleMessages('en', en as Record<string, unknown>);
  for (const [locale, messages] of Object.entries(__EVERY_LOCALE_MESSAGES__)) {
    setEveryLocaleMessages(locale, messages);
  }
  const initial = resolveInitialLocale();
  if (await ensureCatalog(initial)) {
    activate(initial);
  } else {
    // The stored choice stays, so the next page load tries again.
    activate(FALLBACK_LOCALE);
  }
}

/**
 * Make a locale the active one and declare it on the page. index.html says
 * `en`; the browser breaks lines, falls back to fonts and offers translation
 * by the page's language, so it follows the interface (inner#960), and lays
 * the page out in the language's direction (inner#2466).
 * @param locale - The locale to activate.
 */
function activate(locale: Locale): void {
  setLocale(locale);
  document.documentElement.lang = locale;
  document.documentElement.dir = directionOf(locale);
}

/**
 * Change the active locale + persist the choice, downloading its catalog
 * first when it has none yet. Exposed for the `<LangSwitcher>` component.
 *
 * The latest call wins: a download that lands after a later call asked for
 * another locale switches nothing and reports `'superseded'`.
 * @param locale - The locale to activate; ignored if not in `SUPPORTED_LOCALES`.
 * @returns `'switched'` once it is active, `'superseded'` when a later call
 * took over, `'failed'` when it is unsupported or its catalog did not download.
 */
export async function changeLocale(locale: Locale): Promise<LocaleSwitch> {
  if (!SUPPORTED_LOCALES.includes(locale)) return 'failed';
  latestRequest = locale;
  if (!getAvailableLocales().includes(locale)) {
    const loaded = await ensureCatalog(locale);
    if (latestRequest !== locale) return 'superseded';
    if (!loaded) return 'failed';
  }
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // localStorage may be unavailable (private mode, quota); fall through.
  }
  activate(locale);
  return 'switched';
}

/**
 * A key's message in English, whatever the active locale. English ships in
 * the entry, so this reads the catalog already on the page; it is for text
 * matched against what the user types in either language (the document
 * body's slash menu).
 * @param key - Dot-notation translation key.
 * @returns The raw English message, or undefined when English has no string there.
 */
export function englishMessage(key: string): string | undefined {
  const message: unknown = key
    .split('.')
    .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], en);
  return typeof message === 'string' ? message : undefined;
}

/**
 * Get the list of locales the app supports.
 * @returns The supported locales in priority order.
 */
export function getSupportedLocales(): ReadonlyArray<Locale> {
  return SUPPORTED_LOCALES;
}

/**
 * Make sure a locale's catalog is registered, downloading it when needed.
 *
 * A failed download stays failed for the life of the page (the browser keeps
 * it in its module map), which is why the language menu tells the user to
 * refresh.
 * @param locale - A supported locale.
 * @returns Whether its catalog is registered now.
 */
async function ensureCatalog(locale: Locale): Promise<boolean> {
  const load = CATALOG_LOADERS[locale];
  if (load === undefined || getAvailableLocales().includes(locale)) return true;
  try {
    const [catalog, words] = await Promise.all([load(), MODEL_WORDS_LOADERS[locale]?.()]);
    setLocaleMessages(locale, catalog.default as Record<string, unknown>);
    if (words !== undefined) setModelWords(locale, words.default as ModelWords);
    return true;
  } catch (error) {
    captureException(error, { tags: { error_boundary: 'locale-chunk', locale } });
    return false;
  }
}

/**
 * Resolve the initial active locale from persisted choice, then browser
 * preferences, then the hardcoded fallback.
 * @returns The first supported locale matched by the resolution chain.
 */
function resolveInitialLocale(): Locale {
  // 1. Persisted choice wins.
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && SUPPORTED_LOCALES.includes(stored)) {
      return stored as Locale;
    }
  } catch {
    // localStorage may be unavailable; fall through to browser pref.
  }

  // 2. Browser preferences — first supported match wins.
  const prefs = navigator.languages ?? [navigator.language];
  for (const pref of prefs) {
    const matched = matchInterfaceLocale(pref);
    if (matched !== null) return matched;
  }

  // 3. Hardcoded fallback.
  return FALLBACK_LOCALE;
}
