// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting text of one direction into a line of the other: keeping a value in
 * one piece, and telling which way a user's own words read.
 */

import { directionOf } from "@shared/i18n/interface-locales.js";

/**
 * What gives a line its direction: a letter, a direction mark, Arabic
 * punctuation, or a flag, which a browser reads as the letters it is made of.
 */
const STRONG = /[\p{L}\p{Nl}\u200E\u200F\u061C\u061B-\u061F\u{1F1E6}-\u{1F1FF}]/u;

/** One of those that is written right to left. */
const RIGHT_TO_LEFT =
  /[\p{Script_Extensions=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Hanifi_Rohingya}\u200F\u061C]/u;

/**
 * A value to put into a sentence of a language, or beside other values, that
 * keeps its own order there: right-to-left words around it would otherwise
 * move a unit, a sign or a mark to the other side of its number, and a
 * right-to-left value would do that to what follows it.
 * @param text - The value.
 * @param locale - The language of what is around it.
 * @param line - The whole line, when other values stand on it.
 * @returns The value between a first-strong isolate and its end when the language or the line has right-to-left words, as it is otherwise.
 */
export function isolate(text: string, locale: string, line: string = text): string {
  return directionOf(locale) === "rtl" || RIGHT_TO_LEFT.test(line) ? `\u2068${text}\u2069` : text;
}

/**
 * Which way a line of text reads, by the first character that has a direction,
 * as `dir="auto"` has a browser read it: digits, spaces, most marks and emoji
 * before it say nothing.
 * @param text - The text.
 * @returns The direction, or null when nothing in the text has one.
 */
export function firstStrongDirection(text: string): "ltr" | "rtl" | null {
  const strong = STRONG.exec(text)?.[0];
  if (strong === undefined) return null;
  return RIGHT_TO_LEFT.test(strong) ? "rtl" : "ltr";
}
