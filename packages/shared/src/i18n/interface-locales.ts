// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The languages the interface ships in (inner#2466): the one list web, server
 * and worker read, so a language is offered, negotiated and named the same way
 * on every side.
 */

/** One language of the interface. */
interface InterfaceLocaleEntry {
  /** Its BCP 47 tag, which is also the base name of its catalogs under `locales/`. */
  readonly code: string;
  /** The direction its text runs in. */
  readonly dir: "ltr" | "rtl";
  /** Its name as a model reads it. */
  readonly englishName: string;
}

/** Every interface language, in the order the language menus list them. */
export const INTERFACE_LOCALES = [
  { code: "en", dir: "ltr", englishName: "English" },
  { code: "zh-CN", dir: "ltr", englishName: "Simplified Chinese" },
  { code: "zh-TW", dir: "ltr", englishName: "Traditional Chinese" },
  { code: "ja", dir: "ltr", englishName: "Japanese" },
  { code: "ko", dir: "ltr", englishName: "Korean" },
  { code: "es", dir: "ltr", englishName: "Spanish" },
  { code: "pt-BR", dir: "ltr", englishName: "Brazilian Portuguese" },
  { code: "de", dir: "ltr", englishName: "German" },
  { code: "fr", dir: "ltr", englishName: "French" },
  { code: "ar", dir: "rtl", englishName: "Arabic" },
  { code: "ru", dir: "ltr", englishName: "Russian" },
  { code: "uk", dir: "ltr", englishName: "Ukrainian" },
  { code: "tr", dir: "ltr", englishName: "Turkish" },
  { code: "th", dir: "ltr", englishName: "Thai" },
] as const satisfies readonly InterfaceLocaleEntry[];

/** The code of an interface language. */
export type InterfaceLocale = (typeof INTERFACE_LOCALES)[number]["code"];

/** The codes of {@link INTERFACE_LOCALES}, in its order. */
export const INTERFACE_LOCALE_CODES: readonly InterfaceLocale[] = INTERFACE_LOCALES.map((locale) => locale.code);

/**
 * The direction a language's text runs in.
 * @param locale - The language's code.
 * @returns The direction the list gives, left to right for a language not in it.
 */
export function directionOf(locale: string): "ltr" | "rtl" {
  const listed: InterfaceLocaleEntry | undefined = INTERFACE_LOCALES.find((entry) => entry.code === locale);
  return listed?.dir ?? "ltr";
}

/**
 * The English name of an interface language, as a model reads it.
 * @param code - The language's code.
 * @returns The name, or undefined for a code not in the list.
 */
export function englishNameOf(code: unknown): string | undefined {
  return INTERFACE_LOCALES.find((entry) => entry.code === code)?.englishName;
}

/** The regions that write Chinese in traditional characters. */
const TRADITIONAL_REGIONS: ReadonlySet<string> = new Set(["TW", "HK", "MO"]);

/**
 * Read a BCP 47 tag.
 * @param tag - The tag, in any case.
 * @returns Its parts, or null when it is malformed.
 */
function parseTag(tag: string): Intl.Locale | null {
  try {
    return new Intl.Locale(tag);
  } catch {
    // The constructor throws on a malformed tag; browsers and headers may carry one.
    return null;
  }
}

/**
 * The interface language a BCP 47 tag asks for. Chinese is told apart by its
 * script and, without one, by its region; any other language matches whatever
 * its region.
 * @param tag - A tag from the browser or an Accept-Language header.
 * @returns The language's code, or null when the interface does not ship it.
 */
export function matchInterfaceLocale(tag: string): InterfaceLocale | null {
  const asked = parseTag(tag);
  if (asked === null) return null;
  if (asked.language === "zh") {
    const traditional = asked.script === undefined
      ? TRADITIONAL_REGIONS.has(asked.region ?? "")
      : asked.script === "Hant";
    return traditional ? "zh-TW" : "zh-CN";
  }
  return INTERFACE_LOCALE_CODES.find((code) => code.split("-")[0] === asked.language) ?? null;
}
