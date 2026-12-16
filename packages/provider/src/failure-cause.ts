// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Why a model call failed and whose problem that is (inner#2417), read from provider's errors, the AI SDK's and the error values a stream carries. */

import { APICallError, RetryError } from "ai";
import {
  accountKeyFailureIn,
  DeadlinePassed,
  NoUpstreamAvailable,
  SendNotAccepted,
  UpstreamRequestRejected,
  UpstreamTaskFailed,
  type UnavailableReason,
} from "@provider/errors.js";
import { HttpStatus, NoAnswer, NotSent, snippetOf } from "@provider/http/errors.js";
import { parsed } from "@provider/http/request.js";
import { InBandError } from "@provider/llm/switching.js";
import { contentBlockedIn, messageOf } from "@provider/llm/upstreams/common.js";
import { anyInBandStatusOf } from "@provider/llm/vendors.js";
import { passingStatus } from "@provider/routing/decide.js";

/** Why a model call failed. */
export type FailureCause =
  /** The model's review, or the model itself, refused the content. */
  | "content_blocked"
  /** No upstream takes the input or the settings the user gave. */
  | "input_refused"
  /** The upstream ran the work and it failed there. */
  | "upstream_failed"
  /** The upstream could not be reached, was busy, or its answer was lost. */
  | "upstream_unavailable"
  /** The upstream or the model left the catalog while the run was in flight. */
  | "withdrawn"
  /** The payer's own key failed or is gone. */
  | "account_key"
  /** The caller's deadline passed. */
  | "deadline"
  /** The upstream refused the request as we built it, or answered something we cannot use. */
  | "request_rejected"
  /** The upstream refused the deployment's key: invalid, out of balance or over its limit. */
  | "key_refused"
  /** The deployment has no key for any upstream of the model. */
  | "not_configured";

/** The causes only we can mend. */
const OURS: ReadonlySet<FailureCause> = new Set<FailureCause>(["request_rejected", "key_refused", "not_configured"]);

/**
 * Whether a failure is ours to mend, and so belongs among the errors: our request, key or setup, or one nobody named.
 * @param cause - What `failureCauseOf` read.
 * @returns True when it is ours.
 * @throws {never} Never.
 */
export function isOurFault(cause: FailureCause | undefined): boolean {
  return cause === undefined || OURS.has(cause);
}

/**
 * The cause an upstream's status and body stand for.
 * @param status - The status.
 * @param body - The parsed body, when one was kept.
 * @returns The cause.
 */
function ofStatus(status: number, body?: unknown): FailureCause {
  if (contentBlockedIn(body)) return "content_blocked";
  if (status === 401 || status === 402 || status === 403) return "key_refused";
  return passingStatus(status, "llm_before_content") ? "upstream_unavailable" : "request_rejected";
}

/**
 * The cause an error value inside an answer stands for, as the vendor wrote it (often a plain `{ code, message }`).
 * @param value - The value.
 * @returns The cause.
 */
function ofValue(value: unknown): FailureCause {
  if (contentBlockedIn({ error: value })) return "content_blocked";
  const status = anyInBandStatusOf(value);
  return status === undefined ? "upstream_failed" : ofStatus(status);
}

/**
 * The cause behind a call no upstream served. A refusal of our key goes first, since someone has to mend it; a missing key
 * counts only when nothing else was tried.
 * @param reasons - What each upstream said.
 * @returns The cause, or undefined when a check of ours broke or no reason was given.
 */
function ofReasons(reasons: readonly UnavailableReason[]): FailureCause | undefined {
  const failed = reasons.flatMap((r) => (r.kind === "failed" ? [r] : []));
  if (failed.some((r) => r.failure === "insufficient_balance" || (r.status !== undefined && ofStatus(r.status) === "key_refused"))) return "key_refused";
  if (failed.some((r) => r.failure === "model_not_found")) return "request_rejected";
  if (failed.length > 0) return "upstream_unavailable";
  const refused = reasons.filter((r) => r.kind === "unsupported_input");
  if (refused.length > 0) return refused.some((r) => !("evaluationError" in r) || r.evaluationError === undefined) ? "input_refused" : undefined;
  if (reasons.some((r) => r.kind === "not_offered" || r.kind === "model_withdrawn")) return "withdrawn";
  return reasons.length > 0 ? "not_configured" : undefined;
}

/**
 * The cause one error names, without its causes.
 * @param error - The error, or the value a stream carried.
 * @returns The cause; undefined to read on down the chain, `"unnamed"` when the chain ends here without one.
 */
function ofOne(error: object): FailureCause | "unnamed" | undefined {
  if (error instanceof UpstreamTaskFailed) return error.reason ?? "upstream_failed";
  if (error instanceof UpstreamRequestRejected) return error.reason ?? (error.status === undefined ? "request_rejected" : ofStatus(error.status));
  if (error instanceof NoUpstreamAvailable) return ofReasons(error.reasons) ?? "unnamed";
  if (error instanceof DeadlinePassed) return "deadline";
  if (error instanceof SendNotAccepted || error instanceof NotSent || error instanceof NoAnswer) return "upstream_unavailable";
  if (error instanceof HttpStatus) return ofStatus(error.status, parsed(error.body));
  if (error instanceof InBandError) return ofValue(error.error);
  if (APICallError.isInstance(error)) {
    // OpenRouter's SDK throws a 200 whose body is an error as a status-200 error carrying that error as data.
    if (error.statusCode === 200 && error.data !== undefined) return ofValue(error.data);
    return error.statusCode === undefined ? undefined : ofStatus(error.statusCode, parsed(error.responseBody));
  }
  return !(error instanceof Error) && "message" in error ? ofValue(error) : undefined;
}

/**
 * The upstream's own words about a failed call, read down the cause chain: what a refusal or a failed task said, or the
 * message of the error an answer or a stream carried.
 * @param error - What was thrown, or the error value a stream carried.
 * @returns The words, storable as text, or undefined when it gave none.
 * @throws {never} Never.
 */
export function upstreamWordsOf(error: unknown): string | undefined {
  for (const at of chainOf(error)) {
    const said = wordsIn(at);
    if (said !== undefined && said !== "") return snippetOf(said);
  }
  return undefined;
}

/**
 * The upstream's words one error holds.
 * @param error - The error, or the value a stream carried.
 * @returns The words, or undefined when it holds none.
 */
function wordsIn(error: object): string | undefined {
  if (error instanceof UpstreamTaskFailed || error instanceof UpstreamRequestRejected) return error.upstreamError;
  if (error instanceof InBandError) return messageOf({ error: error.error });
  if (error instanceof HttpStatus) return messageOf(parsed(error.body));
  if (APICallError.isInstance(error)) return messageOf(parsed(error.responseBody)) || messageOf({ error: error.data });
  return error instanceof Error ? undefined : messageOf({ error });
}

/**
 * An error and its causes, outermost first, each once; a retried call stands for its last attempt.
 * @param error - What was thrown.
 * @returns The chain; empty for a value that is no object.
 */
function chainOf(error: unknown): object[] {
  const chain: object[] = [];
  for (let at = error; typeof at === "object" && at !== null && !chain.includes(at); at = RetryError.isInstance(at) ? at.lastError : (at as { cause?: unknown }).cause) chain.push(at);
  return chain;
}

/**
 * Why a model call failed, read down the cause chain of what was thrown.
 * @param error - What was thrown, or the error value a stream carried.
 * @returns The cause, or undefined for a failure that is none of provider's or the AI SDK's.
 * @throws {never} Never.
 */
export function failureCauseOf(error: unknown): FailureCause | undefined {
  if (accountKeyFailureIn(error) !== undefined) return "account_key";
  for (const at of chainOf(error)) {
    const cause = ofOne(at);
    if (cause !== undefined) return cause === "unnamed" ? undefined : cause;
  }
  return undefined;
}
