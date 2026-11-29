// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { NoUpstreamAvailable, type UnavailableReason } from "@provider/errors.js";
import { HttpStatus, snippetOf } from "@provider/http/errors.js";
import { decide, type Failure, type Phase } from "@provider/routing/decide.js";
import type { Candidate, RoutePlan } from "@provider/routing/route.js";

/** What served the call. */
export interface Served<T> {
  value: T;
  servedBy: string;
}

/** How a caller runs one attempt and reads its failure. */
export interface Attempts<T> {
  phase: Phase;
  maxRetries: number;
  attempt: (candidate: Candidate) => Promise<T>;
  /** The failure class of an error the attempt on this upstream threw, or null when it is none of them (it is then rethrown as is). */
  classify: (error: unknown, candidate: Candidate) => Failure | null;
  /**
   * Waits before a retry on the same upstream; answers "switch" when the upstream
   * asked for longer than a retry may wait. Without it, the retry is immediate.
   */
  pause?: (error: unknown, retry: number) => Promise<"retry" | "switch">;
}

/**
 * The reason entry of an upstream that failed in a way that moves the call on.
 * @param upstream - The upstream.
 * @param failure - How it failed.
 * @param error - What the attempt threw.
 * @returns The entry, with the status for an `http_status` failure and the start of the answer it was read from.
 */
export function failedReason(upstream: string, failure: Failure, error: unknown): UnavailableReason {
  const said = saidIn(error);
  return {
    upstream,
    kind: "failed",
    failure: failure.kind,
    ...(failure.kind === "http_status" ? { status: failure.status } : {}),
    ...(said === undefined ? {} : { said }),
  };
}

/**
 * The start of the answer an attempt's error carries: ours (HttpStatus) or the AI SDK's (APICallError's responseBody).
 * @param error - What the attempt threw.
 * @returns The start, or undefined when the error carries no answer.
 */
function saidIn(error: unknown): string | undefined {
  if (error instanceof HttpStatus) return error.bodySnippet;
  const body = (error as { responseBody?: unknown } | null)?.responseBody;
  return typeof body === "string" ? snippetOf(body) : undefined;
}

/**
 * Run a call on the planned upstreams in order, switching and retrying by {@link decide}.
 * @param plan - The ordered upstreams and the skipped ones.
 * @param attempts - How to attempt and classify.
 * @returns The first success and the upstream that served it.
 * @throws {NoUpstreamAvailable} When every upstream was skipped or failed in a switchable way.
 * @throws {unknown} The attempt's own error when the decision is to stop.
 */
export async function tryInOrder<T>(plan: RoutePlan, attempts: Attempts<T>): Promise<Served<T>> {
  const reasons: UnavailableReason[] = [...plan.skipped];
  for (const candidate of plan.order) {
    for (let retries = 0; ; retries++) {
      try {
        return { value: await attempts.attempt(candidate), servedBy: candidate.upstream };
      } catch (error) {
        const failure = attempts.classify(error, candidate);
        if (failure === null) throw error;
        // Held to one upstream there is nowhere to move a request that never left, so it is retried, as a pinned call's is.
        const unsentRetry = plan.heldToOne === true && failure.kind === "not_sent" && retries < attempts.maxRetries;
        let decision = unsentRetry ? "retry" : decide(failure, attempts.phase, retries, attempts.maxRetries);
        if (decision === "stop") throw error;
        if (decision === "retry" && attempts.pause !== undefined) decision = await attempts.pause(error, retries + 1);
        if (decision === "retry") continue;
        reasons.push(failedReason(candidate.upstream, failure, error));
        break;
      }
    }
  }
  throw new NoUpstreamAvailable(plan.model, reasons);
}
