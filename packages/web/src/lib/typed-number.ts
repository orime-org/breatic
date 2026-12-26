// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getLocale } from '@breatic/shared';

import { formatDecimal } from '@web/lib/format-decimal';

/** A number box's text and the language it was written in, which says what its marks mean: 25.000 is 25 in English, 25000 in German. */
export interface TypedNumber {
  readonly text: string;
  readonly locale: string;
}

/**
 * Text as it stands in a box now.
 * @param text - The text.
 * @returns It with the interface language.
 */
export function typedNumber(text: string): TypedNumber {
  return { text, locale: getLocale() };
}

/**
 * What a box shows of it: after a switch of the interface language the same
 * number as that language writes it, and text that is not a number as typed.
 * @param typed - The text and its language.
 * @param read - Reads a number of a language.
 * @returns The text to show.
 */
export function shownNumber(typed: TypedNumber, read: (text: string, locale: string) => number | null): string {
  const value = typed.locale === getLocale() ? null : read(typed.text, typed.locale);
  return value === null ? typed.text : formatDecimal(value);
}
