// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The level a failed model call is logged at (inner#2417): an error when it is ours to mend, which reaches whoever is on
 * call, and a warning when the content, the user's input or key, or an upstream is behind it. The services log; this only
 * says at which level and why.
 */

import { failedCallOf, failureCauseOf, isOurFault, type FailedCall, type FailureCause } from "@breatic/provider";
import { DeadlinePassed } from "@breatic/shared";
import { MediaUnavailable, UnderstandRefused } from "@domain/understand/types.js";

/** A model that stopped before it gave a whole answer. */
export class ModelStopped extends Error {
  /**
   * Record why it stopped.
   * @param finishReason - The reason it gave, in the AI SDK's words (`content-filter`, `length`).
   * @param message - What to say of it in the log.
   */
  constructor(readonly finishReason: string, message: string) {
    super(message);
    this.name = "ModelStopped";
  }
}

/** The level a failure is logged at, why it failed when that is known, and the model and upstream it names. */
export interface FailureGrade extends FailedCall {
  level: "error" | "warn";
  cause: FailureCause | undefined;
}

/** What marks an error whose failure is already in the log. */
interface Told { told: { cause: FailureCause | undefined } }

/** Every error already graded, with its causes: the same failure thrown on is the same report. */
const graded = new WeakSet<object>();

/**
 * Mark an error whose failure was logged where it happened, as a child job's is.
 * @param error - The error standing for it here.
 * @param cause - Why it failed, as it was graded there.
 * @returns The same error, marked.
 */
export function markTold<E extends Error>(error: E, cause: FailureCause | undefined): E {
  return Object.assign(error, { told: { cause } } satisfies Told);
}

/**
 * An error and its causes, outermost first, each once.
 * @param error - What was thrown.
 * @returns The chain; empty for a value that is no object.
 */
function chainOf(error: unknown): object[] {
  const chain: object[] = [];
  for (let at = error; typeof at === "object" && at !== null && !chain.includes(at); at = (at as { cause?: unknown }).cause) chain.push(at);
  return chain;
}

/**
 * The cause one of our own errors names.
 * @param error - The error.
 * @returns The cause, or undefined when it names none.
 */
function ofOurs(error: object): FailureCause | undefined {
  if (error instanceof DeadlinePassed) return "deadline";
  if (error instanceof MediaUnavailable) return "input_refused";
  if (error instanceof ModelStopped) return error.finishReason === "content-filter" ? "content_blocked" : "upstream_failed";
  if (!(error instanceof UnderstandRefused)) return undefined;
  if (error.blocked || error.kind === "content-filter") return "content_blocked";
  // The other kinds hold failures of several causes, which the provider error under this one tells apart.
  return error.kind === "media" || error.kind === "unfetchable" ? "input_refused" : undefined;
}

/**
 * Why a model call failed, our own errors read before provider's.
 * @param error - What was thrown.
 * @returns The cause, or undefined when nothing names one.
 * @throws {never} Never.
 */
export function causeOfFailure(error: unknown): FailureCause | undefined {
  for (const at of chainOf(error)) {
    if ("told" in at) return (at as Told).told.cause;
    const cause = ofOurs(at);
    if (cause !== undefined) return cause;
  }
  return failureCauseOf(error);
}

/**
 * Grade a failed model call for the log. One failure is an error once: graded again, thrown on or wrapped, or marked as
 * told elsewhere, it is a warning.
 * @param error - What was thrown.
 * @returns The level, the cause and the call.
 * @throws {never} Never.
 */
export function gradeFailure(error: unknown): FailureGrade {
  const chain = chainOf(error);
  const told = chain.some((at) => graded.has(at) || "told" in at);
  for (const at of chain) graded.add(at);
  const cause = causeOfFailure(error);
  return { level: !told && isOurFault(cause) ? "error" : "warn", cause, ...failedCallOf(error) };
}
