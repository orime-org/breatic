// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * When a task waiting on remote work wakes on its own (inner#2072 design 4.4). A
 * completion message wakes it earlier; without one it sleeps until the final
 * check before its deadline (`nextCheckAt`), then rechecks every
 * `poll_interval` until the deadline.
 */

import { getNodeTaskConfig } from "@breatic/core";
import { nextCheckAt } from "@breatic/domain";

/**
 * The time a wait on remote work comes back.
 * @param deadlineAt - The work's deadline, epoch ms.
 * @param now - Epoch ms.
 * @returns When to pick the task up again.
 */
export function resumeAtFor(deadlineAt: number, now: number): number {
  // Every task's deadline is its two-hour budget from its start (`default_budget_ms`).
  return nextCheckAt(now, { startedAt: deadlineAt - getNodeTaskConfig().default_budget_ms, deadlineAt });
}
