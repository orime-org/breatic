// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a pickup does when the work it started is not finished
 * (inner#1337 §3.1).
 *
 * A task waits on an upstream — a prediction, a container job — by going
 * back to the queue between two questions about it, so no worker slot is
 * held while nothing is happening. The waiting ends at the task's two-hour
 * budget (`default_budget_ms` in `config/node-tasks.yaml`).
 */

/**
 * This pickup cannot finish its work yet — the upstream work is still going,
 * the question about it got no usable answer, or no reading place was free:
 * the run goes back to the queue and comes back at `resumeAt`, spending none
 * of its attempts.
 */
/**
 * What a wait is on (#1532 design 4.4): remote work that writes a completion
 * message (a container, an instance, a read request), which sleeps until its
 * final check; or a local resource or retry (a refused start, a failed create,
 * a full reading place), which comes back after `poll_interval`.
 */
export type WaitKind = "remote" | "local";

/** Thrown by a handler whose work goes on past this pickup; the job comes back at `resumeAt`. */
export class StillRunning extends Error {
  /**
   * Work that cannot finish on this pickup.
   * @param resumeAt - When to ask again, in epoch milliseconds.
   * @param kind - What the wait is on.
   */
  constructor(
    readonly resumeAt: number,
    readonly kind: WaitKind = "local",
  ) {
    super("the work cannot finish on this pickup");
    this.name = "StillRunning";
  }
}
