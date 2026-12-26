// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The languages the official website has pages in; a link in any other language goes to the English page. */
const OFFICIAL_SITE_LOCALES: ReadonlySet<string> = new Set([
  "en", "zh-CN", "zh-TW", "ja", "ko", "es", "pt-BR", "de", "fr", "ar", "ru", "uk", "tr", "th",
]);

/**
 * The language of the website pages to link a user to.
 * @param locale - The user's interface language.
 * @returns The same language when the website has it, else English.
 */
export function officialSiteLocale(locale: string): string {
  return OFFICIAL_SITE_LOCALES.has(locale) ? locale : "en";
}
