// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Node write-back safety net for jobs BullMQ judged dead (#1569 hole ②;
 * made cross-process in #1580 #6).
 *
 * `runTask`'s own failure paths emit the node failure write-back — but
 * they only run when the handler runs. Two death modes bypass them:
 *
 *   - the worker process crashed after `markRunning` (handler never
 *     finished, no catch executed);
 *   - stalled death: the job exceeded `maxStalledCount` and BullMQ moved
 *     it straight to failed without re-running the handler.
 *
 * In both, the task rows those nodes opened were never settled. This net
 * closes that.
 *
 * WHY CROSS-PROCESS (#1580 #6): the crashed-worker case CANNOT be handled
 * by that worker's own `worker.on('failed')` — a dead process runs no
 * callback. So the net is driven by BullMQ `QueueEvents` 'failed'
 * ({@link reclaimFailedJobById}), which every LIVE instance receives, so
 * some live instance always does the write-back. (Detecting the death is
 * BullMQ's own job: its stalled-checker — which needs at least one live
 * worker in the fleet to run `moveStalledJobsToWait` — moves a crashed
 * job to the failed set. If the WHOLE fleet is down nothing runs here, and
 * the rows sit until their budget is judged — which happens when somebody
 * reads that node's task list, #186 design §4.6.)
 *
 * Idempotent by construction: the write-back is the standard failure
 * outcome (the row marked failed, its counts republished) applied by the collab
 * task-listener; re-applying it to an already-idle node is harmless.
 */
import { logLines } from "@worker/services/log-lines.js";
import type { TaskFailureReason } from "@breatic/shared";
import type { getStreamRedis } from "@breatic/core";
import { logger, projectActivitiesRepo, publishActivityNew } from "@breatic/core";
import {
  RUN_STEP_JOB,
  runningSlotService,
  sceneTaskService,
  taskService,
  settleTaskForNode,
} from "@breatic/domain";
import { canvasSpaceDocName } from "@breatic/shared";
import {
  generationMetadata,
  cellsOf,
  missingOf,
  nodeResultsFrom,
  type PersistedOutput,
} from "@worker/handlers/persisted-output.js";
import {
  billWaitingTask,
  deliverWaiting,
  logLostRunCosts,
  mediaKindForActivity,
  recordGenerationForNodes,
  writeBilledHistoryCredits,
  releaseRunHold,
  runContextOf,
  settleSceneRow,
  type TaskJobData,
} from "@worker/handlers/dispatch.js";
import { costWaitOf } from "@worker/handlers/cost-wait.js";
import { storedFailure } from "@worker/handlers/stored-failure.js";
import { isTranscription } from "@worker/handlers/transcribe-question.js";
import type { MiniToolAnalysisJob, MiniToolExecutionJob } from "@breatic/domain";
import { MINI_TOOL_ANALYSIS_JOB } from "@breatic/shared/mini-tools";
import { MINI_TOOL_DELIVERY_JOB, MINI_TOOL_DELIVERY_DISCOVERY_JOB, type MiniToolDeliveryWake, type MiniToolDeliveryDiscovery } from "@breatic/core";
import { finishMiniToolAnalysisAndNotify } from "@worker/handlers/mini-tool/analysis-completion.js";
import { recoverPlannedRun } from "@worker/handlers/mini-tool/recover-planned-run.js";
import { abandonUnresolvedModelSteps } from "@worker/handlers/mini-tool/run-end.js";

/**
 * End a running analysis no job will pick up again (inner#2048 execution design §12.3, §12.4): its unresolved model steps are
 * abandoned, then it ends `analysis_failed` with the `tool_failed` task row code.
 * @param taskId - The analysis.
 * @param streamRedis - The task-event stream connection.
 * @throws {Error} When a step's end or the analysis's commit fails.
 */
export async function endLostAnalysis(taskId: string, streamRedis: ReturnType<typeof getStreamRedis>): Promise<void> {
  await abandonUnresolvedModelSteps(taskId, "failed");
  await finishMiniToolAnalysisAndNotify(taskId, { kind: "error", error: { code: "analysis_failed", message: "tool_failed" } }, streamRedis);
}

/** Minimal failed-job shape (BullMQ `Job` narrowed to what we read). */
export interface FailedJobLike {
  data: TaskJobData | MiniToolAnalysisJob | MiniToolExecutionJob | MiniToolDeliveryWake | MiniToolDeliveryDiscovery;
  name?: string;
  /**
   * Terminal-completion timestamp (epoch ms). BullMQ sets `finishedOn` for
   * EVERY terminal failure and ONLY terminal failures — verified against
   * bullmq@5.30.0 source: `moveToFailed`'s non-retry branch assigns
   * `this.finishedOn` (retry branches leave it undefined), and the
   * stalled-death path (`moveStalledJobsToWait-9.lua`, HMSET finishedOn)
   * sets it too WITHOUT incrementing attemptsMade. So `finishedOn` is the
   * reliable "no more retries" signal across both paths; `attemptsMade`
   * is NOT (a stalled death leaves it un-incremented).
   */
  finishedOn?: number;
}

/**
 * Emit the standard failure write-back for every target node of a job
 * that has FINALLY failed (no retries remaining).
 *
 * Best-effort per node: a publish failure on one node is swallowed so the
 * remaining nodes still get their write-back (the caller logs; the collab
 * budget is what ends the row either way).
 * @param streamRedis - Redis client for the stream DB.
 * @param job - The failed job (undefined when BullMQ lost the job reference).
 * @param reason - BullMQ failure reason, embedded in the node error message.
 * @returns the number of nodes a write-back was successfully published for.
 */
export async function cleanupFailedJobNodes(
  streamRedis: ReturnType<typeof getStreamRedis>,
  job: FailedJobLike | undefined,
  reason: string,
): Promise<number> {
  if (!job) return 0;
  if (job.name === MINI_TOOL_DELIVERY_JOB || job.name === MINI_TOOL_DELIVERY_DISCOVERY_JOB) return 0;
  // A run step's release job settles nothing: a take that failed for good leaves the step waiting, and the sweep
  // releases it again (inner#2193).
  if (job.name === RUN_STEP_JOB) return 0;
  if ("deliveryVersion" in job.data || !("taskId" in job.data)) throw new Error("Delivery cleanup requires its original job name");
  // Only reclaim on a TERMINAL failure. BullMQ's 'failed' event also fires
  // for retryable attempts (worker.js emits after every moveToFailed) — and
  // writing idle then would fight the upcoming retry. `finishedOn` is set
  // iff the job is truly done (both the processJob non-retry branch and the
  // stalled-death Lua set it; a pending retry leaves it undefined). The
  // earlier `attemptsMade < attempts` gate was WRONG: a stalled death — the
  // primary case this net targets — moves to failed WITHOUT incrementing
  // attemptsMade, so that gate skipped exactly the deaths it should catch.
  if (!job.finishedOn) return 0;

  if (job.name === MINI_TOOL_ANALYSIS_JOB) {
    // BullMQ's reason is in its own words, so it only goes to the log; the record holds the tool_failed code (§12.3).
    logger.warn({ ctx: { taskId: job.data.taskId, reason } }, "mini_tool_analysis_job_failed");
    await endLostAnalysis(job.data.taskId, streamRedis);
    return 1;
  }
  if ("executionKind" in job.data) {
    if (job.name !== "execute-mini-tool" || job.data.executionKind !== "planned" || job.data.source !== "mini_tool") {
      throw new Error("Planned recovery requires its original queue discriminator");
    }
    // A planned run alone decides its end (frames-split §7.19); what this cannot end is left to the sweep.
    try {
      await recoverPlannedRun(job.data.taskId);
    } catch (err) {
      logger.error({ err, ctx: { taskId: job.data.taskId, reason } }, "mini_tool_execution_recovery_failed");
    }
    return 1;
  }
  if ("hostNodeId" in job.data) throw new Error("Analysis recovery requires its execution discriminator");
  let task = null as Awaited<ReturnType<typeof taskService.getByIdInternal>>;
  try {
    task = await taskService.getByIdInternal(job.data.taskId);
  } catch (err) {
    // Best-effort: fall through to the standard failure write-back below.
    logger.warn({ err, taskId: job.data.taskId }, "crash_net_task_read_failed");
  }

  // A task completed and waiting on its cost, whose own job will not come back
  // (inner#1743): delivered if its run never did, then billed on what is known
  // and what its lookups found so far. Its hold is released by that charge.
  // Nothing comes after this net, so a delivery that fails is logged and the
  // task is billed all the same, and each write after the charge is tried.
  const waiting = task && !task.billedAt ? costWaitOf(task.result) : null;
  if (task && waiting !== null) {
    const run = runContextOf(job.data, streamRedis);
    const result = task.result ?? {};
    const durationMs = task.durationMs ?? undefined;
    let wait = waiting.wait;
    try {
      wait = await deliverWaiting(run, job.data.taskType, result, durationMs, waiting.wait);
    } catch (err) {
      logger.error({ err, taskId: job.data.taskId }, "crash_net_waiting_delivery_failed");
    }
    try {
      await billWaitingTask(run, job.data.taskType, result, durationMs, wait, waiting.pending, "last");
    } catch (err) {
      // The billing commit itself failed: the task stays unbilled and its hold expires.
      logger.error({ err, taskId: job.data.taskId }, "crash_net_waiting_billing_failed");
    }
    return run.nodeIds.length;
  }

  // The run is over whatever it was, so what was held for it is free again
  // (inner#1611). Released before the canvas checks below, which only decide
  // what the nodes are told. A release that fails leaves the hold to expire.
  // A task that did not bill ends here for good, waiting or running, under
  // its person's running-slot lock (inner#1968): the task fails, its holds
  // are released in one commit, and every row it still has
  // open ends failed, so the slot it held is free at once.
  // The same exit the handler's own failure path uses, so a lane whose causes
  // are stored as codes keeps storing codes: a user opens a node's list in
  // their own language, and BullMQ's sentence is in one.
  let failure: string | undefined;
  // Held narrowed: the closure below does not keep the narrowing of `job.data`.
  const taskData = job.data;
  /**
   * The stored cause, worked out once and only for a task that did not bill.
   * @returns The cause.
   */
  const failureOf = (): string => (failure ??= storedFailure(
    taskData.taskType,
    new Error(`Task failed: ${reason}`),
    isTranscription(taskData.params ?? {}) ? { reading: "transcribe" } : {},
  ));
  // Whether the task and every row it had open are ended already.
  let rowsEnded = false;
  // Whether this net is what failed the task: a run that ended by itself has logged its costs.
  let failedHere = false;
  if (task?.billedAt) {
    await releaseRunHold(job.data.taskId, job.data.userId);
  } else {
    try {
      const ended = await runningSlotService.failTask(job.data.taskId, failureOf());
      for (const err of ended.publishFailures) logger.warn({ err, taskId: job.data.taskId }, "crash_net_counts_publish_failed");
      rowsEnded = true;
      failedHere = ended.failed;
    } catch (err) {
      logger.error({ err, taskId: job.data.taskId }, "crash_net_task_fail_failed");
      await releaseRunHold(job.data.taskId, job.data.userId);
    }
  }
  if (failedHere) {
    try {
      await logLostRunCosts(job.data, task?.result);
    } catch (err) {
      logger.error({ err, taskId: job.data.taskId }, "crash_net_costs_log_failed");
    }
  }

  const { projectId, spaceId, targetNodeIds, sceneRowId } = job.data;
  if (!projectId) return 0;

  // #1618 A / adversarial hole ①: a task that billed (Stage 3) then
  // TERMINALLY failed before Stage-4 recorded still has a persisted, charged
  // result on the task row. Re-record it to node_history + emit a SUCCESS
  // write-back rather than stamping 'failed' over a paid result — otherwise
  // the user is charged for a generation with no history entry and a "failed"
  // node. Terminal (no retry left) → recording is best-effort; a total-DB
  // outage that outlasts the whole retry chain leaves the row unwritten — the
  // task-row reconcile sweep (#1621) is the final backstop for that infra
  // boundary. The task fetch is wrapped so a lookup error just falls through
  // to the standard failure write-back.
  const billedResult = task?.billedAt
    ? (task.result as {
        model?: string;
        cost?: number;
        notice?: unknown;
        outputs?: PersistedOutput[];
      } | null)
    : null;
  // A 3D Space's generation (inner#1691) holds its result on the Space's own
  // row rather than on a node, and recovers the same way.
  const nodeIds = targetNodeIds ?? [];
  if (
    task?.billedAt &&
    spaceId &&
    (nodeIds.length > 0 || sceneRowId !== undefined) &&
    billedResult?.outputs
  ) {
    const outputs = billedResult.outputs;
    // #1622: this is the SECOND billed-then-crashed recovery path (the first is
    // the dispatch.ts redelivery). Thread the same preview + ACTUAL billed
    // credits so a crash-net recovered success row is not preview-less /
    // credit-less / modality-generic. Sources: the persisted outputs + billed
    // credits, kind derived from the job's taskType.
    const previewKind = mediaKindForActivity(job.data.taskType);
    try {
      await projectActivitiesRepo.upsertGenerationSucceeded({
        projectId,
        actorUserId: task.userId,
        type: "generation:succeeded",
        spaceId: spaceId ?? null,
        nodeId: nodeIds.length === 1 ? nodeIds[0] : null,
        taskId: job.data.taskId,
        payload: {
          source: job.data.source ?? "task",
          executedOn: "backend",
          outputCount: outputs.length,
          ...(previewKind !== undefined && { kind: previewKind }),
          ...(outputs[0]?.url !== undefined && { fileUrl: outputs[0].url }),
          ...(outputs[0]?.cover_url !== undefined && {
            thumbnailUrl: outputs[0].cover_url,
          }),
          ...(task.billedCredits != null && { credits: task.billedCredits }),
        },
      });
      await publishActivityNew(projectId);
    } catch (err) {
      // Best-effort activity; the node re-record + write-back below is critical.
      logger.error({ err, taskId: job.data.taskId, projectId }, "crash_net_success_activity_failed");
    }
    if (sceneRowId !== undefined) {
      await settleSceneRow(job.data.taskId, sceneRowId, sceneTaskService.generationOutcome(billedResult));
      return 0;
    }
    await recordGenerationForNodes(
      streamRedis,
      canvasSpaceDocName(projectId, spaceId),
      {
        projectId,
        userId: task.userId,
        taskId: job.data.taskId,
        taskType: job.data.taskType,
        // The credits are the same figure the activity row above carries:
        // what the run was billed. `billedResult.cost` is the dollars the
        // service charged us, a hundred times smaller and a different unit.
        metadata: generationMetadata({
          reportedModel: billedResult.model,
          jobModel: job.data.model,
          credits: task.billedCredits ?? undefined,
          durationMs: task.durationMs ?? undefined,
          params: task.params,
          toolId: job.data.source === "mini_tool" ? job.data.toolId : undefined,
        }),
      },
      nodeResultsFrom(nodeIds, outputs, cellsOf(task.result), missingOf(task.result)),
    );
    // A task billed after waiting on its cost wrote its rows with the part
    // known then (inner#1743); they carry the billed amount from here on.
    const waited = costWaitOf(task.result);
    if (waited !== null) {
      try {
        await writeBilledHistoryCredits(job.data.taskId, task.result, waited.pending, task.billedCredits ?? 0, nodeIds);
      } catch (err) {
        logger.error({ err, taskId: job.data.taskId }, "crash_net_billed_credits_write_failed");
      }
    }
    return nodeIds.length;
  }

  // Crash-net activity row: the worker that died never reached its
  // in-handler failure path, so the feed would silently lose the
  // outcome. FAILURE is non-authoritative — insert-if-absent NEVER
  // overwrites a generation:succeeded row (a task that billed + produced
  // output but crashed before its Stage-4 activity write is corrected to
  // succeeded on redelivery, and this crash-net row must not clobber
  // that). Every live instance runs this per failed job; the conflict
  // makes the redundant writes no-ops.
  try {
    const inserted = await projectActivitiesRepo.insertGenerationFailedIfAbsent({
      projectId,
      actorUserId: job.data.userId,
      type: "generation:failed",
      spaceId: spaceId ?? null,
      nodeId:
        targetNodeIds && targetNodeIds.length === 1 ? targetNodeIds[0] : null,
      taskId: job.data.taskId,
      payload: {
        source: job.data.source ?? "task",
        ...(job.data.toolId !== undefined && { toolName: job.data.toolId }),
        executedOn: "backend",
        errorMessage: `Task failed: ${reason}`,
      },
    });
    if (inserted) await publishActivityNew(projectId);
  } catch (err) {
    // The node write-backs below are the critical part, so this moves on.
    // Nothing above catches this, so the reason is written here or nowhere.
    logger.warn(
      { err, taskId: job.data.taskId, projectId },
      "failed-job activity record failed",
    );
  }
  if (!spaceId) return 0;
  // Ended above, under the person's running-slot lock; what follows settles the rows only when that failed.
  if (rowsEnded) return targetNodeIds?.length ?? 0;
  if (sceneRowId !== undefined) {
    // The row is read in each member's own language, so it holds our code.
    await settleSceneRow(job.data.taskId, sceneRowId, { outcome: "failed", errorMessage: "internal" satisfies TaskFailureReason });
    return 0;
  }
  if (!targetNodeIds || targetNodeIds.length === 0) return 0;

  const docName = canvasSpaceDocName(projectId, spaceId);
  let emitted = 0;
  for (const nodeId of targetNodeIds) {
    try {
      // The row this run opened on that node (#186, design §3.6).
      const settled = await settleTaskForNode(streamRedis, docName, {
        taskId: job.data.taskId,
        nodeId,
        outcome: "failed",
        errorMessage: failureOf(),
      });
      logLines(settled?.releaseFailures ?? [], { taskId: job.data.taskId, nodeId });
      emitted++;
    } catch (err) {
      // Continue with the remaining nodes: a node this misses keeps its row
      // counting until somebody opens its task list, which harvests the row
      // against its budget and republishes the counts (#186 §4.6). This is
      // the last thing that will touch these rows, so the reason is written
      // here or nowhere.
      logger.warn(
        { err, taskId: job.data.taskId, nodeId, reason },
        "node_task settle (crash net) failed",
      );
    }
  }
  return emitted;
}

/** Read-side queue shape: fetch a job by id (satisfied by BullMQ `Queue`). */
export interface JobFetcher {
  /**
   * Fetch a job by id, or `undefined` if it no longer exists. Terminally
   * failed jobs are retained by `removeOnFail.age` (24h, see
   * `defaultJobOpts`), so a job is fetchable right after its failure event.
   */
  getJob(jobId: string): Promise<FailedJobLike | undefined>;
}

/**
 * Cross-process failed-job write-back (#1580 #6). BullMQ `QueueEvents`
 * 'failed' delivers only `{ jobId, failedReason }` — NOT the job payload —
 * to every LIVE instance. This handler re-fetches the job (retained by
 * `removeOnFail`) for its `data` + terminal `finishedOn`, then delegates to
 * {@link cleanupFailedJobNodes} (which no-ops unless the failure is
 * terminal).
 *
 * Runs once per subscribed instance per failed job (QueueEvents broadcasts):
 * the write-back is idempotent: `settle` moves a row only while it is still
 * running. That redundancy is the price of crash-resilience —
 * the instance whose worker died runs no callback, but every OTHER live
 * instance still cleans the node up.
 * @param queue - Read-side fetcher (a BullMQ `Queue`) resolving the job id.
 * @param streamRedis - Redis client for the stream DB.
 * @param jobId - The failed job's id from the `QueueEvents` 'failed' event.
 * @param reason - BullMQ failure reason, embedded in the node error message.
 * @returns the number of nodes a write-back was successfully published for.
 */
export async function reclaimFailedJobById(
  queue: JobFetcher,
  streamRedis: ReturnType<typeof getStreamRedis>,
  jobId: string,
  reason: string,
): Promise<number> {
  const job = await queue.getJob(jobId);
  return cleanupFailedJobNodes(streamRedis, job, reason);
}
