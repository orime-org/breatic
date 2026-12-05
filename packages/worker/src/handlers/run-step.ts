// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's run steps in the worker (inner#2193, design 4.5.2): taking a released step, and the sweep that
 * releases those whose upstream ended any other way than through the worker's own settling of a node row
 * (`settleTaskForNode`, the fast path).
 */

import { logger } from "@breatic/core";
import { refusalLogLine, runStepService, tellAdminStorageFull } from "@breatic/domain";

/** What a run step's release job carries. */
export interface RunStepJob {
  taskId: string;
}

/**
 * Take a released step: admit it, end it, or find it taken already; a step its Studio's full storage refused tells that
 * Studio's admin, as a refusal on the server's request paths does.
 * @param taskId - The step's task.
 * @returns What it came to.
 * @throws {Error} When reading or ending it fails; the job is tried again.
 */
export async function takeRunStepJob(taskId: string): Promise<{ outcome: string }> {
  const taken = await runStepService.takeRunStep(taskId);
  logger.info({ taskId, outcome: taken.outcome }, "run_step_taken");
  for (const err of taken.failures ?? []) logger.error({ err, taskId }, "run_step_publish_failed");
  const full = taken.refusal?.full;
  if (full !== undefined) {
    const { studioId, adminUserId, storageBytes, usedBytes } = full;
    logger.info({ taskId, studioId, adminUserId, storageBytes, usedBytes, purpose: "generate" }, "storage_quota_exceeded");
    for (const { event, err } of await tellAdminStorageFull(full)) logger.error({ err, taskId, adminUserId, studioId }, event);
  }
  const line = taken.refusal === undefined ? null : refusalLogLine(taken.refusal);
  if (line !== null) logger[line.level]({ taskId, ...line.fields }, line.event);
  return { outcome: taken.outcome };
}

/**
 * One round of the sweep.
 * @returns Once every releasable step found has been released.
 * @throws {Error} When the steps cannot be listed or released; the next round tries again.
 */
export async function sweepRunSteps(): Promise<void> {
  const released = await runStepService.sweepRunSteps();
  if (released > 0) logger.info({ released }, "run_step_sweep_released");
}
