// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { InputLimit, RejectedInput } from "@breatic/provider";
import type { MediaRefusal } from "@breatic/shared";

/**
 * The words for a limit on a run, as the model reads them.
 * @param limit - The limit.
 * @returns E.g. "at most 100 lines in the prompt".
 * @throws {never} Never.
 */
export function limitWords(limit: InputLimit): string {
  const field = limit.field === "prompt" ? "the prompt" : `"${limit.field}"`;
  const bound = limit.max !== undefined ? `at most ${String(limit.max)}` : `at least ${String(limit.min)}`;
  if (limit.measure === "lines") return `${bound} lines in ${field}`;
  if (limit.measure === "chinese_characters") return `${bound} Chinese characters in ${field}`;
  if (limit.measure === "bytes") return `${bound} bytes (UTF-8) in ${field}`;
  if (limit.measure === "seconds") return `${bound} seconds of ${field}`;
  const where = limit.per === "line" ? `each line of ${field}` : limit.per === "item" ? `each item of ${field}` : field;
  return `${bound} characters in ${where}`;
}

/** The unit a refused prompt's size is told in, by what its limit counts. */
const SIZE_UNIT: Partial<Record<InputLimit["measure"], string>> = { bytes: "bytes (UTF-8)", chinese_characters: "Chinese characters" };

/**
 * The refusal of a generation no upstream here takes (#1521): the limit it breaks, in the upstream's words too.
 * @param name - What the proposal calls the generation.
 * @param model - Its model.
 * @param refusal - The refusal of the first upstream its route would try.
 * @returns The reason the answer gives.
 * @throws {never} Never.
 */
export function upstreamRefusal(name: string, model: string, refusal: RejectedInput): string {
  const said = "param" in refusal ? `it does not take ${refusal.param} = ${JSON.stringify(refusal.value)}` : refusal.reason;
  const held = "limit" in refusal ? refusal.limit : undefined;
  const size = "size" in refusal && refusal.size !== undefined && held !== undefined
    ? ` This prompt is ${String(refusal.size)} ${SIZE_UNIT[held.measure] ?? "characters"}.`
    : "";
  const limit = held === undefined ? "" : ` "${model}" takes ${limitWords(held)} here.${size}`;
  return `"${name}" breaks a limit of every upstream that serves "${model}" here.${limit} The upstream says: ${said}.`;
}

/**
 * The refusal of a generation that would send its model a file it does not take (inner#2134).
 * @param name - What the proposal calls the generation.
 * @param model - Its model.
 * @param refusal - The file and the limit it breaks.
 * @returns The reason the answer gives.
 * @throws {never} Never.
 */
export function mediaRefusalReason(name: string, model: string, refusal: MediaRefusal): string {
  return `"${name}" would send "${model}" a file it does not take: ${refusal.url}. ${refusal.reason}.`;
}
