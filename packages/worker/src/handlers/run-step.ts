// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's run steps in the worker (inner#2193, design 4.5.2): taking a released step, releasing the steps
 * that wait on one the worker just settled (the fast path), and the sweep that releases those whose upstream ended
 * any other way.
 */

import { logger } from "@breatic/core";
import { runStepService } from "@breatic/domain";

/** What a run step's release job carries. */
export interface RunStepJob {
  taskId: string;
}

/**
 * Take a released step: admit it, end it, or find it taken already.
 * @param taskId - The step's task.
 * @returns What it came to.
 * @throws {Error} When reading or ending it fails; the job is tried again.
 */
export async function takeRunStepJob(taskId: string): Promise<{ outcome: string }> {
  const taken = await runStepService.takeRunStep(taskId);
  logger.info({ taskId, outcome: taken.outcome }, "run_step_taken");
  for (const err of taken.failures ?? []) logger.error({ err, taskId }, "run_step_publish_failed");
  return { outcome: taken.outcome };
}

/**
 * Release the steps waiting on a task once its node rows are settled. A failure only logs: the sweep releases them
 * within one interval.
 * @param taskId - The task whose node rows just settled.
 */
export async function releaseDependentsQuietly(taskId: string): Promise<void> {
  try {
    const released = await runStepService.releaseDependentsOf(taskId);
    if (released > 0) logger.info({ taskId, released }, "run_steps_released");
  } catch (err) {
    logger.error({ err, taskId }, "run_step_release_failed");
  }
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
