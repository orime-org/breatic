// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a search box that ignores case finds under an interface language
 * (inner#2466): the cases every such search is tested with. Turkish pairs i
 * with İ and I with ı, while an English product or model name typed in lower
 * case is still found there; in English nothing changes.
 */

/** The names each search has to choose from. */
export const CASE_NAMES = ['İstanbul', 'Isparta', 'IMAGE Studio'] as const;

/** The interface language, what is typed, and which of {@link CASE_NAMES} it finds. */
export const CASE_SEARCHES: readonly (readonly [locale: string, typed: string, found: readonly string[]])[] = [
  ['tr', 'istanbul', ['İstanbul']],
  ['tr', 'ısparta', ['Isparta']],
  ['tr', 'ISPARTA', ['Isparta']],
  ['tr', 'image', ['IMAGE Studio']],
  ['en', 'istanbul', []],
  ['en', 'ısparta', []],
  ['en', 'ISPARTA', ['Isparta']],
  ['en', 'image', ['IMAGE Studio']],
];
