// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { parse as parseYaml } from "yaml";

import type { Check, CheckContext, Finding } from "#repo-lint/check";
import {
  flatten,
  MODEL_READ_KEY,
  readable,
  ROLE_CATALOG,
  SHOWN_STYLE_KEY,
  STYLE_CATALOG,
  TRANSLATED_CATALOG,
} from "#repo-lint/checks/translated-catalog-reads-in-its-language";

/** The termbase: one approved word per concept and language, and the words that concept may not take. */
const TERMBASE = "repo-lint/src/termbase.json";

/** The model YAML that holds the English of model descriptions, voices and switch hints. */
const MODEL_YAML = /^config\/models\/.+\/models\.yaml$/;

/** Per catalog language, a list of words. */
type Words<T> = Partial<Record<string, T>>;

/**
 * One concept: one sense of an English word. It applies to a key whose
 * English matches `en`, or, when `keys` is given, to those keys alone, less
 * `except`. Senses of one word share a `family`; within a family a key listed
 * by one sense belongs to that sense alone, and a key whose English matches
 * a listing sense's `en` must be listed somewhere in the family. A key the
 * concept applies to uses the approved word, one of its `accepted` forms
 * (inflections) or one of its `compounds`; another concept's approved word
 * that contains it does not count, unless the key names that concept too. `except` holds keys whose English is
 * another sense; `exceptIn` holds, per language, keys of this sense that
 * language renders without the word, which lifts only the missing-word
 * requirement there.
 */
interface Entry {
  readonly id: string;
  readonly family?: string;
  readonly en?: string | null;
  readonly keys?: readonly string[] | null;
  readonly except?: readonly string[];
  readonly exceptIn?: Words<readonly string[]>;
  readonly approved: Words<string>;
  readonly accepted?: Words<readonly string[]>;
  readonly forbidden: Words<readonly string[]>;
  readonly compounds?: Words<readonly string[]>;
}

/** An entry with its English pattern compiled. */
interface Concept {
  readonly entry: Entry;
  readonly family: string;
  readonly pattern: RegExp | null;
  readonly keys: ReadonlySet<string> | null;
  readonly except: ReadonlySet<string>;
  readonly exceptIn: Words<ReadonlySet<string>>;
}

/** A template prompt's note to the user, shown on screen and never sent to the model. */
const PROMPT_NOTE = /\(\u{1F4A1}[^)]*\)/gu;

/** The generation panel slots a template text tells the user to pick into, by their label keys. */
const SLOT_LABELS = ["firstFrame", "endFrame", "characterImage", "sourceVideo", "drivingVideo", "leftAudio", "rightAudio", "drivingAudio", "refAudio", "moodImage", "musicSong"].map((key) => `canvas.generatePanel.${key}`);

/** A template's on-screen name key: the template, a node or an input. */
const TEMPLATE_NAME = /^canvas\.template\.([^.]+)\..*\.name$/;

/**
 * The English the model catalog translates, keyed as the catalog keys it:
 * a value is its own English, and descriptions, voices and switch hints come
 * from the model YAML.
 * @param context - The repository.
 * @returns English by catalog key.
 */
function modelEnglish(context: CheckContext): Record<string, string> {
  const english: Record<string, string> = {};
  for (const file of context.files((path) => MODEL_YAML.test(path), "model YAML")) {
    const doc = parseYaml(context.read(file)) as { models?: unknown[]; voices?: unknown[] } | null;
    const voices = [...(doc?.voices ?? [])];
    for (const raw of doc?.models ?? []) {
      const model = raw as { name?: string; description?: string; voices?: unknown[]; params?: Record<string, { description?: string; switches_model?: boolean }> };
      if (model.name && model.description) english[`descriptions.${model.name}`] = model.description;
      voices.push(...(model.voices ?? []));
      for (const [param, spec] of Object.entries(model.params ?? {})) {
        if (model.name && spec.switches_model && spec.description) english[`switchHints.${model.name}.${param}`] = spec.description;
      }
    }
    for (const raw of voices) {
      const voice = raw as { id?: string; description?: string };
      if (voice.id && voice.description) english[`voices.${voice.id}`] = voice.description;
    }
  }
  return english;
}

/**
 * The English source of one catalog family.
 * @param context - The repository.
 * @param family - The family folder ("" for the root catalog).
 * @returns English by key.
 */
function englishOf(context: CheckContext, family: string): Record<string, string> {
  if (family === "model-catalog/") return modelEnglish(context);
  return flatten(JSON.parse(context.read(`locales/${family}en.json`)) as unknown);
}

/**
 * The termbase's own faults that need no catalog: a word an entry both
 * forbids and keeps as a compound.
 * @param concepts - The termbase.
 * @returns One finding per fault.
 */
function selfContradictions(concepts: readonly Concept[]): Finding[] {
  return concepts.flatMap(({ entry }) =>
    Object.entries(entry.forbidden).flatMap(([language, words]) =>
      (words ?? [])
        .filter((word) => entry.compounds?.[language]?.includes(word) === true)
        .map((word) => ({ file: TERMBASE, message: `${entry.id} forbids "${word}" and keeps it as a compound in ${language}: drop one.` })),
    ),
  );
}

/**
 * Checks catalogs against the termbase and the termbase against the catalogs.
 */
class TermbaseRun {
  readonly findings: Finding[] = [];
  private readonly claimed = new Map<string, Set<string>>();
  private readonly seen = new Set<string>();
  private readonly matched = new Set<string>();
  private readonly reported = new Set<string>();
  private readonly usedCompounds = new Set<string>();
  private readonly usedExceptions = new Set<string>();

  /**
   * Indexes what each word's senses claim and records the termbase's own contradictions: a key two senses of one word both list, and a word an entry both forbids and keeps.
   * @param concepts - The termbase.
   */
  constructor(private readonly concepts: readonly Concept[]) {
    const listedBy = new Map<string, string>();
    for (const concept of concepts) {
      const ids = this.claimed.get(concept.family) ?? new Set<string>();
      for (const id of [...(concept.keys ?? []), ...concept.except]) ids.add(id);
      this.claimed.set(concept.family, ids);
      for (const id of concept.keys ?? []) {
        const other = listedBy.get(`${concept.family}|${id}`);
        if (other !== undefined) this.findings.push({ file: TERMBASE, message: `${id} is listed by ${other} and ${concept.entry.id}, two senses of ${concept.family}: list it under one.` });
        listedBy.set(`${concept.family}|${id}`, concept.entry.id);
      }
    }
    for (const concept of concepts) {
      for (const id of concept.except) {
        const other = listedBy.get(`${concept.family}|${id}`);
        if (other !== undefined) this.findings.push({ file: TERMBASE, message: `${id} is listed by ${other} and excepted by ${concept.entry.id}, two senses of ${concept.family}: keep one.` });
      }
    }
    this.findings.push(...selfContradictions(concepts));
  }

  /**
   * Whether a concept applies to a key.
   * @param concept - The concept.
   * @param id - The key with its family prefix.
   * @param english - The key's English.
   * @returns True when it applies.
   */
  private applies(concept: Concept, id: string, english: string): boolean {
    if (concept.keys) return concept.keys.has(id);
    if (this.claimed.get(concept.family)?.has(id) === true) return false;
    return concept.pattern?.test(english) === true;
  }

  /**
   * Whether a text uses a concept's word: an accepted form or compound, or
   * the approved word outside any other concept's longer approved word.
   * @param shown - The translation as shown.
   * @param language - Its language.
   * @param own - The approved word.
   * @param forms - The accepted forms and compounds.
   * @param named - The approved words of the concepts the key names.
   * @returns True when the word is there.
   */
  private usesWord(shown: string, language: string, own: string, forms: readonly string[], named: readonly string[]): boolean {
    return forms.some((form) => shown.includes(form)) || this.withoutLongerWords(shown, language, own, [...forms, ...named]).includes(own);
  }

  /**
   * The text with the approved words that contain this one blanked out,
   * when they belong to concepts the key does not name, so another
   * concept's word does not pass for this one.
   * @param shown - The translation as shown.
   * @param language - Its language.
   * @param own - This concept's approved word.
   * @param keep - Words that stay: this concept's forms and the words of the concepts the key names.
   * @returns The text to look for the word in.
   */
  private withoutLongerWords(shown: string, language: string, own: string, keep: readonly string[]): string {
    const longer = [...new Set(this.concepts.map((concept) => concept.entry.approved[language] ?? ""))]
      .filter((word) => word !== own && word.includes(own) && !keep.includes(word))
      .sort((a, b) => b.length - a.length);
    return longer.reduce((text, word) => text.split(word).join("\u0000"), shown);
  }

  /**
   * Reads one translated text against the concepts its English names.
   * @param catalog - The catalog.
   * @param language - Its language.
   * @param id - The key with its family prefix.
   * @param source - The English.
   * @param value - The translation.
   */
  read(catalog: string, language: string, id: string, source: string, value: string): void {
    this.seen.add(id);
    const named = this.concepts.filter((concept) => this.applies(concept, id, source));
    for (const concept of named) this.matched.add(concept.entry.id);
    this.unclassified(id, source);
    const approved = named.map((concept) => concept.entry.approved[language]).filter((word): word is string => Boolean(word));
    const shown = readable(value);
    for (const { entry, exceptIn } of named) {
      const compounds = entry.compounds?.[language] ?? [];
      for (const compound of compounds) if (shown.includes(compound)) this.usedCompounds.add(`${entry.id}|${language}|${compound}`);
      const word = (entry.forbidden[language] ?? []).find((one) => {
        const kept = [...approved, ...compounds].filter((keep) => keep.includes(one)).sort((a, b) => b.length - a.length);
        return kept.reduce((text, keep) => text.split(keep).join("\u0000"), shown).includes(one);
      });
      const own = entry.approved[language];
      const missing = own !== undefined && own !== "" && !this.usesWord(shown, language, own, [...(entry.accepted?.[language] ?? []), ...compounds], approved);
      const excepted = exceptIn[language]?.has(id) === true;
      if (missing && excepted) this.usedExceptions.add(`${entry.id}|${language}|${id}`);
      if (word !== undefined) {
        this.findings.push({ file: catalog, message: `${id} reads "${word}" where the termbase says "${own ?? ""}" (${entry.id}): write the termbase's word. Found: ${value}` });
      } else if (missing && !excepted) {
        this.findings.push({ file: catalog, message: `${id} names ${entry.id} without "${own}": write the termbase's word, list the inflected form in accepted, or except the key. Found: ${value}` });
      }
    }
  }

  /**
   * Reports a key whose English matches a listing sense of a word that no
   * sense of that word lists or excepts, or claims by its own pattern.
   * @param id - The key.
   * @param english - Its English.
   */
  private unclassified(id: string, english: string): void {
    for (const concept of this.concepts) {
      if (!concept.keys || concept.pattern?.test(english) !== true || this.claimed.get(concept.family)?.has(id) === true) continue;
      const claimedByPattern = this.concepts.some((other) => other.family === concept.family && !other.keys && this.applies(other, id, english));
      const key = `${id}|${concept.family}`;
      if (!claimedByPattern && !this.reported.has(key)) {
        this.reported.add(key);
        this.findings.push({ file: TERMBASE, message: `${id} is unclassified for ${concept.family}: list it in one of its entries' keys or except.` });
      }
    }
  }

  /**
   * Reports listed keys that are no screen text, patterns that match none,
   * compounds no text uses and per-language exceptions that never take
   * effect.
   */
  finish(): void {
    for (const { entry, keys, except, exceptIn } of this.concepts) {
      for (const id of [...(keys ?? []), ...except, ...Object.values(exceptIn).flatMap((ids) => [...(ids ?? [])])]) {
        if (!this.seen.has(id)) this.findings.push({ file: TERMBASE, message: `${entry.id} lists "${id}", which is no screen text key: fix or drop it.` });
      }
      for (const [language, ids] of Object.entries(exceptIn)) {
        for (const id of ids ?? []) {
          if (!this.usedExceptions.has(`${entry.id}|${language}|${id}`)) this.findings.push({ file: TERMBASE, message: `${entry.id} excepts "${id}" in ${language}, which never takes effect: drop it.` });
        }
      }
      if (!keys && !this.matched.has(entry.id)) this.findings.push({ file: TERMBASE, message: `${entry.id} matches no screen text: fix its English pattern.` });
      for (const [language, words] of Object.entries(entry.compounds ?? {})) {
        for (const word of words ?? []) {
          if (!this.usedCompounds.has(`${entry.id}|${language}|${word}`)) this.findings.push({ file: TERMBASE, message: `${entry.id} keeps "${word}" in ${language}, which no text it applies to uses: drop it.` });
        }
      }
    }
  }
}

/**
 * A prompt's notes to the user name nodes by their screen names: for each
 * node or input of the template whose English name the English note gives
 * (a name given only inside a longer name does not count), the translated
 * note gives its translated name.
 * @param catalog - The catalog.
 * @param id - The prompt key.
 * @param englishNote - The English notes.
 * @param note - The translated notes.
 * @param names - The template's names, English to translated.
 * @returns One finding per name the note no longer gives.
 */
function noteNames(catalog: string, id: string, englishNote: string, note: string, names: ReadonlyMap<string, string>): Finding[] {
  let rest = englishNote;
  const given: [string, string][] = [];
  for (const [english, translated] of [...names].sort(([a], [b]) => b.length - a.length)) {
    if (!rest.includes(english)) continue;
    rest = rest.split(english).join("\u0000");
    given.push([english, translated]);
  }
  return given
    .filter(([, translated]) => !note.includes(translated))
    .map(([english, translated]) => ({ file: catalog, message: `${id}#note does not name "${translated}", the screen name of "${english}": write the name the screen shows. Found: ${note}` }));
}

/**
 * A template text that tells the user which generation panel slot to pick
 * into ("pick it into the Left audio slot") gives the slot's label as the
 * panel shows it.
 * @param catalog - The catalog.
 * @param id - The key (a prompt's notes end in `#note`).
 * @param english - The English text.
 * @param value - The translated text.
 * @param slots - The panel's slot labels, English to translated.
 * @returns One finding per slot label the text no longer gives.
 */
function slotNames(catalog: string, id: string, english: string, value: string, slots: ReadonlyMap<string, string>): Finding[] {
  return [...slots]
    .filter(([label, translated]) => new RegExp(`\\binto (?:the |its |each )?${label}\\b|\\b${label} slot\\b`).test(english) && !value.includes(translated))
    .map(([label, translated]) => ({ file: catalog, message: `${id} does not name "${translated}", the panel's name for "${label}": write the label the panel shows. Found: ${value}` }));
}

/**
 * A translated catalog names each concept with the termbase's word for it
 * (inner#2384): where a key's English names a concept, the translation may
 * not use a word the termbase forbids for that concept, once the words that
 * contain it and are approved or kept as compounds are taken out, and uses the
 * approved word, an accepted form of it or a compound. A prompt's note to the
 * user is read as screen text and gives the template's screen names; a
 * template text gives the panel's slot labels; the rest of the prompt text
 * (template prompts, style paragraphs, Agent role templates) is not read. The
 * termbase is checked against the catalogs: its listed keys exist, its
 * patterns match, its compounds are used and a key belongs to one sense of a
 * word.
 */
export const translatedCatalogUsesTheTermbase = {
  name: "translated-catalog-uses-the-termbase",
  description: "A translated catalog names each concept with the termbase's word",
  run(context: CheckContext): Finding[] {
    const concepts: Concept[] = (JSON.parse(context.read(TERMBASE)) as Entry[]).map((entry) => ({
      entry,
      family: entry.family ?? entry.id,
      pattern: entry.en ? new RegExp(entry.en, "i") : null,
      keys: entry.keys ? new Set(entry.keys) : null,
      except: new Set(entry.except ?? []),
      exceptIn: Object.fromEntries(Object.entries(entry.exceptIn ?? {}).map(([language, ids]) => [language, new Set(ids ?? [])])),
    }));
    const run = new TermbaseRun(concepts);
    const englishByFamily = new Map<string, Record<string, string>>();
    for (const catalog of context.files((path) => TRANSLATED_CATALOG.test(path), "non-English locale catalogs")) {
      if (ROLE_CATALOG.test(catalog)) continue;
      const language = TRANSLATED_CATALOG.exec(catalog)?.[1] ?? "";
      const family = /^locales\/([a-z-]+\/)?/.exec(catalog)?.[1] ?? "";
      const english = englishByFamily.get(family) ?? englishOf(context, family);
      englishByFamily.set(family, english);
      const prefix = family === "" ? "" : `${family.slice(0, -1)}:`;
      const values = flatten(JSON.parse(context.read(catalog)) as unknown);
      const names = new Map<string, Map<string, string>>();
      const slots = new Map(SLOT_LABELS.flatMap((key) => (english[key] !== undefined && values[key] !== undefined ? [[english[key], values[key]] as const] : [])));
      for (const [key, value] of Object.entries(values)) {
        const template = TEMPLATE_NAME.exec(key)?.[1];
        const source = english[key];
        if (template === undefined || source === undefined) continue;
        names.set(template, (names.get(template) ?? new Map<string, string>()).set(source, value));
      }
      for (const [key, value] of Object.entries(values)) {
        if (STYLE_CATALOG.test(catalog) && !SHOWN_STYLE_KEY.test(key)) continue;
        const source = family === "model-catalog/" && key.startsWith("values.") ? key.slice("values.".length) : english[key];
        if (source === undefined) continue;
        const id = `${prefix}${key}`;
        if (!MODEL_READ_KEY.test(key)) {
          run.read(catalog, language, id, source, value);
          if (key.startsWith("canvas.template.")) run.findings.push(...slotNames(catalog, id, source, value, slots));
          continue;
        }
        const englishNote = (source.match(PROMPT_NOTE) ?? []).join(" ");
        const note = (value.match(PROMPT_NOTE) ?? []).join(" ");
        if (englishNote === "" || note === "") continue;
        run.read(catalog, language, `${id}#note`, englishNote, note);
        run.findings.push(...slotNames(catalog, `${id}#note`, englishNote, note, slots));
        run.findings.push(...noteNames(catalog, id, englishNote, note, names.get(key.split(".")[2] ?? "") ?? new Map<string, string>()));
      }
    }
    run.finish();
    return run.findings;
  },
} satisfies Check;
