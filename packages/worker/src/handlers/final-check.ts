// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When a task waiting on remote work wakes on its own, and how it reads that
 * work once (#1532 design 4.4). A completion message wakes it earlier; without
 * one it sleeps until the final check before its deadline, then rechecks every
 * `poll_interval` until the deadline. A wait on a local resource comes back
 * after `poll_interval`.
 */

import { getNodeTaskConfig, getWorkerConfig } from "@breatic/core";

import type { WaitKind } from "@worker/handlers/still-running.js";

/** How many times a failed read is tried again before the task rechecks later. */
const READ_RETRIES = 2;

/**
 * The time a wait comes back.
 * @param kind - What the wait is on.
 * @param deadlineAt - The work's deadline, epoch ms.
 * @param now - Epoch ms.
 * @returns When to pick the task up again.
 */
export function resumeAtFor(kind: WaitKind, deadlineAt: number, now: number): number {
  const poll = getWorkerConfig().poll_interval;
  if (kind === "local") return now + poll;
  const finalCheck = deadlineAt - getNodeTaskConfig().final_check_lead_ms;
  return now < finalCheck ? finalCheck : now + poll;
}

/** A remote read's answer, or the error its last try ended with. */
export type RemoteRead<T> = { ok: true; value: T } | { ok: false; err: unknown };

/**
 * Read remote work once, trying a failed read again twice, back to back
 * after a short delay.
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
