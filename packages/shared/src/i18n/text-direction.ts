// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting text of one direction into a line of the other: keeping a value in
 * one piece, and telling which way a user's own words read.
 */

import { directionOf } from "@shared/i18n/interface-locales.js";

/**
 * A value to put into a sentence of a language, or beside other values, that
 * keeps its own order there: a right-to-left line would otherwise move a unit,
 * a sign or a mark to the other side of its number.
 * @param text - The value.
 * @param locale - The language of what is around it.
 * @returns The value between a first-strong isolate and its end in a right-to-left language, as it is in any other.
 */
export function isolate(text: string, locale: string): string {
  return directionOf(locale) === "rtl" ? `\u2068${text}\u2069` : text;
}

/** A letter of a script written right to left. */
const RIGHT_TO_LEFT_LETTER =
  /^[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Hanifi_Rohingya}]/u;

/**
 * Which way a line of text reads, by its first letter, as `dir="auto"` has a
 * browser read it: digits, marks, spaces and emoji before it say nothing.
 * @param text - The text.
 * @returns The direction, or null when the text holds no letter.
 */
export function firstStrongDirection(text: string): "ltr" | "rtl" | null {
  const letter = /\p{L}/u.exec(text)?.[0];
  if (letter === undefined) return null;
  return RIGHT_TO_LEFT_LETTER.test(letter) ? "rtl" : "ltr";
}
