// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";
import type { MessageFormatElement } from "@formatjs/icu-messageformat-parser";

import type { Check, CheckContext, Finding } from "#repo-lint/check";
import { GLOSSARY_SYNONYMS, KEPT_ENGLISH_PHRASES, KEPT_ENGLISH_WORDS } from "#repo-lint/product-noun-denylist";

/** A non-English catalog of any family; the capture is its language. */
const TRANSLATED_CATALOG = /^locales\/(?:(?:agent-roles|model-catalog|template-styles)\/)?(zh-CN|zh-TW|ja|ko)\.json$/;

/**
 * The style catalogs. Only what a menu shows (a style's name, a category's
 * name) is read for English; every part is read for punctuation, because
 * picking a style writes its parts into the prompt box.
 */
const STYLE_CATALOG = /^locales\/template-styles\//;
const SHOWN_STYLE_KEY = /(\.name|\.category\.[^.]+)$/;

/**
 * A template's text that the model reads. In it, English in square brackets
 * (a camera move, a lyric section) and upper-case labels the picture draws
 * are written for the model, so they stay English.
 */
const MODEL_READ_KEY = /^canvas\.template\..*\.(prompt|text)$/;

/**
 * An e-mail address, a web address or a path of our own (/studio/{slug}):
 * written as the user types or reads it in the address bar, so it is the same
 * in every language.
 */
const ADDRESS = /(?:^|(?<=[\s(\uFF08]))\/[a-z][\w\-./{}…]*|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)*\.(?:com|ai|io|net|org)(?:\/[\w\-./{}]*)?/g;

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
const RANGE = /[\d}]\s*([–~\uFF5E\u301C])\s*[\d{]/g;

/** The range mark each language writes: Japanese U+301C, the form its catalogs use, and Korean "~". */
const RANGE_MARK: Record<string, string> = { ja: "\u301C", ko: "~" };

/** A template prompt's note to the user, which canvas-proposal parses by its half-width parentheses. */
const PROMPT_NOTE = /\(💡[^)]*\)/gu;

/**
 * The keys that name a glossary term: a synonym inside one of these names is
 * that name, not a second one. A Space type's description is a sentence and
 * is read like any other.
 */
const GLOSSARY_KEY = /^(?:glossary|role)\.|^spaces\.kind\.(?:canvas|document|timeline|threeD|webAnimation)$/;

/** A run of Latin letters and digits, joined by the marks that keep a technical word whole (v3.0, Es-MX). */
const WORD = /[A-Za-z0-9]+(?:[.'’-][A-Za-z0-9]+)*/g;

/**
 * Reads every leaf string in a catalog, keyed by its dotted path.
 * @param value - A parsed catalog or one of its subtrees.
 * @param prefix - The dotted path so far.
 * @param out - Where the leaves go.
 * @returns Every leaf, keyed by dotted path.
 */
function flatten(value: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (typeof value === "string") out[prefix] = value;
  else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix === "" ? key : `${prefix}.${key}`, out);
  }
  return out;
}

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
 * The punctuation forms a CJK catalog writes its own way: full-width marks,
 * the doubled dash and the wave-dash range.
 * @param file - The catalog.
 * @param language - Its language.
 * @param key - The message key.
 * @param value - The message.
 * @param shown - The message as the user sees it.
 * @returns One finding per form written the English way.
 */
function punctuation(file: string, language: string, key: string, value: string, shown: string): Finding[] {
  const found: Finding[] = [];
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
function readable(message: string): string {
  try {
    return visibleText(parse(message)).join(" ");
  } catch {
    return message.replace(/\{[A-Za-z_]\w*\}/g, " ").replace(/<\/?[A-Za-z][\w-]*\s*\/?>/g, " ");
  }
}

/**
 * Whether an English word may stay in a translated catalog.
 * @param word - The word.
 * @returns True for a kept word, a single letter or a word with a digit.
 */
function kept(word: string): boolean {
  return word.length === 1 || /\d/.test(word) || KEPT_ENGLISH_WORDS.has(word);
}

/**
 * A translated catalog reads in its own language (inner#2384): an English
 * word in it is reported unless it is a kept word, and so is a second name
 * for a term the glossary names once.
 */
export const translatedCatalogReadsInItsLanguage = {
  name: "translated-catalog-reads-in-its-language",
  description: "A non-English catalog reads in its own language",
  run(context: CheckContext): Finding[] {
    const catalogs = context.files((path) => TRANSLATED_CATALOG.test(path), "non-English locale catalogs");
    const findings: Finding[] = [];
    for (const catalog of catalogs) {
      const language = TRANSLATED_CATALOG.exec(catalog)?.[1] ?? "";
      const synonyms = GLOSSARY_SYNONYMS.get(language) ?? new Map<string, string>();
      const strings = Object.entries(flatten(JSON.parse(context.read(catalog)) as unknown));
      const glossaryNames = strings.filter(([key]) => GLOSSARY_KEY.test(key)).map(([, name]) => name);
      for (const [key, value] of strings) {
        const shown = readable(value);
        findings.push(...punctuation(catalog, language, key, value.replace(PROMPT_NOTE, " "), shown.replace(PROMPT_NOTE, " ")));
        if (STYLE_CATALOG.test(catalog) && !SHOWN_STYLE_KEY.test(key)) continue;
        const modelRead = MODEL_READ_KEY.test(key);
        let text = shown.replace(ADDRESS, " ");
        for (const phrase of KEPT_ENGLISH_PHRASES) text = text.split(phrase).join(" ");
        if (modelRead) text = text.replace(/\[[^\]]*\]/g, " ").replace(/\b[A-Z][A-Z-]*[A-Z]\b/g, " ");
        for (const word of text.match(WORD) ?? []) {
          if (/[A-Za-z]/.test(word) && !kept(word)) findings.push({ file: catalog, message: `${key} reads "${word}": write it in the catalog's language. Found: ${value}` });
        }
        const unnamed = glossaryNames.reduce((rest, name) => rest.split(name).join(" "), value);
        for (const [synonym, name] of synonyms) {
          if (unnamed.includes(synonym)) findings.push({ file: catalog, message: `${key} reads "${synonym}" where the glossary says "${name}": one term has one name. Found: ${value}` });
        }
      }
    }
    return findings;
  },
} satisfies Check;
