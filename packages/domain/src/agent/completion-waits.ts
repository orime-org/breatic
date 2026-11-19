// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How an Agent turn waits for a completion message (#1532 design 4.2): each
 * server process pulls its own inbox and hands each message to the wait
 * registered under its key. The server implements it; the tools that start
 * work on the ingest Worker (long media, saved links, page and media reads)
 * register a wait, name its waiter on the request, and wait on it.
 */

import type { CompletionWaiter } from "@breatic/shared";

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
 * check before the deadline, then every poll interval until the deadline.
 * @param now - Epoch ms.
 * @param deadlineAt - The work's deadline.
 * @param finalCheckLeadMs - How long before the deadline the final check runs.
 * @param pollIntervalMs - How often it rechecks after that.
 * @returns The time to wait until.
 */
export function nextCheckAt(now: number, deadlineAt: number, finalCheckLeadMs: number, pollIntervalMs: number): number {
  const finalCheck = deadlineAt - finalCheckLeadMs;
  return now < finalCheck ? finalCheck : Math.min(deadlineAt, now + pollIntervalMs);
}
