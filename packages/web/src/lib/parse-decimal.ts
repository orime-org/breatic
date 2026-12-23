// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a number the user typed. `Number()` knows only the point, while a
 * German types 1,5 for one and a half (inner#2466).
 */

/** The character classes that write a language's numbers. */
interface NumberMarks {
  /** Its decimal mark, or a point. */
  readonly decimal: string;
  /** What stands between its groups of three digits. */
  readonly group: string;
}

/**
 * How a language writes a number.
 * @param locale - The language.
 * @returns The classes, ready for a regular expression.
 */
function marksOf(locale: string): NumberMarks {
  const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts(-1234567.5);
  const decimal = parts.find(({ type }) => type === 'decimal')?.value ?? '.';
  const group = parts.find(({ type }) => type === 'group')?.value ?? ',';
  // A language that groups by a narrow or no-break space is typed with the space bar.
  return { decimal: `[.${decimal}]`, group: /\s/.test(group) ? '\\s' : `[${group}]` };
}

/**
 * A box's text without the marks that only say which way it reads, which
 * Arabic puts before a minus sign.
 * @param text - The text.
 * @returns It, trimmed.
 */
function typed(text: string): string {
  return text.replace(/[\u200e\u200f\u061c]/g, '').trim();
}

/**
 * The number a box's text says: digits with a decimal part after a point or
 * the language's own mark, and no grouping.
 * @param text - The typed text.
 * @param locale - The language it is typed in.
 * @returns The number, or null when the text is not one.
 */
export function parseDecimal(text: string, locale: string): number | null {
  const { decimal } = marksOf(locale);
  const read = new RegExp(`^(-?)(?:(\\d+)(?:${decimal}(\\d*))?|${decimal}(\\d+))$`).exec(typed(text));
  if (read === null) return null;
  const [, sign, whole = '0', fraction, bare] = read;
  return Number(`${sign}${whole}.${fraction ?? bare ?? ''}`);
}

/**
 * The amount a box's text says: digits, grouped by three as the language
 * writes them or not at all, with at most two decimals.
 * @param text - The typed text.
 * @param locale - The language it is typed in.
 * @returns The amount, or null when the text is not one.
 */
export function parseAmount(text: string, locale: string): number | null {
  const { decimal, group } = marksOf(locale);
  const read = new RegExp(`^(\\d+|\\d{1,3}(?:${group}\\d{3})+)(?:${decimal}(\\d{1,2}))?$`).exec(typed(text));
  if (read === null) return null;
  return Number(`${read[1]!.replace(/\D/g, '')}.${read[2] ?? ''}`);
}
