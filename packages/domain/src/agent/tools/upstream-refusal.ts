// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { InputLimit, RejectedInput } from "@breatic/provider";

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

/**
 * The refusal of a generation no upstream here takes (#1521): the limit it breaks, in the upstream's words too.
 * @param name - What the proposal calls the generation.
 * @param model - Its model.
 * @param refusal - The refusal of the first upstream its route would try.
 * @param prompt - The prompt the run sends, to say how much it is against a count of the whole prompt.
 * @returns The reason the answer gives.
 * @throws {never} Never.
 */
export function upstreamRefusal(name: string, model: string, refusal: RejectedInput, prompt?: string): string {
  const said = "param" in refusal ? `it does not take ${refusal.param} = ${JSON.stringify(refusal.value)}` : refusal.reason;
  const held = "limit" in refusal ? refusal.limit : undefined;
  const limit = held === undefined ? "" : ` "${model}" takes ${limitWords(held)} here.${promptSize(held, prompt)}`;
  return `"${name}" breaks a limit of every upstream that serves "${model}" here.${limit} The upstream says: ${said}.`;
}

/**
 * How much the prompt is, against a limit that counts the whole prompt in characters or UTF-8 bytes, counted as the
 * limit counts them (characters are code points).
 * @param limit - The limit the run broke.
 * @param prompt - The prompt the run sends, when known.
 * @returns E.g. " This prompt is 4001 bytes (UTF-8).", or "" for any other limit.
 * @throws {never} Never.
 */
function promptSize(limit: InputLimit, prompt: string | undefined): string {
  if (prompt === undefined || limit.field !== "prompt" || limit.per !== undefined) return "";
  if (limit.measure === "bytes") return ` This prompt is ${String(new TextEncoder().encode(prompt).length)} bytes (UTF-8).`;
  return limit.measure === "characters" ? ` This prompt is ${String([...prompt].length)} characters.` : "";
}
