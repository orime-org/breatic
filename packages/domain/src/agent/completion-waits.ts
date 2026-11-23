// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How an Agent turn waits for a completion message (#1532 design 4.2): each
 * server process pulls its own inbox and hands each message to the wait
 * registered under its key. The server implements it; the tools that start
 * work on the ingest Worker (long media, saved links, page and media reads)
 * register a wait, name its waiter on the request, and wait on it.
 */

import { getNodeTaskConfig, getWorkerConfig } from "@breatic/core";
import type { CompletionWaiter } from "@breatic/shared";

/** How many times a failed read is tried again before the wait rechecks later. */
const READ_RETRIES = 2;

/** One registered wait. */
export interface CompletionWait {
  /** The waiter to name on the request: this process's inbox and this wait's key. */
  waiter: Extract<CompletionWaiter, { inbox: string }>;
  /**
   * The next message for this key, or null once `until` passes with none.
   * @param until - Epoch ms.
   * @param signal - The turn's stop signal.
   * @returns The message body, or null.
   */
  next(until: number, signal?: AbortSignal): Promise<unknown>;
  /** Stop waiting; later messages for the key are acknowledged and dropped. */
  close(): void;
}

/** The process's waits. */
export interface CompletionWaits {
  /**
   * Register a wait under a key unique to one call.
   * @param key - The key.
   * @returns The wait.
   */
  register(key: string): CompletionWait;
}

/**
 * When a wait for remote work wakes on its own (design 4.4): at the final
 * check, `final_check_lead_ms` before the deadline but never more than half
 * the wait's whole window, then every `poll_interval`, the last recheck at
 * the deadline. Past the deadline it is one `poll_interval` from now, so work
 * still being stopped is asked again later and never at once.
 * Without the cap a wait shorter than the lead (web_fetch's 90 s) would be
 * past its final check from the start and check every poll.
 * @param now - Epoch ms.
 * @param window - The wait's window.
 * @param window.startedAt - When the work started, epoch ms.
 * @param window.deadlineAt - The work's deadline, epoch ms.
 * @returns The time to wait until.
 */
export function nextCheckAt(now: number, window: { startedAt: number; deadlineAt: number }): number {
  const { startedAt, deadlineAt } = window;
  const lead = Math.min(getNodeTaskConfig().final_check_lead_ms, (deadlineAt - startedAt) / 2);
  const finalCheck = deadlineAt - lead;
  const poll = getWorkerConfig().poll_interval;
  if (now < finalCheck) return finalCheck;
  return now < deadlineAt ? Math.min(deadlineAt, now + poll) : now + poll;
}

/** A remote read's answer, or the error its last try ended with. */
export type RemoteRead<T> = { ok: true; value: T } | { ok: false; err: unknown };

/**
 * Read remote work once, trying a failed read again twice, each after a short
 * delay (design 4.4).
 * @param read - The read.
 * @param options - How long to wait between tries.
 * @param options.retryDelayMs - The delay, in ms; `final_check_retry_delay_ms` by default.
 * @returns The value, or the last error.
 */
export async function readRemoteWithRetries<T>(
  read: () => Promise<T>,
  options: { retryDelayMs: number } = { retryDelayMs: getWorkerConfig().final_check_retry_delay_ms },
): Promise<RemoteRead<T>> {
  let last: unknown;
  for (let attempt = 0; attempt <= READ_RETRIES; attempt += 1) {
    if (attempt > 0 && options.retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs));
    try {
      return { ok: true, value: await read() };
    } catch (err) {
      last = err;
    }
  }
  return { ok: false, err: last };
}
