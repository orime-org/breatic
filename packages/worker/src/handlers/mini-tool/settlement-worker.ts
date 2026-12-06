// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Worker } from "bullmq";
import {
  createQueue, createWorker, getMiniToolsConfig, logger,
  MINI_TOOL_SETTLEMENT_QUEUE, MINI_TOOL_SETTLEMENT_JOB, MINI_TOOL_SETTLEMENT_DISCOVERY_JOB,
  miniToolSettlementWakeSchema, miniToolSettlementDiscoverySchema,
} from "@breatic/core";
import { listDueMiniToolSettlements, runMiniToolSettlement, taskService, waitingMiniToolSettlement, type DueMiniToolSettlement, type WokenMiniToolSettlement } from "@breatic/domain";
import { untilDeadline } from "@breatic/shared";
import { writePlannedHistoryCredits } from "@worker/handlers/mini-tool/delivery-worker.js";
import { lookupMiniToolConsumption } from "@worker/handlers/mini-tool/lookup-consumption.js";

const RETENTION = { removeOnComplete: true, removeOnFail: true };

/**
 * Deliver one settlement cycle; an early or repeated wake is still arbitrated by SQL.
 * @param queue - The settlement queue.
 * @param wake - The task and its current settlement version.
 * @param delayMs - How long the job waits before it runs.
 * @returns Nothing after the delivery is accepted.
 * @throws {Error} When validation or Redis delivery fails; periodic discovery can recover it.
 */
export async function addMiniToolSettlement(queue: ReturnType<typeof createQueue>, wake: WokenMiniToolSettlement, delayMs = 0): Promise<void> {
  const parsed = miniToolSettlementWakeSchema.parse({ taskId: wake.taskId, settlementVersion: wake.settlementVersion });
  await queue.add(MINI_TOOL_SETTLEMENT_JOB, parsed, {
    ...RETENTION, jobId: `mini-tool-${parsed.taskId}-${parsed.settlementVersion}`, delay: Math.max(0, delayMs),
  });
}

let settlementQueue: ReturnType<typeof createQueue> | undefined;

/**
 * Deliver the task's waiting settlement cycle right after the commit that ended its computation, so its charge and
 * hold release follow the run's end. A failed delivery is logged and left to periodic discovery.
 * @param taskId - The mini-tool task whose terminal state was just committed.
 * @returns Nothing; it never throws.
 * @throws {never} Never.
 */
export async function queueMiniToolSettlement(taskId: string): Promise<void> {
  try {
    const waiting = await waitingMiniToolSettlement(taskId);
    if (waiting === null) return;
    settlementQueue ??= createQueue(MINI_TOOL_SETTLEMENT_QUEUE);
    await addMiniToolSettlement(settlementQueue, waiting, Date.parse(waiting.dueAt) - Date.now());
  } catch (err) {
    logger.error({ err, ctx: { taskId, queue: MINI_TOOL_SETTLEMENT_QUEUE } }, "mini_tool_settlement_enqueue_failed");
  }
}

/**
 * Write a planned run's charge onto its outputs' history rows once it is charged; an analysis has none. Every run of
 * the job that is not still waiting writes them, a rerun after the charge committed included, since the write sets the
 * same shares each time. A failed write is logged and the job still succeeds.
 * @param taskId - The run.
 * @returns Nothing once the rows are written, the run is found uncharged, or the failure is logged.
 * @throws {never} Failures are logged.
 */
async function writeChargedHistoryCredits(taskId: string): Promise<void> {
  try {
    const task = await taskService.getByIdInternal(taskId);
    if (task === null || task.taskType === "mini_tool_analysis" || task.billedCredits === null) return;
    await writePlannedHistoryCredits(taskId, task.billedCredits);
  } catch (err) {
    logger.error({ err, ctx: { taskId } }, "mini_tool_history_credits_failed");
  }
}

/**
 * Register expense recovery, install its durable discovery schedule and scan on startup.
 * @returns The worker drained by the application's existing graceful shutdown.
 * @throws {Error} When registration or scheduling prevents durable recovery.
 */
export async function startMiniToolSettlementWorker(): Promise<Worker<unknown>> {
  const config = getMiniToolsConfig().settlement;
  const queue = createQueue(MINI_TOOL_SETTLEMENT_QUEUE);

  /**
   * Deliver only the current SQL identity at its original precise due time.
   * @param current - The committed waiting period.
   * @returns Nothing after the delivery is accepted.
   * @throws {Error} When validation or Redis delivery fails; periodic discovery can recover it.
   */
  const enqueue = (current: DueMiniToolSettlement): Promise<void> => addMiniToolSettlement(queue, current, Date.parse(current.dueAt) - Date.now());

  const worker = createWorker<unknown>(MINI_TOOL_SETTLEMENT_QUEUE, async (job) => {
    try {
      if (job.name === MINI_TOOL_SETTLEMENT_DISCOVERY_JOB) {
        const request = miniToolSettlementDiscoverySchema.parse(job.data);
        const page = await listDueMiniToolSettlements({ limit: config.discovery_page_size, ...request });
        await Promise.all(page.items.map(enqueue));
        if (page.nextCursor !== null) await queue.add(MINI_TOOL_SETTLEMENT_DISCOVERY_JOB, { cursor: page.nextCursor }, RETENTION);
        return;
      }
      if (job.name !== MINI_TOOL_SETTLEMENT_JOB) throw new Error("Unknown mini-tool settlement job");
      const wake = miniToolSettlementWakeSchema.parse(job.data);
      const result = await runMiniToolSettlement(wake, (input) => lookupMiniToolConsumption(input, untilDeadline(Date.now() + config.lookup_timeout_ms)));
      if ("failure" in result) logger.error({ err: result.failure, ctx: wake }, "mini_tool_settlement_failed");
      // The recorded request stays pending; the credit-charge sweep settles it later.
      if (result.charge?.state === "settled" && "chargeFailure" in result.charge) {
        logger.error({ err: result.charge.chargeFailure, ctx: wake }, "mini_tool_settlement_charge_pending");
      }
      if (result.charge?.state !== "pending") await writeChargedHistoryCredits(wake.taskId);
      if (result.nextWake !== null) await enqueue(result.nextWake);
    } catch (err) {
      logger.error({ err, ctx: { jobId: job.id, name: job.name, data: job.data } }, "mini_tool_settlement_job_failed");
      throw err;
    }
  });
  worker.on("failed", (job, err) => {
    logger.error({ err, ctx: { jobId: job?.id, name: job?.name, data: job?.data } }, "mini_tool_settlement_delivery_failed");
  });
  try {
    await queue.upsertJobScheduler(MINI_TOOL_SETTLEMENT_DISCOVERY_JOB, { every: config.discovery_interval_ms }, {
      name: MINI_TOOL_SETTLEMENT_DISCOVERY_JOB, data: {}, opts: RETENTION,
    });
    await queue.add(MINI_TOOL_SETTLEMENT_DISCOVERY_JOB, {}, RETENTION);
    return worker;
  } catch (err) {
    logger.error({ err, ctx: { queue: MINI_TOOL_SETTLEMENT_QUEUE } }, "mini_tool_settlement_start_failed");
    await worker.close();
    throw err;
  }
}
