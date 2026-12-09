// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A generation model's usage notes, taken from its maker's own documentation
 * (inner#2040): what it does well, what it cannot do, what each place it takes
 * material is to it, and what its prompt can point at. The agent reads them
 * before it picks a model or writes a prompt. How a prompt names material, how
 * shot lines are written and which camera commands a model reads are not
 * notes: `mentions`, `into_prompt` and `camera_commands` carry those.
 */

import { getFullModelConfig, MODALITIES } from "@domain/model-catalog/model-catalog.js";

/** A model's usage notes as the yaml declares them. */
export interface ModelUsage {
  /** What its documentation says it does well. */
  strengths: string;
  /** What its documentation says it cannot do or does not support. */
  limits: string;
  /** Per place it takes material (a `canvas` or `pool` param), what that material is to the model. */
  inputs: Record<string, string>;
  /** What its prompt can point at, and its language and length. */
  prompt: string;
  /** The documentation the notes were taken from, as https addresses. */
  sources: string[];
}

/** The part of a catalog entry this check reads. */
interface UsageCandidate {
  /** Model name as authored in yaml, named in the error. */
  name: string;
  /** The model's params; a `canvas` or `pool` one is a place it takes material. */
  params?: Record<string, { fill?: string }>;
  /** What the model declares as its notes, unchecked. */
  usage?: unknown;
}

/** The text fields every set of notes fills. */
const TEXT_FIELDS = ["strengths", "limits", "prompt"] as const;

/**
 * Whether a value is a string with words in it.
 * @param value - The value.
 * @returns True when it is.
 */
function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * The places a model takes material.
 * @param model - The model.
 * @returns Its `canvas` and `pool` param names.
 */
function slotsOf(model: UsageCandidate): string[] {
  return Object.entries(model.params ?? {})
    .filter(([, spec]) => spec.fill === "canvas" || spec.fill === "pool")
    .map(([name]) => name);
}

/**
 * Why one model's notes are wrong, or null when they are right.
 * @param model - The model.
 * @returns The reason.
 */
function wrongWith(model: UsageCandidate): string | null {
  if (model.usage === undefined || model.usage === null || typeof model.usage !== "object") {
    return "declares no usage notes";
  }
  const usage = model.usage as Record<string, unknown>;
  for (const field of TEXT_FIELDS) {
    if (!filled(usage[field])) return `declares usage with no ${field}`;
  }
  const inputs = (usage.inputs ?? {}) as Record<string, unknown>;
  if (typeof inputs !== "object" || Array.isArray(inputs)) return "declares usage inputs that are not a map";
  const slots = slotsOf(model);
  for (const slot of slots) {
    if (!filled(inputs[slot])) return `declares usage inputs without '${slot}', a place it takes material`;
  }
  for (const named of Object.keys(inputs)) {
    if (!slots.includes(named)) return `declares usage inputs for '${named}', which is not a place it takes material`;
  }
  const sources = usage.sources;
  if (!Array.isArray(sources) || sources.length === 0) return "declares usage with no sources";
  for (const source of sources) {
    if (typeof source !== "string" || !/^https:\/\/\S+$/.test(source)) {
      return `declares usage sources with '${String(source)}', which is not an https address`;
    }
  }
  return null;
}

/**
 * Assert that every model in one modality declares complete usage notes:
 * strengths, limits and prompt in words, one meaning for each place it takes
 * material and none for a place it has not, and at least one https source.
 * @param modality - The modality being loaded, named in the error.
 * @param models - The models parsed out of that modality's yaml files.
 * @throws {Error} when a model's notes are missing or incomplete.
 */
export function assertUsageDeclared(modality: string, models: readonly UsageCandidate[]): void {
  for (const model of models) {
    const wrong = wrongWith(model);
    if (wrong !== null) throw new Error(`config/models/${modality}: ${model.name} ${wrong}`);
  }
}

/**
 * A model's usage notes, by name across every modality.
 * @param name - The model name.
 * @returns Its notes, or undefined when the catalog has no such model.
 */
export function modelUsage(name: string): ModelUsage | undefined {
  for (const modality of MODALITIES) {
    const found = getFullModelConfig(modality).models.find((model) => model.name === name);
    if (found !== undefined) return found.usage;
  }
  return undefined;
}
