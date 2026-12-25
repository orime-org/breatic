// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { MediaBinding, ParamBinding } from "@provider/config/schema.js";
import type { MediaInput } from "@provider/media/runner.js";
import { dialogueTurns } from "@provider/pricing/dialogue.js";
import { isPresent, mentionsWritten } from "@provider/pricing/estimate.js";

/**
 * One pronunciation entry as `text/pronunciation`, or undefined when either half is missing.
 * @param entry - One entry; untrusted collaborative data.
 * @returns The pair.
 */
function pronunciationPair(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const { text, pronunciation } = entry as Record<string, unknown>;
  if (typeof text !== "string" || typeof pronunciation !== "string") return undefined;
  const [original, reading] = [text.trim(), pronunciation.trim()];
  return original !== "" && reading !== "" ? `${original}/${reading}` : undefined;
}

/**
 * A value converted as the binding asks.
 * @param value - The spelled value.
 * @param as - The conversion, if any.
 * @returns The converted value.
 */
function converted(value: unknown, as: ParamBinding["as"]): unknown {
  if (as === "string") return String(value);
  if (as === "number") return Number(value);
  if (as === "list") return [value];
  return value;
}

/**
 * One item of a list param with its sub-fields renamed, spelled and converted; sub-fields the binding does not name are left out.
 * @param item - One item; untrusted collaborative data.
 * @param fields - The binding's sub-field mapping.
 * @returns The item to send.
 */
function itemWritten(item: unknown, fields: NonNullable<ParamBinding["item_fields"]>): Record<string, unknown> {
  const source = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [sub, bound] of Object.entries(fields)) {
    const value = source[sub];
    if (value === null || value === undefined) continue;
    const spelled = typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? (bound.values?.[String(value)] ?? value) : value;
    out[bound.field] = converted(spelled, bound.as);
  }
  return out;
}

/**
 * Write a value at a dotted path, creating and merging the objects on the way.
 * @param body - The body being built.
 * @param path - The field, dots separating nested objects.
 * @param value - The value.
 */
function writeAt(body: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  let at = body;
  for (const key of keys.slice(0, -1)) {
    const next = at[key];
    if (typeof next !== "object" || next === null || Array.isArray(next)) at[key] = {};
    at = at[key] as Record<string, unknown>;
  }
  at[keys[keys.length - 1]!] = value;
}

/**
 * The value at a dotted path of a body being built.
 * @param body - The body.
 * @param path - The field, dots separating nested objects.
 * @returns What is there, or undefined.
 */
function readAt(body: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((at, key) => (typeof at === "object" && at !== null ? (at as Record<string, unknown>)[key] : undefined), body);
}

/**
 * One param's value as the upstream takes it.
 * @param bound - The param's binding.
 * @param value - Our value.
 * @param params - The run's params, one of which may decide the spelling (`values_by`).
 * @returns The value to send, or undefined to send nothing.
 */
function written(bound: ParamBinding, value: unknown, params: MediaInput["params"]): unknown {
  if (bound.transform === "pronunciation_pairs") {
    const pairs = (Array.isArray(value) ? value : []).map(pronunciationPair).filter((p): p is string => p !== undefined);
    return pairs.length > 0 ? pairs : undefined;
  }
  if (!isPresent(value) || value === bound.absent_value) return undefined;
  if (bound.item_fields !== undefined && Array.isArray(value)) return value.map((item: unknown) => itemWritten(item, bound.item_fields!));
  const isChoice = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  const spellings = bound.values_by === undefined ? bound.values : bound.values_by.values[String(params[bound.values_by.param])];
  const spelled = converted(isChoice ? (spellings?.[String(value)] ?? value) : value, bound.as);
  return bound.item_key !== undefined && Array.isArray(spelled) ? spelled.map((item: unknown, i: number) => entryOf(bound, item, i + 1)) : spelled;
}

/**
 * One list entry wrapped under the binding's item key, beside the fields every entry carries, `{n}` in those fields
 * written as the entry's position (PixVerse names each reference by it, inner#2425).
 * @param bound - The param's binding, which has an item key.
 * @param item - The entry's value.
 * @param n - The entry's position, counted from 1.
 * @returns The entry to send.
 */
function entryOf(bound: ParamBinding, item: unknown, n: number): Record<string, unknown> {
  const entry = JSON.parse(JSON.stringify(bound.item_fixed ?? {}).replaceAll("{n}", String(n))) as Record<string, unknown>;
  writeAt(entry, bound.item_key!, item);
  return entry;
}


/**
 * The switches that only ask for a step after the model (the Tripo rig): ours to act on, so a binding passed through to
 * the exclusive gateway leaves them out of the body, as the gateway's catalog does.
 * @param binding - The binding.
 * @returns The params, by our names.
 */
export function afterSwitches(binding: MediaBinding): string[] {
  return (binding.extra_steps ?? []).flatMap((step) => (step.at === "after" && step.for_param !== undefined ? [step.for_param] : []));
}

/**
 * The body of a model's own call: each of our params under the binding's field
 * (dots writing nested objects), its value spelled and converted the upstream's
 * way, an absent value and an unbound param left out (a null, absent, "" or [] one written as its
 * `unset` when the binding names one), the prompt under
 * `prompt_field` when there is one and the prompt is not empty, or, when the binding has a dialogue rule and the run
 * names its speakers, the prompt as that rule's turns instead; and the binding's fixed
 * fields, written at their dotted paths as params are. A passthrough binding sends our present params under our own
 * names, except the switches that only ask for a step after the model (`afterSwitches`) and the param that only chooses
 * the model (`switch_param`, unless any value switches it), and the prompt as `prompt` when it is not empty.
 * @param binding - The model's binding.
 * @param input - Our prepared params and prompt.
 * @returns The body.
 */
export function buildBody(binding: MediaBinding, input: MediaInput): Record<string, unknown> {
  // A binding generated for the exclusive gateway sends our params and prompt as they are: the gateway writes each
  // upstream's fields itself, from the same bindings.
  if (binding.passthrough === true) {
    const after = new Set([...afterSwitches(binding), ...(binding.switch_param === undefined || Object.hasOwn(binding.model_id_by ?? {}, "*") ? [] : [binding.switch_param])]);
    const passed = Object.fromEntries(Object.entries(input.params).filter(([name, value]) => isPresent(value) && !after.has(name)));
    return { ...(input.prompt === "" ? {} : { prompt: input.prompt }), ...passed };
  }
  const body: Record<string, unknown> = {};
  for (const [param, bound] of Object.entries(binding.params ?? {})) {
    const value = input.params[param];
    if (bound.unset !== undefined && !isPresent(value)) {
      writeAt(body, bound.field, bound.unset);
      continue;
    }
    const voices = binding.voice_map?.[param];
    const out = written(bound, voices !== undefined && typeof value === "string" ? (voices[value] ?? value) : value, input.params);
    const before = bound.append === true ? readAt(body, bound.field) : undefined;
    if (out !== undefined) writeAt(body, bound.field, Array.isArray(before) && Array.isArray(out) ? [...before, ...out] : out);
  }
  const turns = binding.dialogue === undefined ? undefined : dialogueTurns(binding.dialogue, input.params, mentionsWritten(binding.mentions, input.prompt));
  if (binding.dialogue !== undefined && turns !== undefined) {
    if (turns.length > 0) writeAt(body, binding.dialogue.field, turns);
  } else if (binding.prompt_field !== undefined && input.prompt !== "") {
    body[binding.prompt_field] = mentionsWritten(binding.mentions, input.prompt);
  }
  for (const [path, value] of Object.entries(binding.fixed ?? {})) writeAt(body, path, value);
  return body;
}
