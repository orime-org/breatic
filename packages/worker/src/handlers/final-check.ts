// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When a task waiting on remote work wakes on its own (#1532 design 4.4). A
 * completion message wakes it earlier; without one it sleeps until the final
 * check before its deadline (`nextCheckAt`), then rechecks every
 * `poll_interval` until the deadline. A wait on a local resource comes back
 * after `poll_interval`.
 */

import { getNodeTaskConfig, getWorkerConfig } from "@breatic/core";
import { nextCheckAt } from "@breatic/domain";

import type { WaitKind } from "@worker/handlers/still-running.js";

/**
 * The time a wait comes back.
 * @param kind - What the wait is on.
 * @param deadlineAt - The work's deadline, epoch ms.
 * @param now - Epoch ms.
 * @returns When to pick the task up again.
 */
export function resumeAtFor(kind: WaitKind, deadlineAt: number, now: number): number {
  if (kind === "local") return now + getWorkerConfig().poll_interval;
  // Every task's deadline is its two-hour budget from its start (`default_budget_ms`).
  return nextCheckAt(now, { startedAt: deadlineAt - getNodeTaskConfig().default_budget_ms, deadlineAt });
}
