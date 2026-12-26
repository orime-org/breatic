// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * i18n — front-end & back-end shared internationalization (browser-safe).
 *
 * Engine: `intl-messageformat` (industry-standard ICU MessageFormat).
 * Supports plural / select / selectordinal / number / date / nested /
 * rich-text — all on day one (per inner DD rev 3
 * `2026-05-22-breatic-i18n-migration-rev-3-no-phasing.md`).
 *
 * **Loading messages**:
 *   - Web: `import { setLocaleMessages } from "@breatic/shared"`
 *     then call `setLocaleMessages("en", enJson)` for each bundled locale
 *     (typically via the web bootstrap entry).
 *   - Node services: `import { loadLocales } from "@breatic/core"` and
 *     call `loadLocales()` once at boot. The node-only loader lives in
 *     `@breatic/core` (the node-side shared lib, which the web bundle
 *     never imports) so this module stays free of `node:fs` imports
 *     and never drags Node builtins into the web bundle
 *     (see packages/shared/AGENTS.md#browser-safe-dependencies-only).
 *
 * **External API stays compatible** with the previous helper:
 *   - `t(key, params)` accepts the same call shape, so existing
 *     callers (e.g. server middleware/role.ts `t("server.error.forbidden")`)
 *     keep working unchanged.
 *   - Plural / select syntax in locale values is the only new capability
 *     for callers, e.g. `"items": "{count, plural, one {1 item} other {# items}}"`.
 */

import { IntlMessageFormat } from "intl-messageformat";

/** Supported locale codes. */
export type Locale = string;

const _locales = new Map<string, Record<string, unknown>>();

/** What a message's placeholders are given. */
type Params = Record<string, string | number | Date>;

/** Formats one message; the handlers are for its rich-text tags. */
type Formatter = (params: Params, tags?: Record<string, (chunks: string[]) => string>) => string;

const _formatterCache = new Map<string, Formatter>();
let _currentLocale: Locale = "en";
/** Counts every change to the full catalogs, for readers that index their messages. */
let _catalogVersion = 0;

/**
 * Active-locale resolver hook. When set, `t()` calls
 * `_localeResolver()` first; only falls back to the process-global
 * `_currentLocale` when the resolver returns `undefined`.
 *
 * Wired by `@breatic/core`'s locale-loader at module load time so server
 * code paths read the per-request locale from an AsyncLocalStorage
 * store. The web bundle never installs a resolver, so `_currentLocale`
 * (driven by `setLocale()` from the locale-bootstrap) stays
 * authoritative there.
 */
let _localeResolver: (() => Locale | undefined) | null = null;

/**
 * Install a per-call locale resolver. Called once by the node-side
 * loader during boot — never by application code.
 * @param resolver - the per-call locale getter, or `null` to clear it
 */
export function setLocaleResolver(
  resolver: (() => Locale | undefined) | null,
): void {
  _localeResolver = resolver;
}

/**
 * Resolve the effective locale for a single `t()` call.
 * @returns the resolver's locale when one is installed, else the global `_currentLocale`
 */
function activeLocale(): Locale {
  return _localeResolver?.() ?? _currentLocale;
}

/**
 * Set messages for a locale. Called by the web bootstrap with JSON
 * imported via the Vite `@locales` alias, and by the Node-only
 * `loadLocales()` loader on the server.
 * @param locale - the locale code these messages belong to
 * @param messages - the key → ICU-string map for that locale
 */
export function setLocaleMessages(
  locale: Locale,
  messages: Record<string, unknown>,
): void {
  _locales.set(locale, messages);
  _catalogVersion += 1;
  for (const key of _formatterCache.keys()) {
    if (key.startsWith(`${locale}|`)) _formatterCache.delete(key);
  }
}

/**
 * A number that changes whenever a full catalog is set, merged or reset, so a
 * reader that indexes messages (`matchTemplateStyle`) knows to build again.
 * @returns The current version.
 */
export function catalogVersion(): number {
  return _catalogVersion;
}

/**
 * Merge more messages into a locale that is already registered, such as the
 * template style words loaded on demand (inner#1817). A locale with no
 * catalog is left alone: registering it here would make it look available
 * and its full catalog would never be downloaded.
 * @param locale - the locale code these messages belong to
 * @param messages - the key → ICU-string map to merge in
 */
export function mergeLocaleMessages(
  locale: Locale,
  messages: Record<string, unknown>,
): void {
  const current = _locales.get(locale);
  if (current === undefined) return;
  setLocaleMessages(locale, deepMerge(current, messages));
}

/**
 * Two nested message maps as one, the second's leaves winning.
 * @param base - the map merged into
 * @param extra - the map merged in
 * @returns a new map
 */
function deepMerge(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const prev = out[key];
    out[key] =
      isPlainObject(prev) && isPlainObject(value) ? deepMerge(prev, value) : value;
  }
  return out;
}

/**
 * Whether a value is a nested message map rather than a message.
 * @param value - the value
 * @returns whether it is a plain object
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Set the active locale.
 * @param locale - the locale code to make active
 */
export function setLocale(locale: Locale): void {
  _currentLocale = locale;
  _notifyLocaleListeners();
}

/**
 * Get the current locale.
 * @returns the currently active locale code
 */
export function getLocale(): Locale {
  return _currentLocale;
}

/**
 * The locale a `t()` call made right now would be answered in.
 *
 * On the server that is the locale pinned for this request, which
 * {@link getLocale} does not see: the pin lives in the loader's
 * AsyncLocalStorage and reaches `t()` through the resolver, while
 * `getLocale()` reads the process-wide value the whole server shares.
 * Anything that has to agree with what `t()` just produced — text handed to
 * another service, a locale recorded alongside it — reads this one.
 * @returns the resolver's locale when one is installed, else the global one
 */
export function getActiveLocale(): Locale {
  return activeLocale();
}

/**
 * Get all available locale codes that have been registered.
 * @returns the list of registered locale codes
 */
export function getAvailableLocales(): Locale[] {
  return [..._locales.keys()];
}

/**
 * Translate a key with optional parameter interpolation. Supports
 * full ICU MessageFormat syntax: `{count, plural, one {…} other {…}}`,
 * `{gender, select, male {…} female {…} other {…}}`, nested, etc.
 * A number given to a plain `{x}` reads as the language writes numbers.
 *
 * Supports dot-notation keys: `t("server.auth.invalid_credentials")`
 * Falls back to English if the key is missing in the current locale,
 * then to the key itself.
 * @param key - Dot-notation translation key
 * @param params - Optional parameter map for ICU placeholders
 * @returns Formatted string, or the key itself if not found
 */
export function t(
  key: string,
  params?: Params,
): string {
  const message = resolveMessage(key);
  if (message === undefined) return key;
  return formatIn(activeLocale(), key, message, params);
}

type Ast = ReturnType<IntlMessageFormat["getAst"]>;

/** The ICU parser's number for a plain argument, `{x}`; its enum is not exported to us. */
const PLAIN_ARGUMENT = 1;

/**
 * A message with every plain argument renamed from `x` to `x#`, a name no
 * message can write, so that it takes a value apart from the plural, select or
 * number argument of the same name.
 * @param ast - The parsed message.
 * @returns The message.
 */
function apart(ast: Ast): Ast {
  return ast.map((part) => {
    if ("options" in part) {
      return { ...part, options: Object.fromEntries(Object.entries(part.options).map(([name, option]) => [name, { ...option, value: apart(option.value) }])) };
    }
    if ("children" in part) return { ...part, children: apart(part.children) };
    return part.type === PLAIN_ARGUMENT ? { ...part, value: `${part.value}#` } : part;
  });
}

/**
 * Parse a message once. A number given to a plain argument is written as the
 * ICU standard has it, the way the language writes numbers
 * (`intl-messageformat` prints it as JavaScript does), with no grouping and at
 * most three decimals; a string stands as given.
 * @param message - The raw ICU message.
 * @param locale - The locale it is formatted in.
 * @returns Its formatter, which throws when an argument is missing.
 * @throws {SyntaxError} When the message is malformed.
 */
function formatterOf(message: string, locale: Locale): Formatter {
  const plain = new IntlMessageFormat(message, locale);
  const format = new IntlMessageFormat(apart(plain.getAst()), locale);
  const numbers = new Intl.NumberFormat(locale, { useGrouping: false, signDisplay: "negative" });
  return (params, tags) => {
    const written = Object.entries(params).map(([name, value]) => [`${name}#`, typeof value === "number" ? numbers.format(value) : value]);
    let formatted: unknown;
    try {
      formatted = format.format<string>({ ...params, ...Object.fromEntries(written), ...tags });
    } catch {
      // The message as written names a missing argument by its own name.
      formatted = plain.format<string>({ ...params, ...tags });
    }
    return Array.isArray(formatted) ? formatted.join("") : String(formatted);
  };
}

/**
 * One message formatted in one locale, the formatter cached per locale and key.
 * @param locale - The locale the message is formatted in.
 * @param key - The key it was looked up by, for the cache.
 * @param message - The raw ICU message.
 * @param params - Optional parameter map for ICU placeholders.
 * @returns The formatted string, or the raw message when it takes no params or is malformed.
 */
function formatIn(
  locale: Locale,
  key: string,
  message: string,
  params?: Params,
): string {
  if (params === undefined || Object.keys(params).length === 0) return message;
  const cacheKey = `${locale}|${key}`;
  let formatter = _formatterCache.get(cacheKey);
  if (!formatter) {
    try {
      formatter = formatterOf(message, locale);
      _formatterCache.set(cacheKey, formatter);
    } catch {
      // Malformed ICU — return the raw message so a typo in a locale
      // file doesn't break the UI; the message will be visible enough
      // for developers to notice and fix.
      return message;
    }
  }
  return formatter(params);
}

/**
 * Translate a key whose message carries rich-text tags such as
 * `<b>{actor}</b>`. Each tag is rendered by the handler of the same name,
 * which receives the already-formatted chunks inside it. Markup therefore
 * comes only from the locale file: parameter values are inserted as given,
 * so callers building HTML escape them first.
 *
 * Same lookup as `t()`: current locale, then English, then the key itself.
 * @param key - Dot-notation translation key
 * @param params - Parameter map for ICU placeholders
 * @param tags - Handler per tag name, e.g. `{ b: (c) => "<strong>" + c.join("") + "</strong>" }`
 * @returns The formatted string, or the key itself if not found
 */
export function tRich(
  key: string,
  params: Params,
  tags: Record<string, (chunks: string[]) => string>,
): string {
  const message = resolveMessage(key);
  if (message === undefined) return key;
  return formatterOf(message, activeLocale())(params, tags);
}

/**
 * Resolve a key against current locale → en fallback → undefined.
 * @param key - the dot-notation translation key to look up
 * @returns the raw ICU message, or `undefined` when absent in both current and en locales
 */
function resolveMessage(key: string): string | undefined {
  const locale = activeLocale();
  const current = _locales.get(locale);
  const fallback = _locales.get("en");
  return (current ? resolveKey(current, key) : undefined)
    ?? (fallback ? resolveKey(fallback, key) : undefined);
}

/**
 * Resolve a dot-notation key from a nested object.
 * @param obj - the (possibly nested) messages object to walk
 * @param key - the dot-notation path, e.g. `server.auth.invalid`
 * @returns the string at that path, or `undefined` when missing / non-string
 */
function resolveKey(obj: Record<string, unknown>, key: string): string | undefined {
  let current: unknown = obj;
  for (const part of key.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}

/**
 * The keys {@link tInEveryLocale} reads back in every language. The web app
 * downloads only English and the user's own catalog, so its build carries
 * these keys of every locale separately (`packages/web/every-locale-messages.mts`).
 */
export const EVERY_LOCALE_KEYS = ["canvas.promptMark.reference"] as const;

/** A key {@link tInEveryLocale} can read back in every language. */
export type EveryLocaleKey = (typeof EVERY_LOCALE_KEYS)[number];

const _everyLocale = new Map<string, Partial<Record<EveryLocaleKey, string>>>();

/**
 * Register a locale's wording of {@link EVERY_LOCALE_KEYS} without registering
 * its catalog: only {@link tInEveryLocale} reads it, so `t()` and
 * {@link getAvailableLocales} still see only the catalogs set in full.
 * @param locale - the locale code these messages belong to
 * @param messages - the ICU string of each of those keys, by its dotted name
 */
export function setEveryLocaleMessages(
  locale: Locale,
  messages: Partial<Record<EveryLocaleKey, string>>,
): void {
  _everyLocale.set(locale, messages);
  for (const key of _formatterCache.keys()) {
    if (key.startsWith(`${locale}|`)) _formatterCache.delete(key);
  }
}

/**
 * A key formatted in every locale the engine knows it in, the active one first.
 *
 * For reading back text that may have been written in another language than
 * the one active now -- a prompt filled in by a collaborator, or before the
 * user switched language.
 * @param key - Dot-notation translation key
 * @param params - Optional parameter map for ICU placeholders
 * @returns One formatted string per locale that has the key, without repeats
 */
export function tInEveryLocale(
  key: EveryLocaleKey,
  params?: Params,
): string[] {
  const active = activeLocale();
  const known = new Set([active, ..._locales.keys(), ..._everyLocale.keys()]);
  const found = [...known].flatMap((locale) => {
    const full = _locales.get(locale);
    const message = (full ? resolveKey(full, key) : undefined)
      ?? _everyLocale.get(locale)?.[key];
    return message === undefined ? [] : [formatIn(locale, key, message, params)];
  });
  return [...new Set(found)];
}

/**
 * A key's message in every locale whose full catalog is loaded,
 * unformatted. Like {@link tInEveryLocale} it reads back words that
 * may have been written in another language, but for any key, and only from
 * full catalogs: a node service loads them all, while the web app holds only
 * English and the user's own, so no every-locale bundle grows for it.
 * @param key - The dotted key.
 * @returns Each distinct message found, possibly none.
 */
export function messageInLoadedLocales(key: string): string[] {
  return [...new Set([..._locales.values()].flatMap((full) => {
    const message = resolveKey(full, key);
    return message === undefined ? [] : [message];
  }))];
}

/** Reset loaded locales (for testing). */
export function resetLocales(): void {
  _locales.clear();
  _catalogVersion += 1;
  _everyLocale.clear();
  _formatterCache.clear();
  _currentLocale = "en";
  _localeResolver = null;
  _localeListeners.clear();
}

// ── Locale-change subscription (used by web useTranslation hook) ──

type LocaleListener = (locale: Locale) => void;
const _localeListeners = new Set<LocaleListener>();

/**
 * Subscribe to locale changes. Returns an unsubscribe function.
 * Used by the web `useTranslation()` hook to re-render components
 * when the active locale changes.
 * @param listener - callback invoked with the new locale on every change
 * @returns an unsubscribe function that removes the listener
 */
export function onLocaleChange(listener: LocaleListener): () => void {
  _localeListeners.add(listener);
  return () => {
    _localeListeners.delete(listener);
  };
}

/** Fire every registered locale-change listener with the current locale. */
function _notifyLocaleListeners(): void {
  for (const listener of _localeListeners) {
    listener(_currentLocale);
  }
}
