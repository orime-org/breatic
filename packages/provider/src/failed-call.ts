// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Which model and upstream a failed call was on (inner#2417), so whoever logs the failure can say so. */

import { RetryError } from "ai";
import { NoUpstreamAvailable } from "@provider/errors.js";

/** The model and the upstream of a failed call, as far as they are known. */
export interface FailedCall {
  model?: string | undefined;
  /** The upstream's name; when none took the call, the names of every upstream the refusal names, comma-separated. */
  upstream?: string | undefined;
}

/** The calls noted for errors that name none themselves: the AI SDK's, and the plain values a stream carries. */
const noted = new WeakMap<object, FailedCall>();

/**
 * Note the call an error ended. The first note stands: it was made nearest the call.
 * @param error - What the call threw, or the value its stream carried.
 * @param call - The call.
 */
export function noteFailedCall(error: unknown, call: FailedCall): void {
  if (typeof error === "object" && error !== null && !noted.has(error)) noted.set(error, call);
}

/**
 * An error and its causes, outermost first, each once; a retried call stands for its last attempt.
 * @param error - What was thrown.
 * @returns The chain; empty for a value that is no object.
 */
export function chainOf(error: unknown): object[] {
  const chain: object[] = [];
  for (let at = error; typeof at === "object" && at !== null && !chain.includes(at); at = RetryError.isInstance(at) ? at.lastError : (at as { cause?: unknown }).cause) chain.push(at);
  return chain;
}

/**
 * The model and upstream of a failed call, read down the cause chain.
 * @param error - What was thrown, or the value a stream carried.
 * @returns What is known of the call.
 * @throws {never} Never.
 */
export function failedCallOf(error: unknown): FailedCall {
  const found: FailedCall = {};
  for (const at of chainOf(error)) {
    const named = at as { model?: unknown; upstream?: unknown };
    const call = noted.get(at);
    const upstream = at instanceof NoUpstreamAvailable ? at.reasons.map((r) => r.upstream).join(",") : named.upstream;
    for (const [key, value] of [["model", named.model], ["upstream", upstream], ["model", call?.model], ["upstream", call?.upstream]] as const) {
      if (typeof value === "string" && value !== "") found[key] ??= value;
    }
  }
  return found;
}
