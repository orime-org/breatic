// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a catalog's language asks of its spelling (inner#2466): the marks it
 * writes its own way, the letters it does not have and the plural branches it
 * needs. The rules for marks follow Microsoft's localization style guide for
 * each language. Every function answers what is wrong with a message, in words
 * that follow the message's key.
 */

import { parse, TYPE } from "@formatjs/icu-messageformat-parser";
import type { MessageFormatElement, PluralElement } from "@formatjs/icu-messageformat-parser";

/** Stands for an argument, whose text the message does not say. */
const ARGUMENT = "\uFFFC";

/** Stands for an argument that is a date or a time. */
const DATE = "\uFFFB";

/** The arguments that carry one. */
const DATES: ReadonlySet<string> = new Set(["asOf", "date", "expiresAt", "time", "when"]);

/**
 * A message as running text: arguments and branches as {@link ARGUMENT} or
 * {@link DATE}, numbers as a digit, and each branch as a text of its own.
 * @param elements - The parsed message.
 * @returns The texts, the message's own first.
 */
function runningTexts(elements: readonly MessageFormatElement[]): string[] {
  const branches: string[] = [];
  let text = "";
  for (const element of elements) {
    if (element.type === TYPE.literal) text += element.value;
    else if (element.type === TYPE.number || element.type === TYPE.pound) text += "0";
    else if (element.type === TYPE.tag) {
      const [inside = "", ...nested] = runningTexts(element.children);
      text += inside;
      branches.push(...nested);
    } else {
      text += DATES.has(element.value) ? DATE : ARGUMENT;
      if (element.type === TYPE.select || element.type === TYPE.plural) {
        branches.push(...Object.values(element.options).flatMap((option) => runningTexts(option.value)));
      }
    }
  }
  return [text, ...branches];
}

/**
 * Parse a message.
 * @param message - The catalog value.
 * @returns Its elements, or null for a template prompt whose blanks are not ICU.
 */
function parsed(message: string): MessageFormatElement[] | null {
  try {
    return parse(message);
  } catch {
    // A template prompt writes its blanks as {✏️ …}; it is read as plain text.
    return null;
  }
}

/** A form a language writes another way, and what to write. */
interface Mark {
  readonly found: RegExp;
  readonly write: string;
}

/** Words or an argument between straight double quotes. */
const STRAIGHT_QUOTES = new RegExp(`"[^"]*[\\p{L}${ARGUMENT}${DATE}][^"]*"`, "u");

/** Quoted words in the languages that quote with guillemets. */
const GUILLEMETS: Mark = { found: STRAIGHT_QUOTES, write: "guillemets" };

/** A date that ends its sentence: written in full it already ends in a full stop (\u0433., \u0440.). */
const DATE_LAST: Mark = { found: new RegExp(`${DATE}\\.`, "u"), write: "the date earlier in the sentence, since a long date ends in a full stop of its own" };

/** Every Hangul syllable that ends in a vowel; the block holds each vowel ending followed by its 27 consonant endings. */
const OPEN_SYLLABLES = Array.from({ length: 399 }, (_, index) => String.fromCharCode(0xAC00 + index * 28)).join("");

/** The marks each language writes its own way, and the particles Korean picks by the sound before them. */
const MARKS: Readonly<Record<string, readonly Mark[]>> = {
  fr: [
    { found: /[^\u00A0\u202F\s;:!?(][;!?]|[^\u00A0\u202F\s;:!?(\d]:|\d:(?!\d)|[^\S\u00A0\u202F][;:!?]/u, write: "a no-break space before the mark" },
    { found: /«(?![\u00A0\u202F])|(?<![\u00A0\u202F])»/u, write: "a no-break space inside the guillemets" },
    GUILLEMETS,
  ],
  ru: [GUILLEMETS, DATE_LAST],
  uk: [GUILLEMETS, DATE_LAST],
  de: [{ found: STRAIGHT_QUOTES, write: "\u201E and \u201C" }, { found: /\u201D/u, write: "\u201E and \u201C" }],
  ar: [
    { found: /\p{Script=Arabic}\s*[,;?]|[,;?]\s*\p{Script=Arabic}/u, write: "the Arabic mark" },
    // Between Arabic words the slash a path starts with moves to the path's other end.
    { found: /(?<![^\s(])\/[a-z]/u, write: "\\u200e before the slash" },
    // A number after a Latin word joins it across the comma, and the two change places.
    { found: /[A-Za-z][)\]]?\u060C(?!\u200F)\s*\d/u, write: "\\u200f after the comma" },
  ],
  // Only this direction is checked, since many nouns end in \uC744 or \uACFC after a vowel; the few that end in \uC640
  // after a consonant (eye socket, armpit, brick) are let through.
  ko: [{ found: new RegExp(`(?!(?<![\uAC00-\uD7A3])[\uC548\uC561\uC5F0]\uC640)(?![${OPEN_SYLLABLES}])[\uAC00-\uD7A3](?:\uB97C|\uC640[\uC758\uB294\uB3C4]?)(?![\uAC00-\uD7A3])`, "u"), write: "\uC744 or \uACFC after a syllable that ends in a consonant" }],
  th: [{ found: /[\u0E00-\u0E7F]\s*,/u, write: "a space" }],
};

/**
 * Marks written the English way.
 * @param language - The catalog's language.
 * @param message - The message as written.
 * @returns At most one fault per rule.
 */
export function punctuationOf(language: string, message: string): string[] {
  const marks = MARKS[language];
  if (marks === undefined) return [];
  const elements = parsed(message);
  const texts = elements === null ? [message.replace(/\{[A-Za-z_]\w*\}/g, ARGUMENT)] : runningTexts(elements);
  const read = texts.map((text) => text.replace(/https?:\/\/\S+/g, ARGUMENT));
  return marks.flatMap(({ found, write }) => {
    const mark = read.map((text) => found.exec(text)?.[0]).find((one) => one !== undefined);
    return mark === undefined ? [] : [`reads "${mark.replaceAll(ARGUMENT, "{}").replaceAll(DATE, "{}")}": write ${write}`];
  });
}

/** Letters a language does not have and its neighbour does, so one of them is the neighbour's text left in. */
const FOREIGN_LETTERS: Readonly<Record<string, { readonly letters: RegExp; readonly from: string }>> = {
  uk: { letters: /[\u044B\u044D\u044A\u0451]/iu, from: "Russian" },
  ru: { letters: /[\u0456\u0457\u0454\u0491]/iu, from: "Ukrainian" },
};

/**
 * A letter of the neighbour language.
 * @param language - The catalog's language.
 * @param shown - The message as the user sees it.
 * @returns At most one fault.
 */
export function neighbourLetters(language: string, shown: string): string[] {
  const foreign = FOREIGN_LETTERS[language];
  const letter = foreign?.letters.exec(shown)?.[0];
  return foreign === undefined || letter === undefined ? [] : [`has the letter "${letter}", which only ${foreign.from} writes`];
}

/** The highest number whose plural form is asked for; every category of our languages but the millions' appears by then. */
const HIGHEST_COUNT = 200;

const numbersByCategory = new Map<string, ReadonlyMap<string, readonly number[]>>();

/**
 * The plural categories whole numbers take, each with its numbers.
 * @param language - The language.
 * @param type - Whether the numbers count or order.
 * @returns The numbers from 0 to {@link HIGHEST_COUNT}, by category.
 */
function categoriesOf(language: string, type: Intl.PluralRuleType): ReadonlyMap<string, readonly number[]> {
  const id = `${language}|${type}`;
  const known = numbersByCategory.get(id);
  if (known !== undefined) return known;
  const rules = new Intl.PluralRules(language, { type });
  const categories = new Map<string, number[]>();
  for (let count = 0; count <= HIGHEST_COUNT; count += 1) {
    const category = rules.select(count);
    categories.set(category, [...(categories.get(category) ?? []), count]);
  }
  numbersByCategory.set(id, categories);
  return categories;
}

/**
 * Every plural of a message, those inside other elements included.
 * @param elements - The parsed message.
 * @returns The plurals.
 */
function pluralsOf(elements: readonly MessageFormatElement[]): PluralElement[] {
  return elements.flatMap((element): PluralElement[] => {
    if (element.type === TYPE.tag) return pluralsOf(element.children);
    if (element.type !== TYPE.select && element.type !== TYPE.plural) return [];
    const inside = Object.values(element.options).flatMap((option) => pluralsOf(option.value));
    return element.type === TYPE.plural ? [element, ...inside] : inside;
  });
}

/**
 * The plural categories a message leaves to `other`, which reads
 * ungrammatically for their numbers.
 * @param language - The catalog's language.
 * @param message - The message as written.
 * @returns One fault per plural that lacks a category.
 */
export function pluralGaps(language: string, message: string): string[] {
  return pluralsOf(parsed(message) ?? []).flatMap((plural) => {
    const missing = [...categoriesOf(language, plural.pluralType ?? "cardinal")]
      .filter(([category, numbers]) => !(category in plural.options) && !numbers.every((count) => `=${count}` in plural.options))
      .map(([category]) => category);
    return missing.length === 0 ? [] : [`has a plural without ${missing.join(", ")}: write every form the language has`];
  });
}
