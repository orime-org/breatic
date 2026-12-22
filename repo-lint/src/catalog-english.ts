// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The strings of a catalog, and the English each family of catalogs translates. */

import { parse as parseYaml } from "yaml";

import type { CheckContext } from "#repo-lint/check";

/** The model YAML that holds the English of model descriptions, voices and switch hints. */
const MODEL_YAML = /^config\/models\/.+\/models\.yaml$/;

/**
 * Reads every leaf string in a catalog, keyed by its dotted path.
 * @param value - A parsed catalog or one of its subtrees.
 * @param prefix - The dotted path so far.
 * @param out - Where the leaves go.
 * @returns Every leaf, keyed by dotted path.
 */
export function flatten(value: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (typeof value === "string") out[prefix] = value;
  else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix === "" ? key : `${prefix}.${key}`, out);
  }
  return out;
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
export function englishOf(context: CheckContext, family: string): Record<string, string> {
  if (family === "model-catalog/") return modelEnglish(context);
  return flatten(JSON.parse(context.read(`locales/${family}en.json`)) as unknown);
}
