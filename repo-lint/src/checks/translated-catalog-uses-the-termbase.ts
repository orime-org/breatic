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
 * One concept. It applies to a key whose English matches `en`, or to the keys
 * it lists when English cannot tell its sense from another, less `except`.
 */
interface Entry {
  readonly id: string;
  readonly en?: string | null;
  readonly keys?: readonly string[] | null;
  readonly except?: readonly string[];
  readonly approved: Words<string>;
  readonly forbidden: Words<readonly string[]>;
  readonly compounds?: Words<readonly string[]>;
}

/** An entry with its English pattern compiled. */
interface Concept {
  readonly entry: Entry;
  readonly pattern: RegExp | null;
  readonly keys: ReadonlySet<string>;
  readonly except: ReadonlySet<string>;
}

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
 * Whether a concept applies to a key.
 * @param concept - The concept.
 * @param id - The key with its family prefix.
 * @param english - The key's English, placeholders taken out.
 * @returns True when it applies.
 */
function applies(concept: Concept, id: string, english: string): boolean {
  if (concept.except.has(id)) return false;
  return concept.keys.size > 0 ? concept.keys.has(id) : concept.pattern?.test(english) === true;
}

/**
 * A translated catalog names each concept with the termbase's word for it
 * (inner#2384): where a key's English names a concept, the translation may
 * not use a word the termbase forbids for that concept, once the approved
 * words of every concept on that key and the concept's listed compounds are
 * taken out. Template prompts, style paragraphs and Agent role templates are
 * prompt text and are not read.
 */
export const translatedCatalogUsesTheTermbase = {
  name: "translated-catalog-uses-the-termbase",
  description: "A translated catalog names each concept with the termbase's word",
  run(context: CheckContext): Finding[] {
    const concepts: Concept[] = (JSON.parse(context.read(TERMBASE)) as Entry[]).map((entry) => ({
      entry,
      pattern: entry.en ? new RegExp(entry.en, "i") : null,
      keys: new Set(entry.keys ?? []),
      except: new Set(entry.except ?? []),
    }));
    const findings: Finding[] = [];
    const englishByFamily = new Map<string, Record<string, string>>();
    for (const catalog of context.files((path) => TRANSLATED_CATALOG.test(path), "non-English locale catalogs")) {
      const language = TRANSLATED_CATALOG.exec(catalog)?.[1] ?? "";
      const family = /^locales\/([a-z-]+\/)?/.exec(catalog)?.[1] ?? "";
      const english = englishByFamily.get(family) ?? englishOf(context, family);
      englishByFamily.set(family, english);
      const prefix = family === "" ? "" : `${family.slice(0, -1)}:`;
      for (const [key, value] of Object.entries(flatten(JSON.parse(context.read(catalog)) as unknown))) {
        if (MODEL_READ_KEY.test(key) || ROLE_CATALOG.test(catalog) || (STYLE_CATALOG.test(catalog) && !SHOWN_STYLE_KEY.test(key))) continue;
        const source = family === "model-catalog/" && key.startsWith("values.") ? key.slice("values.".length) : english[key];
        if (source === undefined) continue;
        const id = `${prefix}${key}`;
        const sourceText = readable(source);
        const named = concepts.filter((concept) => applies(concept, id, sourceText));
        if (named.length === 0) continue;
        const approved = named.map((concept) => concept.entry.approved[language]).filter((word): word is string => Boolean(word));
        const shown = readable(value);
        for (const { entry } of named) {
          const kept = [...approved, ...(entry.compounds?.[language] ?? [])].sort((a, b) => b.length - a.length);
          const rest = kept.reduce((text, word) => text.split(word).join("\u0000"), shown);
          const word = (entry.forbidden[language] ?? []).find((one) => rest.includes(one));
          if (word !== undefined) {
            findings.push({ file: catalog, message: `${id} reads "${word}" where the termbase says "${entry.approved[language] ?? ""}" (${entry.id}): write the termbase's word. Found: ${value}` });
          }
        }
      }
    }
    return findings;
  },
} satisfies Check;
