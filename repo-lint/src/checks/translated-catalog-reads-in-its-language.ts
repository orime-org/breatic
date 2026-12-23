// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";
import type { MessageFormatElement } from "@formatjs/icu-messageformat-parser";

import type { Check, CheckContext, Finding } from "#repo-lint/check";
import { englishOf, flatten } from "#repo-lint/catalog-english";
import { neighbourLetters, pluralGaps, punctuationOf } from "#repo-lint/catalog-grammar";
import { scriptOf } from "#repo-lint/catalog-words";
import { GLOSSARY_SYNONYMS, KEPT_ENGLISH_PHRASES, KEPT_ENGLISH_WORDS, KEPT_SAME_WORDS } from "#repo-lint/product-noun-denylist";

/** Where the kept words are listed. */
const WORD_LISTS = "repo-lint/src/product-noun-denylist.ts";

/** A non-English catalog of any family; the capture is its language. */
export const TRANSLATED_CATALOG = /^locales\/(?:(?:agent-roles|model-catalog|template-styles)\/)?(?!en\.json$)([^/]+)\.json$/;

/**
 * The style catalogs. Only what a menu shows (a style's name, a category's
 * name) is read for English; every part is read for punctuation, because
 * picking a style writes its parts into the prompt box.
 */
export const STYLE_CATALOG = /^locales\/template-styles\//;
export const SHOWN_STYLE_KEY = /(\.name|\.category\.[^.]+)$/;

/** The Agent role templates, written into the Agent's instructions as prompt text. */
export const ROLE_CATALOG = /^locales\/agent-roles\//;

/**
 * A template's text that the model reads: a prompt, a text, a shot or a dialogue line. In it, English in square brackets
 * (a camera move, a lyric section) and upper-case labels the picture draws
 * are written for the model, so they stay English.
 */
export const MODEL_READ_KEY = /^canvas\.template\..*\.(?:prompt|text|shot\.\d+|line\.\d+)$/;

/**
 * An e-mail address, a web address or a path of our own (/studio/{slug}):
 * written as the user types or reads it in the address bar, so it is the same
 * in every language.
 */
const ADDRESS = /(?:^|(?<=[\s(\uFF08\u200E]))\/[a-z][\w\-./{}…]*|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)*\.(?:com|ai|io|net|org)(?:\/[\w\-./{}]*)?/g;

/** Chinese writes these half-width marks full-width beside its script, a space between them or not. */
const CHINESE_MARKS = { name: "Chinese", mark: /[\u4e00-\u9fff]\s*([,?!:;()]|\.{3})|([,?!:;()])\s*[\u4e00-\u9fff]/ };

/**
 * Per CJK language, its script and the half-width marks it writes full-width
 * when they sit beside that script, a space between them or not. Korean
 * writes Latin punctuation except the ellipsis.
 */
const HALF_WIDTH_MARKS: Record<string, { name: string; mark: RegExp }> = {
  "zh-CN": CHINESE_MARKS,
  "zh-TW": CHINESE_MARKS,
  ja: { name: "Japanese", mark: /[\u3040-\u30ff\u4e00-\u9fff]\s*([()]|\.{3})|([()])\s*[\u3040-\u30ff\u4e00-\u9fff]/ },
  ko: { name: "Korean", mark: /[\uac00-\ud7a3]\s*(\.{3})/ },
};

/** A single em dash; Chinese and Japanese write the dash doubled (——). */
const SINGLE_EM_DASH = /(?<!—)—(?!—)/;

/** A doubled dash with a space beside it in the message as written; Chinese and Japanese set it tight. */
const SPACED_DOUBLE_DASH = /\s——|——\s/;

/** A range mark between two numbers or values. */
const RANGE = /[\d}]\s*([–~\uFF5E\u301C-])\s*[\d{]/g;

/** The range mark each language writes: Chinese an en dash, Japanese U+301C, the form its catalogs use, and Korean "~". */
const RANGE_MARK: Record<string, string> = { "zh-CN": "–", "zh-TW": "–", ja: "\u301C", ko: "~" };

/** Japanese words written with a Latin letter or digit as part of the word: song sections and the four-panel comic. */
const FUSED_JAPANESE_WORD = /[A-D]\u30E1\u30ED|4\u30B3\u30DE/g;

/** A template prompt's reference mark, which quotes an input's or node's on-screen name as written. */
const REFERENCE_MARK = /\[\u{1F4CE}[^\]]*\]/gu;

/** A Latin letter standing alone in a prompt: a glyph or a label the prompt quotes (dark: X # M), spaced as written. */
const LONE_LETTER = /(?<![A-Za-z0-9])[A-Za-z](?![A-Za-z0-9])/g;

/** A half-width letter or digit set tight against kana or kanji (the middle dot is a mark, not kana), either way round. */
const TIGHT_HALF_WIDTH = /[A-Za-z0-9][\u3040-\u309f\u30a1-\u30fa\u30fc-\u30ff\u4e00-\u9fff]|[\u3040-\u309f\u30a1-\u30fa\u30fc-\u30ff\u4e00-\u9fff][A-Za-z0-9]/;

/** A half-width letter or digit spaced from kana or kanji, either way round. */
const SPACED_HALF_WIDTH = /[A-Za-z0-9][ \t]+[\u3040-\u309f\u30a1-\u30fa\u30fc-\u30ff\u4e00-\u9fff]|[\u3040-\u309f\u30a1-\u30fa\u30fc-\u30ff\u4e00-\u9fff][ \t]+[A-Za-z0-9]/;

/** A template prompt's note to the user, which canvas-proposal parses by its half-width parentheses. */
export const PROMPT_NOTE = /\(💡[^)]*\)/gu;

/**
 * The keys that name a glossary term: a synonym inside one of these names is
 * that name, not a second one. A Space type's description is a sentence and
 * is read like any other.
 */
const GLOSSARY_KEY = /^(?:glossary|role)\.|^spaces\.kind\.(?:canvas|document|timeline|threeD|webAnimation)$/;

/** A word in any script, accents included. */
const ANY_WORD = /[\p{L}\p{M}\p{N}]+/gu;

/** A run of Latin letters and digits, joined by the marks that keep a technical word whole (v3.0, Es-MX). */
const WORD = /[A-Za-z0-9]+(?:[.'’-][A-Za-z0-9]+)*/g;

/**
 * The text the user sees in parsed ICU: literals and the branches of select
 * and plural, without argument names, case names or tag names.
 * @param elements - The parsed message.
 * @returns The visible text pieces, in order.
 */
function visibleText(elements: readonly MessageFormatElement[]): string[] {
  return elements.flatMap((element): string[] => {
    if (element.type === TYPE.literal) return [element.value];
    if (element.type === TYPE.select || element.type === TYPE.plural) {
      return Object.values(element.options).flatMap((option) => visibleText(option.value));
    }
    if (element.type === TYPE.tag) return visibleText(element.children);
    return [];
  });
}

/**
 * Simple placeholders the catalogs fill with a number. A placeholder with
 * another name (a person, a tool, a date written out) may be Japanese, so it
 * is not held to half-width spacing.
 */
const NUMBER_ARGUMENT = new Set([
  "actual", "added", "amount", "available", "bytes", "cap", "cols", "consumed", "count", "credits", "cuts", "days", "debt", "duration",
  "fps", "frames", "height", "held", "hours", "index", "length", "limit", "m", "max", "min", "minutes", "n", "number", "owed", "percent",
  "received", "repaid", "required", "rows", "s", "scenes", "seconds", "segments", "shortest", "shot", "shots", "size", "spent", "total",
  "used", "width", "before", "after",
]);

/**
 * A message as the user sees it with every number shown as a digit, so a
 * numeric placeholder sits where its number will; any other placeholder is
 * left out.
 * @param elements - The parsed message.
 * @returns The text, each number a "0".
 */
function asDigits(elements: readonly MessageFormatElement[]): string {
  return elements.map((element): string => {
    if (element.type === TYPE.literal) return element.value;
    if (element.type === TYPE.select || element.type === TYPE.plural) {
      const branch = element.options.other ?? Object.values(element.options)[0];
      return branch === undefined ? "" : asDigits(branch.value);
    }
    if (element.type === TYPE.tag) return asDigits(element.children);
    if (element.type === TYPE.number || element.type === TYPE.pound) return "0";
    if (element.type === TYPE.argument) return NUMBER_ARGUMENT.has(element.value) ? "0" : "\u0000";
    return "";
  }).join("");
}

/**
 * Japanese screen text spaces half-width letters and digits from kana and
 * kanji (Microsoft Japanese style guide 4.1.11); prompt text sets them tight
 * (JTF style guide 3.1), less its reference marks, which quote a screen name, and lone letters, which quote a glyph; a prompt's note to the user is screen text. Marks such as U+3002, U+3001, corner brackets and the degree sign are not kana or kanji,
 * so the exceptions both guides list need no rule of their own.
 * @param file - The catalog.
 * @param key - The message key.
 * @param value - The message as written.
 * @param prompt - Whether the message is prompt text.
 * @returns At most one finding.
 */
function japaneseSpacing(file: string, key: string, value: string, prompt: boolean): Finding[] {
  if (!prompt) return screenSpacing(file, key, value, value);
  const found = (value.match(PROMPT_NOTE) ?? []).flatMap((note) => screenSpacing(file, key, note, value));
  const body = value.replace(PROMPT_NOTE, "\u0000").replace(REFERENCE_MARK, "\u0000").replace(LONE_LETTER, "\u0000");
  const spaced = SPACED_HALF_WIDTH.exec(body);
  if (spaced) found.push({ file, message: `${key} spaces "${spaced[0]}": prompt text sets half-width characters tight against Japanese script. Found: ${value}` });
  return found;
}

/**
 * Screen text's half-width spacing, for a screen message or a prompt's note
 * to the user.
 * @param file - The catalog.
 * @param key - The message key.
 * @param text - The text to read.
 * @param value - The whole message, for the report.
 * @returns At most one finding.
 */
function screenSpacing(file: string, key: string, text: string, value: string): Finding[] {
  let shown: string;
  try {
    shown = asDigits(parse(text));
  } catch {
    shown = text.replace(/\{([A-Za-z_]\w*)\}/g, (_, name: string) => (NUMBER_ARGUMENT.has(name) ? "0" : "\u0000"));
  }
  const tight = TIGHT_HALF_WIDTH.exec(shown.replace(FUSED_JAPANESE_WORD, "\u0000"));
  return tight ? [{ file, message: `${key} sets "${tight[0]}" tight: screen text puts a half-width space between half-width characters and Japanese script. Found: ${value}` }] : [];
}

/**
 * The punctuation forms a CJK catalog writes its own way: full-width marks,
 * the doubled dash and the wave-dash range.
 * @param file - The catalog.
 * @param language - Its language.
 * @param key - The message key.
 * @param value - The message.
 * @param shown - The message as the user sees it.
 * @param prompt - Whether the message is prompt text (a template prompt or a style paragraph).
 * @returns One finding per form written the English way.
 */
function punctuation(file: string, language: string, key: string, value: string, shown: string, prompt: boolean): Finding[] {
  const found: Finding[] = [];
  if (language === "ja") found.push(...japaneseSpacing(file, key, value, prompt));
  const marks = HALF_WIDTH_MARKS[language];
  const mark = marks?.mark.exec(shown);
  if (marks && mark) found.push({ file, message: `${key} reads "${mark[1] || mark[2]}" beside ${marks.name} text: write its full-width form. Found: ${value}` });
  if (language.startsWith("zh") || language === "ja") {
    if (SINGLE_EM_DASH.test(shown)) found.push({ file, message: `${key} reads a single "—": write it doubled as "——". Found: ${value}` });
    if (SPACED_DOUBLE_DASH.test(value)) found.push({ file, message: `${key} reads "——" with a space beside it: write it with no space. Found: ${value}` });
  }
  if (language === "ko" && value.includes("——")) found.push({ file, message: `${key} reads "——": Korean writes one dash, " — ". Found: ${value}` });
  if (language === "ko" && /\S—|—\S/.test(value.replaceAll("——", " "))) found.push({ file, message: `${key} reads "—" with no space beside it: Korean writes " — ". Found: ${value}` });
  const wave = RANGE_MARK[language];
  const range = wave === undefined ? undefined : [...value.matchAll(RANGE)].find((match) => match[1] !== wave);
  if (range) found.push({ file, message: `${key} reads "${range[1]}" between two values: write "${wave}". Found: ${value}` });
  return found;
}

/**
 * The text of a message the user sees. A message that is not valid ICU (a
 * template prompt with `{✏️ …}` blanks) is read as plain text, less its
 * simple placeholders and tags.
 * @param message - The catalog value.
 * @returns The visible text.
 */
export function readable(message: string): string {
  try {
    return visibleText(parse(message)).join(" ");
  } catch {
    return message.replace(/\{[A-Za-z_]\w*\}/g, " ").replace(/<\/?[A-Za-z][\w-]*\s*\/?>/g, " ");
  }
}

/**
 * Whether an English word may stay in a catalog.
 * @param word - The word.
 * @param own - The words this language keeps, in lower case.
 * @returns True for a kept word, a single letter or a word with a digit.
 */
function kept(word: string, own: ReadonlySet<string>): boolean {
  return word.length === 1 || /\d/.test(word) || KEPT_ENGLISH_WORDS.has(word) || own.has(word.toLowerCase());
}

/**
 * The part of a message that should be in the catalog's language: what the
 * user sees, less addresses, kept phrases and a prompt's text for the model.
 * @param shown - The message as the user sees it.
 * @param modelRead - Whether the model reads the message.
 * @returns The text to look for English in.
 */
function translatable(shown: string, modelRead: boolean): string {
  let text = shown.replace(ADDRESS, " ");
  for (const phrase of KEPT_ENGLISH_PHRASES) text = text.split(phrase).join(" ");
  return modelRead ? text.replace(/\[[^\]]*\]/g, " ").replace(/\b[A-Z][A-Z-]*[A-Z]\b/g, " ") : text;
}

/**
 * English left in a language written in Latin letters, where a word's
 * letters do not tell: a text the same as its English, or a word of it.
 * @param text - The translation, as {@link translatable} leaves it.
 * @param english - The English of the same key, likewise.
 * @param own - The words this language keeps, in lower case.
 * @returns What each finding says of the message.
 */
function leftoverWords(text: string, english: string, own: ReadonlySet<string>): string[] {
  const words = (text.match(ANY_WORD) ?? []).filter((word) => !kept(word, own));
  if (text === english) {
    return words.some((word) => word !== word.toUpperCase()) ? ["is identical to the English: translate it, or keep its words for this language"] : [];
  }
  const source = new Set((english.match(ANY_WORD) ?? []).map((word) => word.toLowerCase()));
  return words
    .filter((word) => word.length >= 3 && source.has(word.toLowerCase()))
    .map((word) => `reads "${word}": write it in the catalog's language, or keep the word for this language`);
}

/**
 * English left in a language of another script: any word in Latin letters.
 * @param text - The translation, as {@link translatable} leaves it.
 * @param own - The words this language keeps, in lower case.
 * @returns What each finding says of the message.
 */
function latinWords(text: string, own: ReadonlySet<string>): string[] {
  return (text.match(WORD) ?? [])
    .filter((word) => /[A-Za-z]/.test(word) && !kept(word, own))
    .map((word) => `reads "${word}": write it in the catalog's language`);
}

/**
 * The words a language keeps that none of its texts uses.
 * @param language - The language.
 * @param used - Every word its catalogs hold, in lower case.
 * @returns One finding per word.
 */
function unusedWords(language: string, used: ReadonlySet<string>): Finding[] {
  return [...(KEPT_SAME_WORDS[language] ?? [])]
    .filter((word) => !used.has(word.toLowerCase()))
    .map((word) => ({ file: WORD_LISTS, message: `"${word}" is kept for ${language}, which no text of that language uses: drop it.` }));
}

/**
 * A translated catalog reads in its own language (inner#2384): an English
 * word in it is reported unless it is a kept word, and so is a second name
 * for a term the glossary names once. In a language written in Latin letters
 * a word counts as English when the key's English has it (inner#2466). Its
 * punctuation, letters and plural branches are the language's own.
 */
export const translatedCatalogReadsInItsLanguage = {
  name: "translated-catalog-reads-in-its-language",
  description: "A non-English catalog reads in its own language",
  run(context: CheckContext): Finding[] {
    const catalogs = context.files((path) => TRANSLATED_CATALOG.test(path), "non-English locale catalogs");
    const findings: Finding[] = [];
    const wordsUsed = new Map<string, Set<string>>();
    for (const catalog of catalogs) {
      const language = TRANSLATED_CATALOG.exec(catalog)?.[1] ?? "";
      const synonyms = GLOSSARY_SYNONYMS.get(language) ?? new Map<string, string>();
      const own = new Set([...(KEPT_SAME_WORDS[language] ?? [])].map((word) => word.toLowerCase()));
      const used = wordsUsed.get(language) ?? new Set<string>();
      wordsUsed.set(language, used);
      const family = /^locales\/([a-z-]+\/)?/.exec(catalog)?.[1] ?? "";
      const english = scriptOf(language) === "Latn" ? englishOf(context, family) : null;
      const strings = Object.entries(flatten(JSON.parse(context.read(catalog)) as unknown));
      const glossaryNames = strings.filter(([key]) => GLOSSARY_KEY.test(key)).map(([, name]) => name);
      for (const [key, value] of strings) {
        const shown = readable(value);
        const styleText = STYLE_CATALOG.test(catalog) && !SHOWN_STYLE_KEY.test(key);
        const modelRead = MODEL_READ_KEY.test(key);
        const promptText = modelRead || styleText || ROLE_CATALOG.test(catalog);
        findings.push(...punctuation(catalog, language, key, value, shown.replace(PROMPT_NOTE, " "), promptText));
        const faults = [...punctuationOf(language, value), ...neighbourLetters(language, shown), ...pluralGaps(language, value)];
        findings.push(...faults.map((fault) => ({ file: catalog, message: `${key} ${fault}. Found: ${value}` })));
        if (styleText) continue;
        const text = translatable(shown, modelRead);
        for (const word of text.match(ANY_WORD) ?? []) used.add(word.toLowerCase());
        const source = family === "model-catalog/" && key.startsWith("values.") ? key.slice("values.".length) : english?.[key];
        const leftovers = english === null ? latinWords(text, own) : leftoverWords(text, translatable(readable(source ?? ""), modelRead), own);
        findings.push(...leftovers.map((leftover) => ({ file: catalog, message: `${key} ${leftover}. Found: ${value}` })));
        const unnamed = glossaryNames.reduce((rest, name) => rest.split(name).join(" "), value);
        for (const [synonym, name] of synonyms) {
          if (unnamed.includes(synonym)) findings.push({ file: catalog, message: `${key} reads "${synonym}" where the glossary says "${name}": one term has one name. Found: ${value}` });
        }
      }
    }
    for (const [language, used] of wordsUsed) findings.push(...unusedWords(language, used));
    return findings;
  },
} satisfies Check;
