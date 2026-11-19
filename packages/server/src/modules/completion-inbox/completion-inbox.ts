// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The server process's completion inbox (#1532 design 4.2, 5.6, 5.7). Every
 * server process pulls its own outbox on the ingest Worker, named after a
 * fresh uuid at start-up. An Agent turn registers a wait under a key, names
 * `{inbox, key}` as the waiter on what it starts, and receives every message
 * carrying that key. A message nobody here waits for is acknowledged at once;
 * a failed pull acknowledges nothing, and leased messages come back when
 * their lease runs out.
 */

import { env, getWorkerConfig, logger } from "@breatic/core";
import type { CompletionWait, CompletionWaits } from "@breatic/domain";
import {
  ackCompletionsAtIngest,
  completionMessageSchema,
  pullCompletionsAtIngest,
  SERVER_INBOX_PREFIX,
  type CompletionAckRequest,
  type CompletionPullRequest,
  type LeasedCompletion,
} from "@breatic/shared";

/** The pull figures, as `config/worker.yaml` holds them. */
export interface InboxSettings {
  batch_size: number;
  visibility_timeout_ms: number;
  wait_ms: number;
  error_backoff_ms: number;
}

/** The ingest Worker's pull and acknowledge routes. */
export interface InboxClient {
  pull(request: CompletionPullRequest, signal?: AbortSignal): Promise<{ messages: LeasedCompletion[] }>;
  ack(request: CompletionAckRequest): Promise<void>;
}

/** What `/healthz` shows about the inbox. */
export interface InboxInfo {
  last_success_at: number | null;
  last_error: string | null;
}

/** One process's inbox. */
export interface CompletionInbox extends CompletionWaits {
  /** This process's inbox id. */
  readonly inboxId: string;
  /** The outbox it pulls. */
  readonly outbox: CompletionPullRequest["outbox"];
  /**
   * Pull once and hand out what came.
   * @param signal - Cuts a long-poll pull short.
   * @returns Nothing; a failed pull is recorded, not thrown.
   */
  pullOnce(signal?: AbortSignal): Promise<void>;
  /** Pull until stopped. */
  start(): void;
  /**
   * Stop pulling, cutting a pull in flight short.
   * @returns Nothing, once the loop has ended.
   */
  stop(): Promise<void>;
  /**
   * The last successful pull and the last error.
   * @returns Them.
   */
  info(): InboxInfo;
}

/** A wait's messages and the call waiting for the next one. */
interface WaitState {
  queued: unknown[];
  deliver: ((body: unknown) => void) | null;
}

/**
 * Wait, unless stopped first.
 * @param ms - How long.
 * @param signal - The stop signal.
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
 * Build an inbox.
 * @param deps - Its transport and figures.
 * @param deps.client - The pull and acknowledge routes.
 * @param deps.settings - The pull figures.
 * @param deps.enabled - Whether `start` pulls at all; false without an ingest Worker.
 * @returns The inbox.
 */
export function createCompletionInbox(deps: { client: InboxClient; settings: InboxSettings; enabled?: boolean }): CompletionInbox {
  const inboxId = crypto.randomUUID();
  const outbox: CompletionPullRequest["outbox"] = `${SERVER_INBOX_PREFIX}${inboxId}`;
  const waits = new Map<string, WaitState>();
  const reported: InboxInfo = { last_success_at: null, last_error: null };
  let stopping: AbortController | null = null;
  let loop: Promise<void> | null = null;

  /**
   * Hand one message to its wait.
   * @param body - The message body.
   */
  const handOut = (body: unknown): void => {
    const parsed = completionMessageSchema.safeParse(body);
    if (!parsed.success) {
      logger.warn({ outbox, issues: parsed.error.issues.slice(0, 3) }, "completion_unreadable");
      return;
    }
    const waiter = parsed.data.waiter;
    if (waiter === undefined || !("inbox" in waiter) || waiter.inbox !== inboxId) return;
    const wait = waits.get(waiter.key);
    if (wait === undefined) return;
    if (wait.deliver !== null) wait.deliver(body);
    else wait.queued.push(body);
  };

  /**
   * Pull once; report whether the pull itself succeeded.
   * @param signal - Cuts a long-poll pull short.
   * @returns Whether it succeeded.
   */
  const pull = async (signal?: AbortSignal): Promise<boolean> => {
    let messages: LeasedCompletion[];
    try {
      ({ messages } = await deps.client.pull(
        { outbox, batch_size: deps.settings.batch_size, visibility_timeout_ms: deps.settings.visibility_timeout_ms, wait_ms: deps.settings.wait_ms },
        signal,
      ));
      reported.last_success_at = Date.now();
    } catch (err) {
      if (signal?.aborted === true) return true;
      reported.last_error = err instanceof Error ? err.message : String(err);
      logger.warn({ err, outbox }, "completion_inbox_pull_failed");
      return false;
    }
    if (messages.length === 0) return true;
    for (const message of messages) handOut(message.body);
    try {
      await deps.client.ack({ outbox, acks: messages.map(({ lease_id }) => ({ lease_id })), retries: [] });
    } catch (err) {
      // The leases run out and the messages come back; a wait still open takes them again.
      logger.error({ err, outbox, acks: messages.length }, "completion_inbox_ack_failed");
    }
    return true;
  };

  return {
    inboxId,
    outbox,
    register(key: string): CompletionWait {
      const state: WaitState = { queued: [], deliver: null };
      waits.set(key, state);
      return {
        waiter: { inbox: inboxId, key },
        next(until: number, signal?: AbortSignal): Promise<unknown> {
          if (state.queued.length > 0) return Promise.resolve(state.queued.shift());
          return new Promise((resolve, reject) => {
            if (signal?.aborted === true) {
              reject(signal.reason);
              return;
            }
            const timer = setTimeout(() => finish(null), Math.max(0, until - Date.now()));
            /**
             * Settle once.
             * @param body - The message, or null at the time limit.
             */
            function finish(body: unknown): void {
              clearTimeout(timer);
              signal?.removeEventListener("abort", onAbort);
              state.deliver = null;
              resolve(body);
            }
            /** Stop with the turn's reason. */
            function onAbort(): void {
              clearTimeout(timer);
              state.deliver = null;
              reject(signal?.reason);
            }
            signal?.addEventListener("abort", onAbort, { once: true });
            state.deliver = finish;
          });
        },
        close(): void {
          if (waits.get(key) === state) waits.delete(key);
        },
      };
    },
    pullOnce: async (signal?: AbortSignal): Promise<void> => {
      await pull(signal);
    },
    start(): void {
      if (deps.enabled === false || loop !== null) return;
      const controller = new AbortController();
      stopping = controller;
      loop = (async (): Promise<void> => {
        while (!controller.signal.aborted) {
          // An empty answer that came back at once still yields to the event loop before the next pull.
          await pause((await pull(controller.signal)) ? 0 : deps.settings.error_backoff_ms, controller.signal);
        }
      })();
    },
    stop: async (): Promise<void> => {
      stopping?.abort();
      await loop;
      loop = null;
      stopping = null;
    },
    info: () => ({ ...reported }),
  };
}

let processInbox: CompletionInbox | undefined;

/**
 * This process's inbox, created on first use.
 * @returns The inbox.
 */
export function getCompletionInbox(): CompletionInbox {
  processInbox ??= createCompletionInbox({
    client: {
      pull: (request, signal) => pullCompletionsAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, request, signal),
      ack: (request) => ackCompletionsAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, request),
    },
    settings: getWorkerConfig().completion_pull,
    enabled: env.INGEST_BASE_URL !== "",
  });
  return processInbox;
}
