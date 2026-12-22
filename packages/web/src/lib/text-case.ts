// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Upper and lower case of text people read, in the interface language
 * (inner#2466): Turkish pairs i with İ and I with ı. Keys, extensions and
 * addresses are not such text and use the plain methods.
 */

import { getLocale } from '@breatic/shared';

/**
 * A text in upper case, as the interface language writes it.
 * @param text - The text.
 * @returns The text in upper case.
 */
export function toUpperCaseInLocale(text: string): string {
  return text.toLocaleUpperCase(getLocale());
}

/**
 * Whether a text holds what was typed, ignoring case. The interface
 * language's case and the plain one both count, so an English name is found
 * from a Turkish interface too.
 * @param text - The text searched.
 * @param typed - What was typed.
 * @returns Whether it is in the text.
 */
export function includesIgnoringCase(text: string, typed: string): boolean {
  const locale = getLocale();
  return text.toLowerCase().includes(typed.toLowerCase())
    || text.toLocaleLowerCase(locale).includes(typed.toLocaleLowerCase(locale));
}
