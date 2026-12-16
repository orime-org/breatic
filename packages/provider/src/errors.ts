// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Cost } from "@provider/cost.js";
import { snippetOf } from "@provider/http/errors.js";
import type { RejectedInput } from "@provider/pricing/estimate.js";
import type { AccountKeyFailureKind, AccountKeyFailureReason } from "@provider/routing/decide.js";

/** Why one upstream could not serve a call. */
export type UnavailableReason =
  | { upstream: string; kind: "missing_key"; envVar: string }
  /** The upstream a stored ticket or a route names no longer runs the model in this deployment. */
  | { upstream: string; kind: "not_offered" }
  /** The model of a stored ticket is in no binding of this deployment any more: it left the catalog. */
  | { upstream: string; kind: "model_withdrawn" }
  /**
   * The run sets a param to a value this upstream cannot take, is outside one of its own input limits (in its words),
   * or could not be checked or priced there (`evaluationError` then holds the evaluator's message).
   */
  | ({ upstream: string; kind: "unsupported_input" } & RejectedInput)
  | {
    upstream: string;
    kind: "failed";
    failure: string;
    /** The status, for an `http_status` failure. */
    status?: number;
    /** The start of the upstream's own answer, for a failure read from one: what it said, for the log. */
    said?: string;
  };

/** No upstream of a model could serve the call; each one says why. */
export class NoUpstreamAvailable extends Error {
  readonly model: string;
  readonly reasons: readonly UnavailableReason[];
  /** What the answers it moved past cost, in order, when an upstream billed them. */
  readonly costs: Cost[];

  /**
   * Record what the error carries.
   * @param model - Our model id.
   * @param reasons - One entry per upstream that was skipped or failed, in try order.
   * @param costs - The billed answers it moved past.
   */
  constructor(model: string, reasons: readonly UnavailableReason[], costs: Cost[] = []) {
    super(`No upstream can serve ${model}`);
    this.name = "NoUpstreamAvailable";
    this.model = model;
    this.reasons = reasons;
    this.costs = costs;
  }
}

/**
 * The request was refused, names an upstream the model has no binding for, names a model no
 * LLM route serves, or got an answer provider cannot use; no other upstream is tried.
 */
export class UpstreamRequestRejected extends Error {
  readonly model: string;
  readonly upstream: string;
  /** What the billed answers cost, in order: those moved past, then the refused one. */
  readonly costs: Cost[];
  /** The upstream's status for the refusal (an error carried in an answer gives its code). */
  readonly status?: number;
  /** What the refusal was about, in words that are the same for every upstream, when the upstream said. */
  readonly reason?: "content_blocked";
  /** The start of the upstream's own words about the refusal, storable as text or jsonb (`snippetOf`), when it gave any. */
  readonly upstreamError?: string;

  /**
   * Record what the error carries.
   * @param model - Our model id.
   * @param upstream - The upstream that refused or answered, the one asked for, or "" when no route matches the model.
   * @param message - What was refused.
   * @param costs - What the billed answers cost; empty when none was billed.
   * @param refusal - The upstream's status and its own error, when an upstream refused.
   * @param refusal.status - The status.
   * @param refusal.cause - The upstream's error.
   * @param refusal.reason - What the refusal was about, when the upstream said.
   * @param refusal.upstreamError - The upstream's own words.
   */
  constructor(model: string, upstream: string, message: string, costs: Cost[] = [], refusal: { status?: number; cause?: unknown; reason?: "content_blocked"; upstreamError?: string } = {}) {
    // The message often carries the upstream's own words, which the application stores as text.
    super(snippetOf(message), refusal.cause === undefined ? undefined : { cause: refusal.cause });
    this.name = "UpstreamRequestRejected";
    this.model = model;
    this.upstream = upstream;
    this.costs = costs;
    if (refusal.status !== undefined) this.status = refusal.status;
    if (refusal.reason !== undefined) this.reason = refusal.reason;
    const said = snippetOf(refusal.upstreamError ?? "");
    if (said !== "") this.upstreamError = said;
  }
}

/**
 * An understand call that ended other than by an answer, a refusal or running out of
 * upstreams (a deadline, an abort, a lost answer, an error form it cannot read); it carries
 * what the answers before it were billed, and the original error as its cause.
 */
export class UnderstandInterrupted extends Error {
  readonly model: string;
  /** What the billed answers cost, in order. */
  readonly costs: Cost[];

  /**
   * Record what the error carries.
   * @param model - Our model id.
   * @param costs - What the billed answers cost.
   * @param cause - What ended the call.
   */
  constructor(model: string, costs: Cost[], cause: unknown) {
    super(`The understand call of ${model} was interrupted`, { cause });
    this.name = "UnderstandInterrupted";
    this.model = model;
    this.costs = costs;
  }
}

/**
 * Every cost an error and its causes carry, in order from the outermost: the way to account
 * for a thrown understand call whatever it ended with.
 * @param error - What was thrown.
 * @returns The costs found.
 */
export function costsOf(error: unknown): Cost[] {
  const costs: Cost[] = [];
  const seen = new Set<unknown>();
  for (let current = error; typeof current === "object" && current !== null && !seen.has(current); current = (current as { cause?: unknown }).cause) {
    seen.add(current);
    const carried = (current as { costs?: unknown }).costs;
    if (Array.isArray(carried)) costs.push(...(carried as Cost[]));
  }
  return costs;
}

/**
 * Mark every cost an error and its causes carry, in place, before the error is thrown on to the caller: a billed answer
 * on an account's keys (inner#1953) reaches the caller marked as the account's, as any other of its costs does.
 * @param error - The call's own error.
 * @param mark - How each cost is marked.
 */
export function markCostsOf(error: unknown, mark: (cost: Cost) => Cost): void {
  const seen = new Set<unknown>();
  for (let current = error; typeof current === "object" && current !== null && !seen.has(current); current = (current as { cause?: unknown }).cause) {
    seen.add(current);
    const carried = (current as { costs?: unknown }).costs;
    if (Array.isArray(carried)) carried.splice(0, carried.length, ...(carried as Cost[]).map(mark));
  }
}

/** Who billed an answer: the upstream, and the model it was asked of. */
export interface ServedBy {
  upstream: string;
  model: string;
}

/**
 * A billed 2xx answer whose body could not be read (cut, not JSON, or missing what it
 * promised): it rides as the cause of the error that ends the call, carrying one missing
 * cost for costsOf.
 */
export class BilledAnswerLost extends Error {
  readonly costs: Cost[];
  /** Who billed it, where the error is the only thing the caller gets back (a decisions call). */
  readonly served?: ServedBy;

  /**
   * Record what the error carries.
   * @param reason - What could not be read.
   * @param cause - The read's own failure, when there was one.
   * @param served - Who billed it, when the caller learns it from nothing else.
   */
  constructor(reason: string, cause?: unknown, served?: ServedBy) {
    super(reason, cause === undefined ? undefined : { cause });
    this.name = "BilledAnswerLost";
    this.costs = [{ state: "missing", reason }];
    if (served !== undefined) this.served = served;
  }
}

/** A send that the upstream certainly did not accept and that cannot move to another upstream; the caller retries the same ticket. */
export class SendNotAccepted extends Error {
  readonly upstream: string;

  /**
   * Record what the error carries.
   * @param upstream - The upstream that did not accept it.
   * @param cause - The failure.
   */
  constructor(upstream: string, cause: unknown) {
    super(`${upstream} did not accept the request`, { cause });
    this.name = "SendNotAccepted";
    this.upstream = upstream;
  }
}

/** The upstream ran the work and said it failed. */
export class UpstreamTaskFailed extends Error {
  readonly upstream: string;
  /** The start of the upstream's own words, storable as text or jsonb (`snippetOf`); undefined when it gave none. */
  readonly upstreamError: string | undefined;

  /** The upstream's own error fields (such as its code and error), when it answered any; declared so an error without one has no such own property. */
  declare readonly detail?: unknown;

  /** What the failure was about, in words that are the same for every upstream, when the upstream said; declared as `detail` is. */
  declare readonly reason?: "content_blocked";

  /**
   * Record what the error carries.
   * @param upstream - The upstream.
   * @param upstreamError - What it said, when it said anything.
   * @param detail - Its own error fields, when it answered any.
   * @param reason - What the failure was about, when the upstream said.
   */
  constructor(upstream: string, upstreamError: string | undefined, detail?: unknown, reason?: "content_blocked") {
    const said = snippetOf(upstreamError ?? "");
    super(said === "" ? `${upstream} failed the task` : `${upstream} failed the task: ${said}`);
    this.name = "UpstreamTaskFailed";
    this.upstream = upstream;
    this.upstreamError = said === "" ? undefined : said;
    if (detail !== undefined) this.detail = detail;
    if (reason !== undefined) this.reason = reason;
  }
}

/**
 * The caller's deadline passed, either before a request started (nothing was sent)
 * or while it was in flight; in the second case whether the upstream accepted it is unknown.
 */
export class DeadlinePassed extends Error {
  /**
   * Record what the error carries.
   * @param deadlineAt - The deadline, in epoch milliseconds.
   * @param cause - What the deadline cut short, when it cut a call.
   */
  constructor(deadlineAt: number, cause?: unknown) {
    super(`Deadline ${new Date(deadlineAt).toISOString()} has passed`, cause === undefined ? undefined : { cause });
    this.name = "DeadlinePassed";
  }
}


export type { AccountKeyFailureKind, AccountKeyFailureReason };

/**
 * A call on an account's key set (`KeySet` with owner `account`) that failed on the account's side: it holds no key for
 * any upstream of the model (`account_key_missing`), an upstream turned the key down (`account_key_failed`, with
 * `reason`), or the upstream could not be reached or kept failing on the caller's last try (`upstream_unavailable`). The
 * call never moves to another upstream or to the deployment's keys. It never holds the key; the upstream's own error,
 * when there was one, is its cause, carrying any billed answer for `costsOf`.
 */
export class AccountKeyFailure extends Error {
  readonly kind: AccountKeyFailureKind;
  readonly model: string;
  /** The upstream that failed, or whose key is gone; absent when not known. */
  readonly upstream?: string;
  readonly reason?: AccountKeyFailureReason;
  /** True when asking again cannot change it; a passing failure (a 429, the upstream unreachable or a 5xx) is false. */
  readonly lasting: boolean;

  /**
   * Record what the error carries.
   * @param model - Our model id.
   * @param kind - How it failed.
   * @param detail - The upstream, the reason, whether it lasts and the upstream's own error.
   * @param detail.upstream - The upstream that failed.
   * @param detail.reason - Why it turned the key down.
   * @param detail.lasting - Whether asking again cannot change it; true when not given.
   * @param detail.cause - The upstream's own error.
   */
  constructor(model: string, kind: AccountKeyFailureKind, detail: { upstream?: string; reason?: AccountKeyFailureReason; lasting?: boolean; cause?: unknown } = {}) {
    const what = kind === "account_key_missing"
      ? `The account's keys reach no upstream of ${model}`
      : `${detail.upstream ?? "The upstream"} failed ${model} on the account's key: ${detail.reason ?? kind}`;
    super(what, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = "AccountKeyFailure";
    this.kind = kind;
    this.model = model;
    this.lasting = detail.lasting ?? true;
    if (detail.upstream !== undefined) this.upstream = detail.upstream;
    if (detail.reason !== undefined) this.reason = detail.reason;
  }
}

const ACCOUNT_KEY_FAILURE_KINDS: readonly string[] = ["account_key_failed", "account_key_missing", "upstream_unavailable"] satisfies AccountKeyFailureKind[];

/** A key failure as read off an error. */
export interface AccountKeyFailureFacts {
  kind: AccountKeyFailureKind;
  upstream?: string;
  reason?: AccountKeyFailureReason;
  /** True when asking again cannot change it; an error that does not say is read as lasting. */
  lasting: boolean;
}

/**
 * The first account-key failure on an error or its causes (inner#1953): an AccountKeyFailure, or any error carrying one
 * of its kinds (reading a key row that is gone raises `account_key_missing`), wherever it sits on the cause chain.
 * @param error - What was thrown.
 * @returns Its kind, upstream and reason, or undefined when the error is not one.
 */
export function accountKeyFailureIn(error: unknown): AccountKeyFailureFacts | undefined {
  const seen = new Set<unknown>();
  for (let at = error; typeof at === "object" && at !== null && !seen.has(at); at = (at as { cause?: unknown }).cause) {
    seen.add(at);
    const { kind, upstream, reason, lasting } = at as { kind?: unknown; upstream?: unknown; reason?: unknown; lasting?: unknown };
    if (typeof kind === "string" && ACCOUNT_KEY_FAILURE_KINDS.includes(kind)) {
      return {
        kind: kind as AccountKeyFailureKind,
        ...(typeof upstream === "string" ? { upstream } : {}),
        ...(typeof reason === "string" ? { reason: reason as AccountKeyFailureReason } : {}),
        lasting: lasting !== false,
      };
    }
  }
  return undefined;
}
