// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The sweep of planned video tool runs whose job will not pick them up again (frames-split design §7.19), the
 * counterpart of the slot-wait sweep: a running run, or a pending run that never waited for a running slot and is older than
 * the grace window, whose job has ended or is gone is ended by the planned-run recovery. A run whose job still waits or
 * runs is left to that job; video analyses are ended the same two ways (inner#2048 §12.4). One row that fails is logged and
 * left for the next round.
 */

import type { Queue } from "bullmq";
import { getStreamRedis, getWorkerConfig, logger } from "@breatic/core";
import { miniToolAnalysisService, miniToolExecutionService, runningSlotService } from "@breatic/domain";
import { endLostAnalysis } from "@worker/handlers/failed-job-cleanup.js";
import { recoverPlannedRun } from "@worker/handlers/mini-tool/recover-planned-run.js";

/** Job states that will not pick the task up again. */
const ENDED = new Set(["completed", "failed", "unknown"]);

/**
 * Whether a run's job will pick it up again: its job id is its task id (planned-run.ts).
 * @param queue - The `tasks` queue.
 * @param taskId - The run.
 * @returns True while its job waits or runs.
 * @throws {Error} When the queue read fails.
 */
async function jobAlive(queue: Pick<Queue, "getJob">, taskId: string): Promise<boolean> {
  const job = await queue.getJob(taskId);
  return job !== undefined && !ENDED.has(await job.getState());
}

/**
 * One round of the sweep.
 * @param queue - The `tasks` queue, read for each run's job.
 * @returns Once every listed run has been looked at.
 * @throws {Error} When the runs cannot be listed.
 */
export async function sweepPlannedRuns(queue: Pick<Queue, "getJob">): Promise<void> {
  const config = getWorkerConfig();
  const { running, pending } = await miniToolExecutionService.plannedRunsToSweep(config.planned_run_sweep_batch_size, config.planned_run_sweep_grace_ms);
  const analyses = await miniToolAnalysisService.analysesToSweep(config.planned_run_sweep_batch_size, config.planned_run_sweep_grace_ms);
  /**
   * End one row whose job will not pick it up again; a row that fails is logged and left for the next round.
   * @param taskId - The run or analysis.
   * @param end - How it ends.
   * @returns Once looked at.
   */
  const sweep = async (taskId: string, end: () => Promise<boolean>): Promise<void> => {
    try {
      if (await jobAlive(queue, taskId)) return;
      if (await end()) logger.info({ taskId }, "planned_run_lost_job_recovered");
    } catch (err) {
      logger.error({ err, taskId }, "planned_run_sweep_row_failed");
    }
  };
  for (const taskId of [...running, ...pending]) await sweep(taskId, () => recoverPlannedRun(taskId));
  // An analysis ends the same two ways (inner#2048 §12.4): a running one after its unresolved SAM3 tickets are closed, a
  // pending one never queued through the running-slot ending, which releases its held credits.
  for (const taskId of analyses.running) await sweep(taskId, async () => { await endLostAnalysis(taskId, getStreamRedis()); return true; });
  for (const taskId of analyses.pending) {
    await sweep(taskId, async () => {
      const ended = await runningSlotService.failTask(taskId, "internal");
      for (const err of ended.publishFailures) logger.error({ err, taskId }, "running_slot_publish_failed");
      return ended.failed;
    });
  }
}
