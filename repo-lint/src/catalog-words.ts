// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Finding words in catalog text, by the script a language is written in. */

/** The scripts that put a space between words and have upper and lower case. */
const SPACED_SCRIPTS: ReadonlySet<string> = new Set(["Latn", "Cyrl"]);

/** What stands where a word was taken out: no letter, so its neighbours stay separate words. */
const TAKEN_OUT = "\u0000";

/**
 * The script a language is written in.
 * @param language - The language's BCP 47 tag.
 * @returns The ISO 15924 code, e.g. "Latn".
 */
export function scriptOf(language: string): string {
  return new Intl.Locale(language).maximize().script ?? "";
}

/** How one language's text is searched for a termbase word. */
export interface WordMatcher {
  /** Whether the text holds the word. */
  readonly has: (text: string, word: string) => boolean;
  /** The text with the word taken out wherever it stands. */
  readonly without: (text: string, word: string) => string;
}

/** Finds a word anywhere in the text. */
const ANYWHERE: WordMatcher = {
  has: (text, word) => text.includes(word),
  without: (text, word) => text.split(word).join(TAKEN_OUT),
};

/**
 * A text for comparing: in lower case, the Turkish dotted and dotless i
 * written as one letter, so a word matches however a sentence capitalises it.
 * @param text - The text.
 * @returns The folded text.
 */
function fold(text: string): string {
  return text.toLowerCase().replaceAll("i\u0307", "i").replaceAll("\u0131", "i");
}

const patterns = new Map<string, RegExp>();

/**
 * The pattern of a whole word; a `*` in it takes any further letters, so an
 * inflected phrase is written by its stems.
 * @param word - The termbase's word.
 * @returns The pattern, for folded text.
 */
function wholeWord(word: string): RegExp {
  const known = patterns.get(word);
  if (known !== undefined) return known;
  const written = word.split("*").map((part) => fold(part).replace(/[\\^$.+?()[\]{}|]/g, "\\$&")).join("[\\p{L}\\p{M}]*");
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${written}(?![\\p{L}\\p{M}\\p{N}])`, "gu");
  patterns.set(word, pattern);
  return pattern;
}

/** Finds whole words, whatever their case. */
const WHOLE_WORDS: WordMatcher = {
  has: (text, word) => fold(text).search(wholeWord(word)) !== -1,
  without: (text, word) => fold(text).replace(wholeWord(word), TAKEN_OUT),
};

/**
 * How a language's text is searched for a termbase word: as a whole word
 * where words are spaced and inflected, anywhere in the text in other scripts,
 * which run words together or join particles to them.
 * @param language - The language's BCP 47 tag.
 * @returns The matcher.
 */
export function wordMatcher(language: string): WordMatcher {
  return SPACED_SCRIPTS.has(scriptOf(language)) ? WHOLE_WORDS : ANYWHERE;
}
