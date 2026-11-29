// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How an Agent turn waits for a completion message (inner#2072 design 4.2): each
 * server process pulls its own inbox and hands each message to the wait
 * registered under its key. The server implements it; the tools that start
 * work on the ingest Worker (long media, saved links, page and media reads)
 * register a wait, name its waiter on the request, and wait on it.
 */

import { getNodeTaskConfig, getWorkerConfig } from "@breatic/core";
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
