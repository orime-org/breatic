// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The worker service's completion pull loop (#1532 design 4.2, state table
 * F5): one per worker process, pulling the shared outbox of the ingest
 * Worker. It is not a queue job and holds no queue slot; processes do not
 * process one message twice because a leased message stays out of other
 * pulls until its lease ends. Each message is routed (wake a sleeping task,
 * or register an upload), then the batch's leases are settled in one request.
 */

import { env, getWorkerConfig, logger } from "@breatic/core";
import { SHARED_COMPLETION_OUTBOX, type CompletionAckRequest, type CompletionPullRequest, type LeasedCompletion } from "@breatic/shared";

/** What the router decided about one message. */
export type RouteDecision = { ack: true } | { ack: false; delayMs: number };

/** The ingest Worker's pull and acknowledge routes. */
export interface CompletionClient {
  pull(request: CompletionPullRequest, signal?: AbortSignal): Promise<{ messages: LeasedCompletion[] }>;
  ack(request: CompletionAckRequest): Promise<void>;
}

/** What `/healthz` shows about the loop. */
export interface CompletionPullInfo {
  last_success_at: number | null;
  last_error: string | null;
}

/** A running loop. */
export interface CompletionPullLoop {
  /**
   * Stop pulling: a pull in flight is cut short, a batch in hand is finished
   * and settled first.
   * @returns Nothing, once the loop has ended.
   */
  stop(): Promise<void>;
  /**
   * The last successful pull and the last error, for the health probe.
   * @returns Them.
   */
  info(): CompletionPullInfo;
}

/**
 * Wait, unless the loop is stopped first.
 * @param ms - How long.
 * @param signal - The loop's stop signal.
 * @returns Nothing, once either happens.
 */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    /** Resolve once, from whichever comes first. */
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Start the loop. Without an ingest Worker configured it does nothing.
 * @param deps - The client and the router.
 * @param deps.client - The ingest Worker's pull and acknowledge routes.
 * @param deps.route - Decides one message.
 * @param deps.outbox - The outbox to pull; the shared one by default.
 * @returns The running loop.
 */
export function startCompletionPullLoop(deps: {
  client: CompletionClient;
  route: (body: unknown) => Promise<RouteDecision>;
  outbox?: CompletionPullRequest["outbox"];
}): CompletionPullLoop {
  const reported: CompletionPullInfo = { last_success_at: null, last_error: null };
  if (env.INGEST_BASE_URL === "" || env.INGEST_BASE_URL === undefined) {
    return { stop: async () => undefined, info: () => ({ ...reported }) };
  }
  const outbox: CompletionPullRequest["outbox"] = deps.outbox ?? SHARED_COMPLETION_OUTBOX;
  const stopping = new AbortController();

  /**
   * Settle one batch: route each message, then acknowledge or retry its lease.
   * @param messages - The leased messages.
   * @returns Nothing.
   */
  const settle = async (messages: LeasedCompletion[]): Promise<void> => {
    const { error_backoff_ms: errorBackoffMs } = getWorkerConfig().completion_pull;
    const acks: CompletionAckRequest["acks"] = [];
    const retries: CompletionAckRequest["retries"] = [];
    for (const message of messages) {
      let decision: RouteDecision;
      try {
        decision = await deps.route(message.body);
      } catch (err) {
        logger.error({ err, outbox, id: message.id }, "completion_route_failed");
        decision = { ack: false, delayMs: errorBackoffMs };
      }
      if (decision.ack) acks.push({ lease_id: message.lease_id });
      else retries.push({ lease_id: message.lease_id, delay_ms: decision.delayMs });
    }
    try {
      await deps.client.ack({ outbox, acks, retries });
    } catch (err) {
      // The leases run out and the messages come back; nothing is lost.
      logger.error({ err, outbox, acks: acks.length, retries: retries.length }, "completion_ack_failed");
    }
  };

  const loop = (async (): Promise<void> => {
    while (!stopping.signal.aborted) {
      const pull = getWorkerConfig().completion_pull;
      let messages: LeasedCompletion[];
      try {
        const answered = await deps.client.pull(
          { outbox, batch_size: pull.batch_size, visibility_timeout_ms: pull.visibility_timeout_ms, wait_ms: pull.wait_ms },
          stopping.signal,
        );
        messages = answered.messages;
        reported.last_success_at = Date.now();
      } catch (err) {
        if (stopping.signal.aborted) break;
        reported.last_error = err instanceof Error ? err.message : String(err);
        logger.warn({ err, outbox }, "completion_pull_failed");
        await pause(pull.error_backoff_ms, stopping.signal);
        continue;
      }
      if (messages.length > 0) await settle(messages);
    }
  })();

  return {
    stop: async (): Promise<void> => {
      stopping.abort();
      await loop;
    },
    info: () => ({ ...reported }),
  };
}
