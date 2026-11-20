// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * BullMQ job handlers for task execution.
 *
 * Three execution paths:
 * 1. Mini-tool → a model run on Cloudflare (an ai_ instance), or a container job
 * 2. Understand → media analysis / ASR
 * 3. Generation → a model run on Cloudflare (an ai_ instance)
 *
 * Anything else throws.
 */


import { DelayedError, type Job } from "bullmq";
import { runContainerJob } from "@worker/handlers/container/run-container-job.js";
import {
  assertBeforeDeadline,
  completionMessageSchema,
  DeadlinePassed,
  workflowInstanceId,
  type AigcCostMessage,
  type AigcResultMessage,
  type CompletionWaiter,
  type MiniToolJobOutput,
  type StorageReport,
} from "@breatic/shared";
import { StillRunning } from "@worker/handlers/still-running.js";
import { readRemoteWithRetries, resumeAtFor } from "@worker/handlers/final-check.js";
import { taskDeadline } from "@worker/handlers/task-deadline.js";
import { withUnderstandSlot } from "@worker/handlers/understand-slots.js";
import { getNodeTaskConfig, getStreamRedis, getWorkerConfig, projectActivitiesRepo, publishActivityNew, publishSpaceTasksChanged } from "@breatic/core";
import { reportCollaboratorFirstAction, runWithConsent } from "@breatic/core";
import { getStorageAdapter, getUnderstandConfig, getAgentConfig } from "@breatic/core";
import { costSchema, costsOf, NoUpstreamAvailable, type Cost } from "@breatic/provider";
import { failureOutcome, taskRepo, taskService, upstreamCloneRepo, upstreamStepRepo } from "@breatic/domain";
import { openAigcOutputs, settleMeasuredUpload, type AigcOutputKind } from "@breatic/domain";
import { creditHoldService, creditLotService, toChargeCredits } from "@breatic/domain";
import { modelCatalog, nodeHistoryService, sceneTaskService } from "@breatic/domain";
import {
  assetRepo,
  assetService,
  createUsageRecorder,
  handOffLookups,
  settleTaskForNode,
  readingLimitsUntil,
  understandMediaAt,
  understandMediaInBatches,
  openLongMediaBatchOperation,
  advanceLongMediaSegmentation,
  UnderstandRefused,
  UNDERSTAND_PINS,
} from "@breatic/domain";
import type { UsageRecorder } from "@breatic/domain";
import {
  AnsweredNothing,
  CutShort,
  StoppedPartWay,
  TranscriptionBlocked,
  verdictStands,
} from "@worker/handlers/understand-failure.js";
import { storedFailure } from "@worker/handlers/stored-failure.js";
import { storeBytes, storeFromUrl } from "@worker/handlers/backend-upload.js";
import { resolveRegisteredProjectMedia } from "@worker/services/project-media.service.js";
import {
  generationMetadata,
  nodeResultsFrom,
  storedAsOutput,
  type PersistedOutput,
} from "@worker/handlers/persisted-output.js";
import type { BackendUploadContext } from "@breatic/domain";
import { canvasSpaceDocName, NO_CONSENT, type ConsentSnapshot, type GenerationSource } from "@breatic/shared";
import { catalogEntryOf, isModelTool, miniToolById, modelOf } from "@breatic/shared/mini-tools";
import type { NodeTaskResult, TaskEntity, TaskFailureReason } from "@breatic/shared";
import { logger } from "@breatic/core";
import { launchSpecFor, type LaunchSpec } from "@worker/handlers/model-task.js";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { createAiInstance, readAiInstance, restartAiInstance, terminateAiInstance } from "@worker/handlers/aigc/ai-instance.js";
import type { CatalogModality } from "@worker/handlers/model-params.js";
import {
  billedCredits,
  costWaitOf,
  holdUntil,
  lastLookup,
  lookUp,
  nextLookupAt,
  openWait,
  pricedCosts,
  unanswered,
  type CostWait,
  type RecordAs,
  type WaitingCost,
} from "@worker/handlers/cost-wait.js";
import { understandQuestion } from "@worker/handlers/understand-question.js";
import {
  isTranscription,
  transcribeQuestion,
} from "@worker/handlers/transcribe-question.js";
import { reportFirstGeneration } from "@worker/handlers/first-generation.js";
import { settleChargeLogged } from "@worker/handlers/settle-charge.js";

/** The task types that run a catalog model. */
const MODEL_TASK_TYPES: ReadonlySet<string> = new Set(["image", "audio", "video", "tts", "three_d"]);

/** What a run produced and what it cost, as the completion reads it. */
export interface RunProduce {
  /** The outputs and whatever else the run reported. */
  result: Record<string, unknown>;
  /** The credits of what is known of its cost. */
  credits: number;
  /** Costs no upstream has billed yet; the task waits on them before it is billed. */
  pending: Extract<Cost, { state: "pending" }>[];
  /** The upstream that served a model run, which the charge names. */
  servedBy?: string;
  /** For a reading: how its pending calls are recorded once looked up. */
  recordAs?: RecordAs;
}

/** Job data shape from BullMQ. */
export interface TaskJobData {
  taskId: string;
  taskType: string;
  userId: string;
  /**
   * The requesting browser's analytics consent when the task was queued
   * (inner#1442 §4.4.5). Absent on jobs queued before it existed; read as no consent.
   */
  analyticsConsent?: ConsentSnapshot;
  /**
   * Project the task is scoped to. Required for any task that writes
   * back to a canvas node (v10: every canvas-bound mini-tool / AIGC
   * task is project + Space scoped). Optional only for legacy paths
   * that do not bind to a canvas node — those skip
   * task-counts emission entirely.
   */
  projectId?: string;
  /**
   * Space within the project the task targets. v10 multi-doc: the
   * worker writes results to `project-{projectId}/canvas-{spaceId}`.
   * Required when `projectId` is set; canvas-bound tasks must
   * always carry both. Producer is `server/routes/canvas.ts` /
   * `server/routes/mini-tools.ts`.
   */
  spaceId?: string;
  params: Record<string, unknown>;
  model?: string;
  /** Which lane queued this run, as the activity feed files it. */
  source?: GenerationSource;
  /** The registry id of the mini-tool this job runs (`source: "mini_tool"`). */
  toolId?: string;
  /** The stored object a container tool reads. */
  sourceKey?: string;
  /** The stored objects a join reads after its source, in order (inner#1825 §6.4). */
  extraKeys?: string[];
  /**
   * Target canvas node IDs whose task rows this run settles.
   * Length === 1 for single-output ops; length === N for multi-output ops
   * (e.g., split image → 4 nodes). Absent for tasks not bound to any canvas
   * node (understand).
   */
  targetNodeIds?: string[];
  /**
   * The 3D Space's own row a 3D generation settles (inner#1691), in place of
   * a node: the submit route opened it and queues the job with no target node.
   */
  sceneRowId?: string;
  /**
   * Execution mode (spec §10.13 / §10.15). Required — producer (server
   * routes) must always declare intent.
   *
   * When `'overwrite'`, the server already SETNX-locked the (single)
   * target node before enqueuing this job. The worker:
   *   1. Verifies the lock value still matches `taskId` before publishing
   *      results (TTL-expiry / reclaim defense, spec §10.15.5).
   *   2. Releases the lock in `finally` (compare-and-delete via the helper).
   *
   * `'append'` flows skip the lock entirely (the new sibling has a fresh
   * UUID, no contention possible).
   */
  mode: "append" | "overwrite";
  /**
   * The retry the log lines were last written for, counted as `attemptsMade`
   * plus `stalledCounter`. A run that waits on its upstream is picked up again
   * and again within one retry; the lines describe a retry, so each retry
   * writes them once.
   */
  retryReported?: number;
  /**
   * The ai_ instance's latest result or cost message, written here by the pull loop before it promotes the job
   * (#1532 design 4.2, 4.7); cleared once the task's conclusion from it is committed.
   */
  callbackMessage?: unknown;
}

/**
 * Whether a failure in the currently-running attempt leaves no retry
 * (#1580 adversarial fix: retryable close self-fences the retry). BullMQ
 * retries while `attemptsMade + 1 < opts.attempts` (bullmq 5.81.3 job.js
 * shouldRetryJob), and `attemptsMade` counts failed attempts only: a job
 * moved back to delayed and picked up again keeps it. A terminal outcome may
 * only be settled on a terminal attempt: settling a retryable failure marks
 * the row failed while the retry is still to come, and the user sees that
 * failure sitting on a task the next attempt goes on to finish. Defensive: a
 * missing attemptsMade counts as terminal — settling a possibly-early
 * failure is the safer failure mode, since a row this settles is one `settle`
 * refuses to move again, while suppressing the only settle leaves the row
 * running until its budget is judged.
 * @param job - The BullMQ job (attempt counters + retry allowance).
 * @returns true when no further retries will follow this attempt.
 */
export function isTerminalAttempt(
  job: Pick<Job<TaskJobData>, "attemptsMade" | "opts">,
): boolean {
  const failed = job.attemptsMade ?? Number.MAX_SAFE_INTEGER;
  return failed + 1 >= (job.opts?.attempts ?? 1);
}

/**
 * Zombie fence for the billing critical section (#1580 adversarial
 * residual: BullMQ double-live). A worker whose event loop stalled past
 * `lockDuration` is judged dead — the job is re-queued (or terminally
 * failed, with the crash net reclaiming the node) — but the stalled
 * handler itself may REVIVE and keep running. It must never touch money: its
 * settle only moves a row that is still running, so a row the crash net has
 * already ended ignores it — while a second charge has nothing but `billed_at`
 * standing in its way.
 *
 * BullMQ's per-attempt job lock IS the fencing token: `job.extendLock`
 * atomically re-asserts ownership (Lua: lock value === token → renew for
 * `durationMs` + remove from the stalled set → 1; anything else → 0,
 * source-verified in bullmq 5.30). A 1 therefore guarantees exclusive
 * ownership for the next `durationMs` — ample for the milliseconds of
 * bill + publish that follow; the existing `billed_at` CAS still backstops
 * double-charges. Transport errors propagate (the BullMQ retry chain owns
 * infra failures — a fence that cannot be evaluated must not silently
 * pass OR silently abort a healthy attempt).
 * @param job - The BullMQ job (its `extendLock` re-asserts the lock).
 * @param token - This attempt's lock token (2nd Processor argument). A
 *   real Worker always passes it; token-less direct invocations happen
 *   only outside the queue, where no stall judge (and thus no zombie)
 *   exists — the fence is skipped.
 * @param durationMs - Lock extension window (the configured lockDuration).
 * @returns true when this execution still exclusively owns the job.
 */
export async function verifyJobLockOwnership(
  job: Pick<Job<TaskJobData>, "extendLock">,
  token: string | undefined,
  durationMs: number,
): Promise<boolean> {
  if (token === undefined) return true;
  return (await job.extendLock(token, durationMs)) === 1;
}

/**
 * Settle this run's row on every target node as failed or expired, isolating each one
 * (#1580 adversarial fix: a stream hiccup on node K must not skip nodes
 * K+1..N, and must never escape into BullMQ's retry machinery for a task
 * already marked failed). Best-effort for the same reason: the job is
 * already over, and a node whose count did not update is repaired by the
 * next state change on it.
 * @param streamRedis - Redis client for the stream DB.
 * @param docName - Canvas doc the nodes live in.
 * @param nodeIds - Target nodes whose rows settle.
 * @param errorMessage - Human-readable failure reason.
 * @param taskId - The job whose row on each node settles.
 * @param outcome - `expired` when the run ran out of its two hours, else `failed`.
 */
async function settleFailedBestEffort(
  streamRedis: ReturnType<typeof getStreamRedis>,
  docName: string,
  nodeIds: string[],
  errorMessage: string,
  taskId: string,
  outcome: FailedOutcome,
): Promise<void> {
  for (const nodeId of nodeIds) {
    try {
      await settleTaskForNode(streamRedis, docName, {
        taskId,
        nodeId,
        outcome,
        errorMessage,
      });
    } catch (err) {
      logger.warn({ err, nodeId, taskId }, "node_task settle (failure) failed");
    }
  }
}

/**
 * Resolve the Yjs canvas-doc name for a job, or return null when the
 * job is not bound to a canvas (no projectId / no spaceId — those
 * tasks never settle a task row).
 *
 * Centralises the v10 multi-doc rule in one place: every site that
 * formerly called `projectDocName(projectId)` now goes through
 * here, guaranteeing the spaceId arrives at the doc-name builder.
 * @param projectId - Project the task is scoped to, or undefined for non-canvas tasks
 * @param spaceId - Space within the project the result is written to, or undefined for non-canvas tasks
 * @returns The `project-{projectId}/canvas-{spaceId}` doc name, or null when either id is missing
 */
function resolveCanvasDocName(
  projectId: string | undefined,
  spaceId: string | undefined,
): string | null {
  if (!projectId || !spaceId) return null;
  return canvasSpaceDocName(projectId, spaceId);
}

/**
 * Process a task job from the BullMQ queue.
 *
 * Billing policy (AIGC, non-text-generation):
 *   1. The user is charged **only** when the file is successfully
 *      persisted to permanent storage (OSS / S3 / local).
 *   2. Provider invocation may be retried (network blips, 429, etc.).
 *   3. Once the provider has returned a result, retries are forbidden
 *      — if BullMQ redelivers this job after `providerResultUrl` was
 *      recorded, we mark the task failed immediately and return.
 *   4. Each successful completion charges exactly once: the `tasks.billed_at`
 *      CAS and the task's charge request commit together in
 *      `markCompletedAndBill`, and the request is settled once (inner#1617).
 *
 * Execution stages:
 *   [re-entry guard] → [provider call] → [record providerResultUrl]
 *   → [persist to storage] → [complete + request charge] → [settle charge]
 *
 * Errors before the provider result is recorded cause BullMQ to retry
 * the job. Errors after (persist failure, markCompleted failure) cause
 * the task to be marked failed with **no charge** — the user can re-run
 * from scratch if they want the result.
 * @param job - BullMQ job with TaskJobData payload
 * @returns Result dict on success, or a failure status marker
 */
/**
 * A run as every way out of it names it, from the job that carries it.
 * @param data - The job's data.
 * @param streamRedis - Redis client for the stream DB.
 * @returns The run.
 */
export function runContextOf(data: TaskJobData, streamRedis: ReturnType<typeof getStreamRedis>): RunContext {
  return {
    streamRedis,
    taskId: data.taskId,
    projectId: data.projectId,
    spaceId: data.spaceId,
    canvasDocName: resolveCanvasDocName(data.projectId, data.spaceId),
    // targetNodeIds from job payload; empty for tasks not bound to any canvas node.
    nodeIds: data.targetNodeIds ?? [],
    userId: data.userId,
    model: data.model,
    params: data.params,
    source: data.source,
    toolId: data.toolId,
    sceneRowId: data.sceneRowId,
  };
}

/**
 * Public entry called by the BullMQ worker.
 *
 * A node carries several tasks at once (#186), so a job claims nothing on
 * the node it writes to: every task reaches an end of its own and the user
 * decides on the node's task list which result to keep.
 * @param job - BullMQ job carrying the TaskJobData payload to execute
 * @param token - This attempt's lock token (2nd Processor argument);
 *   threaded to the zombie fence before the billing critical section
 * @returns The result dict on success, or a failure status marker (e.g. `{ failed: true, reason }`)
 */
export async function runTask(
  job: Job<TaskJobData>,
  token?: string,
): Promise<Record<string, unknown>> {
  return await runWithConsent(job.data.analyticsConsent ?? NO_CONSENT, () => runTaskBody(job, token));
}

/**
 * Note a retry once. A pickup that follows a failed attempt, or a worker that
 * stalled mid-run, is a retry; the pickups after it are the run coming back
 * to its waiting work, and say nothing new. A delayed re-queue moves neither
 * count.
 * @param job - The job, whose data records the attempt last reported.
 * @returns Whether this pickup starts a retry.
 */
async function reportRetryOnce(job: Job<TaskJobData>): Promise<boolean> {
  const round = job.attemptsMade + job.stalledCounter;
  if (round <= (job.data.retryReported ?? 0)) return false;
  await job.updateData({ ...job.data, retryReported: round });
  return true;
}

/**
 * Internal task execution body, called through the public {@link runTask}.
 * @param job - BullMQ job carrying the TaskJobData payload to execute.
 * @param token - This attempt's BullMQ lock token, for the zombie fence.
 * @returns The result dict on success, or a failure status marker (e.g. `{ failed: true, reason }`)
 */
async function runTaskBody(
  job: Job<TaskJobData>,
  token?: string,
): Promise<Record<string, unknown>> {
  const { taskId, taskType, userId, projectId, spaceId, params, model, source, toolId, sourceKey, extraKeys, sceneRowId } = job.data;
  const streamRedis = getStreamRedis();
  // What every way out of this run says about itself. Each exit adds the two
  // things only it knows: what to say, and whether this is the last word.
  const runEnd = runContextOf(job.data, streamRedis);
  const { canvasDocName, nodeIds } = runEnd;
  // ─── Re-entry guard ───────────────────────────────────────────────
  // Two cases where BullMQ might redeliver a job we've already touched:
  //
  //   (a) billed_at is already set → the task completed successfully
  //       on a previous run. Idempotent no-op: preserve status and
  //       return the stored result. DO NOT mark failed — that would
  //       overwrite a legitimate `completed` status.
  //
  //   (b) provider_result_url is set but billed_at is not → the
  //       provider was invoked on a previous run but the task never
  //       reached the billing step (Worker crashed during persist,
  //       markCompletedAndBill failed, etc). Per policy, no further
  //       retries — mark failed and release the node without charging.
  const existing = await taskService.getByIdInternal(taskId);
  if (existing?.billedAt) {
    logger.info(
      { taskId, billedCredits: existing.billedCredits },
      "Task already completed + billed; returning stored result",
    );
    // A crash between completing the task and settling its charge leaves the
    // request pending and the run's hold standing, and this job now completes:
    // settle the request here, or release the hold when nothing is pending.
    await settleRunCharge({
      taskId,
      userId,
      projectId: projectId ?? null,
      wasFirst: false,
      creditsUsed: existing.billedCredits ?? 0,
    });
    // #1580 adversarial fix: a crash in the window between billing and the
    // Stage-4 publish leaves the node handling with a billed, persisted
    // result. On redelivery, RE-EMIT the done write-backs from the stored
    // result — idempotent (Y.Map LWW), and `settle` reports it landed for a
    // row already holding this outcome, so the redelivery publishes the
    // result that never reached the node.
    const storedResult = existing.result as {
      model?: string;
      credits?: number;
      notice?: unknown;
      outputs?: PersistedOutput[];
    } | null;
    const storedOutputs = storedResult?.outputs;
    if (canvasDocName && storedOutputs && nodeIds.length > 0 && projectId) {
      // #1618 hole ②: the prior run billed but may have crashed BEFORE the
      // Stage-4 node_history record. Re-record (idempotent) AND re-emit here
      // so a billed result is always recoverable from history — no matter
      // which failure path. Metadata comes from the persisted task row.
      await recordGenerationForNodes(
        streamRedis,
        canvasDocName,
        {
          projectId,
          userId,
          taskId,
          taskType,
          metadata: generationMetadata({
            reportedModel: storedResult?.model,
            jobModel: model,
            credits: existing.billedCredits ?? undefined,
            durationMs: existing.durationMs ?? undefined,
            params,
            toolId: source === "mini_tool" ? toolId : undefined,
          }),
        },
        nodeResultsFrom(nodeIds, storedOutputs),
        { rethrowOnRecordFailure: true },
      );
      // A task billed after waiting on its cost wrote its rows with the part
      // known then (inner#1743); they carry the billed amount from here on.
      if (costWaitOf(existing.result) !== null) {
        await nodeHistoryService.updateGenerationCredits(taskId, existing.billedCredits ?? 0);
      }
    }
    // The 3D Space's row is settled from the stored output the same way.
    if (sceneRowId !== undefined) {
      await settleSceneRow(taskId, sceneRowId, sceneTaskService.generationOutcome(storedResult), { rethrow: true });
    }
    // #1580-parallel activity-feed fix: a crash between billing and the
    // Stage-4 activity write leaves the feed with no success row (or a
    // crash-net generation:failed one). Re-assert the success row on
    // every billed redelivery (upsert overwrites a stale failed row),
    // mirroring the node-writeback re-emit above.
    if (projectId) {
      await recordGenerationActivity({
        projectId,
        userId,
        taskId,
        succeeded: true,
        spaceId,
        nodeId: nodeIds.length === 1 ? nodeIds[0] : null,
        source,
        toolName: toolId,
        model,
        // #1622 crash-redelivery: thread the same preview + what the run
        // consumed, so a recovered success row is not preview-less. Sources
        // differ from Stage-4 (no markCompletedAndBill here): outputs from
        // the stored result, credits from the persisted billedCredits.
        outputCount: storedOutputs?.length,
        kind: mediaKindForActivity(taskType),
        fileUrl: storedOutputs?.[0]?.url,
        thumbnailUrl: storedOutputs?.[0]?.cover_url,
        credits: existing.billedCredits ?? undefined,
      });
    }
    return (existing.result ?? { alreadyCompleted: true });
  }
  // A model run on Cloudflare: its output grants, once opened (#1532 design 4.7).
  const grants = existing === null ? null : outputGrantsOf(existing.result);
  // Completed and delivered, waiting on its upstream's bill (inner#1743).
  const waiting = existing === null ? null : costWaitOf(existing.result);
  if (existing !== null && waiting !== null) {
    const pickup = { job, token, runEnd, taskType, result: existing.result ?? {}, durationMs: existing.durationMs ?? undefined, ...waiting };
    // A model run on Cloudflare takes its costs from the instance's cost message, never looking them up itself.
    return grants === null ? await settleCostWait(pickup) : await settleCallbackCostWait(pickup);
  }
  // A failure that settled the task: only its closing effects are replayed (design 4.7 re-entry guard). A failure a
  // retry follows writes `failed` as well, and its retry runs.
  if (existing !== null && settledAtOf(existing.result)) {
    return await replaySettledFailure(runEnd, existing);
  }
  if (grants === null && existing?.providerResultUrl) {
    logger.warn(
      { taskId, providerResultUrl: existing.providerResultUrl },
      "BullMQ redelivered task after provider call but before billing; failing per no-retry policy",
    );
    await finishFailedRun({
      ...runEnd,
      // The row this lands on is read on a node, in whatever language the
      // user set. Which redelivery took which turn is the log's to say
      // — it says it right above — and what the user does next is send
      // it again, which is what this code says in their language.
      errorMessage: "internal" satisfies TaskFailureReason,
      settles: true,
    });
    return { failed: true, reason: "no_retry_after_provider" };
  }

  // A run picked up again (a retry, or a container job coming back for its
  // next read) is still the same run: markRunning keeps its first start.
  const startedAt = await taskService.markRunning(taskId, job.id ?? "", new Date());


  // ─── Stage 1: Run the work ────────────────────────────────────────
  // Errors here rethrow → BullMQ retries. A model run runs as an ai_ instance
  // on Cloudflare (#1532 design 4.7): the first pickup opens its grants and
  // starts the instance, and every later one reads what the instance said. A
  // run still going is not an error here: it goes back to the queue.
  let run: RunProduce | undefined;
  // A model run's launch and where its instance stands.
  let launch: ModelLaunch | null = null;
  let cloud: CloudStep | undefined;

  // Each paid call that may repeat writes its own duplicate-cost warning.
  const retryStarting = await reportRetryOnce(job);
  // A container job keeps its id from the first submit, so a pickup never submits it twice.
  const containerRun = source === "mini_tool" && toolId !== undefined && miniToolById(toolId)?.run.kind === "container";

  /**
   * A recorder for the agent run a reading makes (#296). A retried job opens
   * a fresh one under the same key: each attempt's calls were paid for, and
   * the task is charged once, by `markCompletedAndBill`, or, when a call's
   * cost is pending, once its lookups answer, by `markBilledAndCharge`.
   * @param feature - Which path this task runs.
   * @returns The recorder.
   */
  const recorderFor = (feature: "canvas_understand" | "canvas_transcribe"): UsageRecorder =>
    createUsageRecorder({
      operationKey: `task:${taskId}`,
      feature,
      actorUserId: userId,
      projectId: projectId ?? null,
      onMissingCost: (row) => logger.error({ row, taskId }, "agent_usage_cost_missing"),
    });

  // The work this job waits on names it, so its completion message wakes it.
  const waiter: CompletionWaiter = { queue: "tasks", jobId: job.id ?? taskId };
  // Set before any work runs, so every still-going answer below has it.
  let deadlineAt = Number.POSITIVE_INFINITY;
  // How long a still-going run goes back on the queue. A container job judges
  // its own deadline, with a grace for its last report.
  let delayUntil = Number.POSITIVE_INFINITY;
  try {
    deadlineAt = await taskDeadline(taskId, existing?.createdAt);
    if (!containerRun) delayUntil = deadlineAt;
    launch = modelLaunchOf(job.data);
    if (launch !== null) {
      cloud = await stepOnCloudflare({ job, launch, grants, waiter, deadlineAt });
    } else if (source === "mini_tool" && toolId) {
      run = await runMiniTool({
        toolId,
        params,
        ...(sourceKey !== undefined && { sourceKey }),
        ...(extraKeys !== undefined && { extraKeys }),
        userId,
        projectId,
        taskId,
        deadlineAt,
        waiter,
        lastAttempt: isTerminalAttempt(job),
      });
    } else if (taskType === "understand") {
      // A reading answers with one piece of text, and the row on the node it
      // was written for is the only thing that carries either the answer or a
      // cause back to the canvas. A run that named none would read the media,
      // bill for it, and answer into nowhere — so it is refused here, where
      // every door into this lane passes, rather than at one of them.
      if (nodeIds.length === 0) {
        throw new Error("understand: a reading must name the node it writes to");
      }
      assertBeforeDeadline(deadlineAt);
      // #1628 monitoring: a retried reading reads the media and calls the
      // service again, a POTENTIAL duplicate external cost. Written before the
      // reading place, which may send the run back to the queue.
      if (retryStarting) {
        logger.warn(
          { taskId, taskType, attempt: job.attemptsMade + 1 },
          "provider_reinvoked_on_retry_potential_duplicate_cost",
        );
      }
      const feature = isTranscription(params) ? "canvas_transcribe" : "canvas_understand";
      const recorder = recorderFor(feature);
      const [result, credits, servedBy] = await runUnderstand(params, recorder, deadlineAt, { taskId, projectId: projectId ?? undefined, actorUserId: userId, waiter });
      // A call whose cost is pending wrote no usage row; the task waits on it and records it once looked up.
      const pending = recorder.awaitingLookup().map(({ lookup }) => ({ state: "pending" as const, lookup }));
      run = { result, credits, pending, recordAs: { feature, model: UNDERSTAND_PINS.model }, ...(servedBy !== undefined && { servedBy }) };
    } else {
      throw new Error(`Task type '${taskType}' has no runner`);
    }
  } catch (thrown) {
    // Upstream work still going is not a failure: the run goes back to the
    // queue and returns for the same work, and a delayed job spends none of
    // its attempts — until the task's two hours are up.
    let err = thrown;
    if (err instanceof StillRunning && token !== undefined) {
      if (Date.now() < delayUntil) {
        await job.moveToDelayed(err.resumeAt, token);
        throw new DelayedError();
      }
      err = new DeadlinePassed();
    }
    // Every call on the chain is bounded by the deadline (inner#1367), so a
    // run cut there fails with whatever the cut call threw. Its ending is the
    // deadline's all the same.
    if (!(err instanceof DeadlinePassed) && failureOutcome(deadlineAt) === "expired") {
      err = new DeadlinePassed();
    }
    // Provider call failed. Safe to retry via BullMQ — no charge yet,
    // no provider_result_url recorded. The next retry enters this
    // function fresh.
    const errorMsg = storedFailure(
      taskType,
      err,
      typeof params.source_url === "string" ? params.source_url : undefined,
      isTranscription(params) ? "transcribe" : undefined,
    );
    // The error itself, beside what the row will hold. A reading stores a
    // code of ours, and `internal` says only that a part of this broke —
    // which part is what `err` carries, and the log is where it lands.
    logger.error({ err: thrown, taskId, error: errorMsg }, "provider_call_failed");
    // Two ways this is the last word on the run: the queue has no attempts
    // left, or the failure itself says a further attempt reaches the same
    // answer. The second matters where an attempt is not free — a reading
    // re-fetches the media up to its ceiling, and a refusal from the service
    // means that call was paid for.
    const settlesNow = isTerminalAttempt(job) || verdictStands(err);
    // A failed run is not charged; what it cost upstream is logged.
    logFailedRunCosts(taskId, thrown);
    await finishFailedRun({
      ...runEnd,
      errorMessage: errorMsg,
      settles: settlesNow,
      outcome: err instanceof DeadlinePassed ? "expired" : "failed",
    });
    // Rethrow to let BullMQ schedule a retry, unless the verdict already
    // stands: the row is settled and the user has been told, so another
    // attempt would re-read the media and repeat the same refusal.
    if (!settlesNow) throw err;
    return { failed: true, reason: errorMsg };
  }

  if (cloud !== undefined && launch !== null) {
    return await concludeOnCloudflare({ job, token, runEnd, taskType, startedAt, launch, step: cloud });
  }
  if (run === undefined) throw new Error(`task ${taskId} ran nothing`);

  // ─── Normalize to unified outputs shape ──────────────────────────
  // Provider and container paths collapse here so the rest of runTask works
  // with a single `{outputs:[{url,cover_url?,extra?}], extras}` view.
  const unified = toUnifiedOutputs(run.result);
  if (source === "mini_tool" && nodeIds.length > 0 && unified.outputs.length !== nodeIds.length) {
    logger.error(
      { taskId, toolId, outputs: unified.outputs.length, nodes: nodeIds.length },
      "mini_tool_output_count_mismatch",
    );
    await finishFailedRun({
      ...runEnd,
      errorMessage: "no_result" satisfies TaskFailureReason,
      settles: true,
    });
    return { failed: true, reason: "output_count_mismatch" };
  }

  // ─── Point of no return: record that the provider has returned ───
  // From here on, any failure must NOT re-run the provider. We write
  // provider_result_url (or a sentinel if the run returned raw bytes with
  // no upstream URL) so the re-entry guard at the top of runTask can detect
  // a duplicate delivery and fail-fast.
  const providerUrlSentinel = unified.outputs[0]?.url ?? `buffer://${taskId}`;
  await taskService.recordProviderResult(taskId, providerUrlSentinel);
  // The send that finished a model run kept its mark until the result was
  // recorded (inner#1743): a crash before this line resumes the send.
  await taskRepo.clearSending(taskId);

  // ─── Stage 2: Persist to permanent storage ────────────────────────
  // Any error here marks the task failed with NO CHARGE and NO RETRY.
  let persistedOutputs: PersistedOutput[];
  try {
    persistedOutputs = await persistOutputs(unified.outputs, {
      taskType,
      userId,
      projectId,
      taskId,
      deadlineAt,
      outputType: declaredOutputType(model, toolId),
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    logger.error({ err, taskId, error: errorMsg }, "persist_failed_no_charge");
    // Storing is bounded by the same deadline as the run, so a store cut
    // there ends the task the way the deadline ends it.
    const expired = failureOutcome(deadlineAt) === "expired";
    await finishFailedRun({
      ...runEnd,
      // Storing what broke would put one English sentence on a row read in
      // whatever language its user set. Which part of storing it failed is
      // the log's to say — it says it right above — and the user's next
      // move is to run it again, which is what this code says to them.
      errorMessage: expired
        ? new DeadlinePassed().message
        : ("internal" satisfies TaskFailureReason),
      settles: true,
      outcome: expired ? "expired" : "failed",
    });
    // Return normally (don't throw) — we don't want BullMQ to retry
    // something we've explicitly decided not to charge for.
    return { failed: true, reason: "persist_failed" };
  }

  // Canonical result dict stored on the task row — mirrors the unified
  // outputs schema so downstream consumers (history, audits) see one shape.
  const result: Record<string, unknown> = {
    ...unified.extras,
    outputs: persistedOutputs,
  };

  return await finishProduced({
    job,
    token,
    runEnd,
    taskType,
    result,
    outputs: persistedOutputs,
    run,
    durationMs: Date.now() - startedAt.getTime(),
  });
}

/** A finished run whose outputs are stored, as Stages 3 and 4 take it. */
interface ProducedRun {
  job: Job<TaskJobData>;
  token: string | undefined;
  runEnd: RunContext;
  taskType: string;
  /** The task's result: its outputs and whatever else the run reported. */
  result: Record<string, unknown>;
  outputs: PersistedOutput[];
  run: RunProduce;
  durationMs: number;
  /**
   * A model run on Cloudflare (#1532 design 4.7): its wait on the cost runs to the window's end, where the instance's
   * cost message or status route answers, and its credits are held to the grace after it.
   */
  callbackMode?: boolean;
  /** What to do once the conclusion is committed: a model run on Cloudflare clears its message. */
  afterCommit?: () => Promise<void>;
}

/**
 * Stages 3 and 4 of a run whose outputs are stored: complete and charge it, or, while its cost is pending, complete
 * it and come back to bill; then deliver it.
 * @param produced - The run.
 * @returns The task's result, or a failure marker when this attempt lost its job lock.
 * @throws {DelayedError} When the task waits on its cost.
 * @throws {Error} When a delivery write fails; the job is delivered again.
 */
async function finishProduced(produced: ProducedRun): Promise<Record<string, unknown>> {
  const { job, token, runEnd, taskType, result, run, durationMs } = produced;
  const persistedOutputs = produced.outputs;
  const { taskId, userId, projectId, model } = runEnd;
  // #1580 zombie fence: prove we still exclusively own this job BEFORE
  // touching money. A revived stalled handler reads 0 here (BullMQ already
  // re-queued or failed the job; the crash net may have reclaimed the
  // node) and must abort silently — writing ANYTHING (markFailed included)
  // could clobber the state of the live re-queued attempt.
  const stillOwner = await verifyJobLockOwnership(
    job,
    token,
    getWorkerConfig().lock_duration_ms,
  );
  if (!stillOwner) {
    logger.error(
      { taskId, jobId: job.id },
      "job_lock_lost_zombie_execution_aborting_before_billing",
    );
    return { failed: true, reason: "job_lock_lost_zombie" };
  }

  // Rounded once, here, so the task row, the node's history, the activity
  // feed and the charge all carry the same whole-cent figure (inner#1666).
  const creditsUsed = toChargeCredits(run.credits);
  const usedModel = (result.model as string | undefined) ?? model;
  const servedBy = run.servedBy ?? "unknown";
  const delivery: Delivery = {
    outputs: persistedOutputs,
    reportedModel: result.model as string | undefined,
    credits: creditsUsed,
    durationMs,
    notice: result.notice,
  };

  // ─── Stage 3, waiting on the cost: complete, deliver, come back to bill ──
  // An upstream that has not billed the run yet leaves the task completed and
  // delivered but unbilled, its credits held, until its own job looks the cost
  // up (inner#1743).
  if (run.pending.length > 0) {
    const now = Date.now();
    // The wait keeps the known part unrounded: the bill adds what the lookups find and rounds the sum once.
    const wait = openWait(run.credits, servedBy, now);
    const pendingCosts: WaitingCost[] = run.pending.map((cost) => ({ lookup: cost.lookup, ...(run.recordAs !== undefined && { recordAs: run.recordAs }) }));
    const waitingResult = { ...result, costWait: wait, pendingCosts };
    const wasFirst = await taskService.markCompleted(taskId, waitingResult, durationMs);
    await creditHoldService.extendHold(taskId, produced.callbackMode === true ? callbackHoldUntil(wait, now) : holdUntil(wait, now));
    if (wasFirst) await reportFirstGeneration({ taskId, taskType, userId, projectId });
    await deliver(runEnd, taskType, { ...delivery, billingPending: true });
    const delivered: CostWait = { ...wait, delivered: true };
    await taskRepo.updateCostWait(taskId, { ...waitingResult, costWait: delivered });
    logger.info({ taskId, taskType, credits: creditsUsed, pending: run.pending.length, provider: servedBy }, "task_completed_waiting_on_cost");
    await produced.afterCommit?.();
    const at = produced.callbackMode === true ? delivered.windowEndsAt : nextLookupAt(delivered, now);
    return await comeBackFor(job, token, taskId, at, waitingResult);
  }

  // ─── Stage 3: Complete the task and record its charge, in one commit ──
  // markCompletedAndBill's WHERE billed_at IS NULL lets only the first
  // attempt complete the task, and only that attempt records the charge
  // request, so the completion and what it owes commit together.
  const wasFirst = await taskService.markCompletedAndBill(taskId, result, creditsUsed, durationMs, {
    actorUserId: userId,
    projectId: projectId ?? null,
    amount: creditsUsed,
    description: `Task: ${taskType}`,
    model: usedModel,
    provider: servedBy,
    releaseHold: taskId,
  });
  if (wasFirst) await reportFirstGeneration({ taskId, taskType, userId, projectId });
  // One line per finished generation, whatever it cost and whether or not a
  // charge follows. Not every modality carries a price yet, and a run whose
  // upstream reports nothing would otherwise leave no trace of the usage at
  // all — the charge below is skipped for exactly those.
  if (wasFirst) logGenerationUsage({ taskId, taskType, model: usedModel, provider: servedBy, credits: creditsUsed, durationMs, userId, projectId });

  if (!wasFirst) logger.info({ taskId }, "Task already completed by a prior run; settling only what is pending");
  await settleRunCharge({ taskId, userId, projectId: projectId ?? null, wasFirst, creditsUsed });

  // ─── Stage 4: Record history + settle each node's task row ───────
  // No canvas-node lock check here (#1618): the billed result is recorded to
  // node_history + settled (idempotent, via recordGenerationForNodes). Whether
  // the content lands on the node is decided by the task row's own state — a
  // row already settled some other way keeps the node's content while the
  // result is still recorded to history.
  await deliver(runEnd, taskType, delivery);

  logger.info(
    { taskId, taskType, creditsUsed, durationMs, billed: wasFirst },
    "task_completed",
  );
  await produced.afterCommit?.();
  return result;
}

/** What a finished run delivers to its nodes, its 3D row and the feed. */
interface Delivery {
  outputs: PersistedOutput[];
  /** The model the result named, when it did. */
  reportedModel: string | undefined;
  /** The credits the run was charged, or, while it waits on its cost, what is known so far. */
  credits: number;
  durationMs: number | undefined;
  /** Whether the task still waits on its cost. */
  billingPending?: boolean;
  /** What the result says beside its outputs, such as `rig_failed`. */
  notice?: unknown;
}

/**
 * Deliver a finished run: each node's history row and task row, the 3D Space's row and the feed. A delivery while
 * the task waits on its cost writes the feed only over a row still pending, so a stale run never covers the billed
 * amount.
 * @param end - The run.
 * @param taskType - What it generated.
 * @param delivery - What it delivers.
 * @throws {Error} When a node's history or task row, or the 3D row, could not be written; the job is delivered again.
 */
async function deliver(end: RunContext, taskType: string, delivery: Delivery): Promise<void> {
  const { streamRedis, canvasDocName, projectId, nodeIds, taskId, userId } = end;
  if (canvasDocName && projectId && nodeIds.length > 0) {
    await recordGenerationForNodes(
      streamRedis,
      canvasDocName,
      {
        projectId,
        userId,
        taskId,
        taskType,
        // The credits are what the user is charged, which is what the row's
        // chip says. The provider reports dollars; the conversion happened
        // where the run was priced, and this is that result.
        metadata: generationMetadata({
          reportedModel: delivery.reportedModel,
          jobModel: end.model,
          credits: delivery.credits,
          durationMs: delivery.durationMs,
          params: end.params,
          toolId: end.source === "mini_tool" ? end.toolId : undefined,
          billingPending: delivery.billingPending,
        }),
      },
      nodeResultsFrom(nodeIds, delivery.outputs),
      { rethrowOnRecordFailure: true },
    );
  }
  // A 3D generation's result lands on its Space's own row (inner#1691).
  if (end.sceneRowId !== undefined) {
    await settleSceneRow(taskId, end.sceneRowId, sceneTaskService.generationOutcome(delivery), { rethrow: true });
  }
  if (projectId) await recordDeliveredActivity(end, taskType, delivery);
}

/**
 * The feed row of a delivered run.
 * @param end - The run.
 * @param taskType - What it generated.
 * @param delivery - What it delivered.
 */
async function recordDeliveredActivity(end: RunContext, taskType: string, delivery: Delivery): Promise<void> {
  if (!end.projectId) return;
  await recordGenerationActivity({
    projectId: end.projectId,
    userId: end.userId,
    taskId: end.taskId,
    succeeded: true,
    spaceId: end.spaceId,
    nodeId: end.nodeIds.length === 1 ? end.nodeIds[0] : null,
    source: end.source,
    toolName: end.toolId,
    model: delivery.reportedModel ?? end.model,
    outputCount: delivery.outputs.length,
    // #1622 preview + what the run consumed. A studio near the bottom of its
    // balance finishes owing credits, so this parts company with what the pool
    // covered; this feed answers what the run cost. kind omitted for non-media
    // (3d) so the payload stays valid; thumbnailUrl only present for video
    // covers.
    kind: mediaKindForActivity(taskType),
    fileUrl: delivery.outputs[0]?.url,
    thumbnailUrl: delivery.outputs[0]?.cover_url,
    credits: delivery.credits,
    billingPending: delivery.billingPending,
  });
}

/**
 * One line per billed generation.
 * @param usage - What it ran on, who served it and what it was charged.
 * @param usage.taskId - The task.
 * @param usage.taskType - What it generated.
 * @param usage.model - The model.
 * @param usage.provider - The upstream that served it.
 * @param usage.credits - What it was charged.
 * @param usage.durationMs - How long it ran.
 * @param usage.userId - Who started it.
 * @param usage.projectId - Its project.
 */
function logGenerationUsage(usage: {
  taskId: string;
  taskType: string;
  model: string | undefined;
  provider: string;
  credits: number;
  durationMs: number | undefined;
  userId: string;
  projectId: string | undefined;
}): void {
  logger.info({ ...usage, projectId: usage.projectId ?? null }, "generation_usage");
}

/**
 * Log what a failed run cost upstream; the task is not charged for it.
 * @param taskId - The task.
 * @param thrown - What ended the attempt.
 */
function logFailedRunCosts(taskId: string, thrown: unknown): void {
  const costs = thrown instanceof MediaRunFailed ? thrown.costs : costsOf(thrown);
  if (costs.length > 0) logger.warn({ taskId, costs }, "failed_run_costs");
}

/**
 * Send a task waiting on its cost back to the queue until its next look at the cost.
 * @param job - The job.
 * @param token - Its lock token; a call outside the queue has none and ends here.
 * @param taskId - The task.
 * @param at - When to pick it up again, epoch ms.
 * @param result - The task's result.
 * @returns The result, for a call outside the queue.
 * @throws {DelayedError} Always inside the queue: the job waits in the delayed set and spends no attempt.
 */
async function comeBackFor(
  job: Job<TaskJobData>,
  token: string | undefined,
  taskId: string,
  at: number,
  result: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (token === undefined) {
    logger.error({ taskId }, "cost_wait_without_job_lock");
    return result;
  }
  await job.moveToDelayed(at, token);
  throw new DelayedError();
}

/** A pickup of a task waiting on its cost. */
interface CostWaitPickup {
  job: Job<TaskJobData>;
  token: string | undefined;
  runEnd: RunContext;
  taskType: string;
  /** The task's stored result, carrying the wait. */
  result: Record<string, unknown>;
  durationMs: number | undefined;
  wait: CostWait;
  pending: WaitingCost[];
}

/**
 * Look a waiting task's cost up, and bill it once every cost is answered or the wait is over (inner#1743). A task
 * not yet delivered (its run crashed after completing) is delivered first.
 * @param pickup - The task and its wait.
 * @returns The task's result.
 * @throws {DelayedError} When a cost is still unanswered and a later lookup is due.
 */
async function settleCostWait(pickup: CostWaitPickup): Promise<Record<string, unknown>> {
  const { job, token, runEnd, taskType, result } = pickup;
  const { taskId } = runEnd;
  const now = Date.now();
  await creditHoldService.extendHold(taskId, holdUntil(pickup.wait, now));
  const wait = await deliverWaiting(runEnd, taskType, result, pickup.durationMs, pickup.wait);
  const last = lastLookup(wait, now);
  const pending = await lookUp(pickup.pending, last);
  if (!last && pending.some(unanswered)) {
    const next = { ...wait, attempts: wait.attempts + 1 };
    const updated = { ...result, costWait: next, pendingCosts: pending };
    await taskRepo.updateCostWait(taskId, updated);
    return await comeBackFor(job, token, taskId, nextLookupAt(next, now), updated);
  }
  const final = { ...result, costWait: { ...wait, attempts: wait.attempts + 1 }, pendingCosts: pending };
  await taskRepo.updateCostWait(taskId, final);

  // #1580 zombie fence, as before every charge.
  if (!(await verifyJobLockOwnership(job, token, getWorkerConfig().lock_duration_ms))) {
    logger.error({ taskId, jobId: job.id }, "job_lock_lost_zombie_execution_aborting_before_billing");
    return { failed: true, reason: "job_lock_lost_zombie" };
  }
  await billWaitingTask(runEnd, taskType, final, pickup.durationMs, wait, pending);
  return final;
}

/**
 * Deliver a waiting task's result when its run never did, its credits marked as still billing.
 * @param runEnd - The run.
 * @param taskType - What it generated.
 * @param result - The task's stored result.
 * @param durationMs - How long the run took.
 * @param wait - The wait.
 * @returns The wait, delivered.
 * @throws {Error} When a node's history or task row, or the 3D row, could not be written.
 */
export async function deliverWaiting(
  runEnd: RunContext,
  taskType: string,
  result: Record<string, unknown>,
  durationMs: number | undefined,
  wait: CostWait,
): Promise<CostWait> {
  if (wait.delivered === true) return wait;
  await deliver(runEnd, taskType, { ...storedDelivery(result, durationMs, toChargeCredits(wait.credits)), billingPending: true });
  return { ...wait, delivered: true };
}

/**
 * What a task's stored result delivers.
 * @param result - The stored result.
 * @param durationMs - How long the run took.
 * @param credits - The credits it carries.
 * @returns The delivery.
 */
function storedDelivery(result: Record<string, unknown>, durationMs: number | undefined, credits: number): Delivery {
  const stored = result as { model?: string; outputs?: PersistedOutput[]; notice?: unknown };
  return { outputs: stored.outputs ?? [], reportedModel: stored.model, credits, durationMs, notice: stored.notice };
}

/**
 * Write the usage rows of a reading's calls whose costs were looked up while the task waited; a lookup never
 * answered is recorded as missing. Written once, by the pickup that billed the task.
 * @param runEnd - The run.
 * @param pending - The costs and what their lookups found.
 */
async function recordLookedUpCalls(runEnd: RunContext, pending: readonly WaitingCost[]): Promise<void> {
  const calls = pending.filter((entry): entry is WaitingCost & { recordAs: RecordAs } => entry.recordAs !== undefined);
  const first = calls[0];
  if (first === undefined) return;
  const recorder = createUsageRecorder({
    operationKey: `task:${runEnd.taskId}`,
    feature: first.recordAs.feature,
    actorUserId: runEnd.userId,
    projectId: runEnd.projectId ?? null,
    onMissingCost: (row) => logger.error({ row, taskId: runEnd.taskId }, "agent_usage_cost_missing"),
  });
  for (const { lookup, cost, recordAs } of calls) {
    recorder.recordLookedUpCall({ source: "model", model: recordAs.model, upstream: lookup.upstream, cost: cost ?? { state: "pending", lookup } });
  }
  // The task is billed; a usage row that fails to land is logged, never the billing undone.
  await recorder.settle().catch((err: unknown) => logger.error({ err, taskId: runEnd.taskId }, "agent_usage_record_failed"));
}

/**
 * Bill a task that waited on its cost: what was known when it finished and what the lookups found, a cost never
 * answered counting as nothing; then write the billed amount on its history rows and its feed row (inner#1743).
 * @param runEnd - The run.
 * @param taskType - What it generated.
 * @param result - The task's stored result.
 * @param durationMs - How long the run took.
 * @param wait - The wait.
 * @param pending - The costs and what their lookups found.
 * @param writes - What a failed write after the billing commit does: `retried` throws, so the queue delivers the
 *   job again; `last`, for the failed-job net no retry follows, logs it and goes on to the next write.
 * @returns Whether this call billed it.
 * @throws {Error} When the billing commit fails, nothing of it written; or, `retried`, when a write after it fails.
 */
export async function billWaitingTask(
  runEnd: RunContext,
  taskType: string,
  result: Record<string, unknown>,
  durationMs: number | undefined,
  wait: CostWait,
  pending: readonly WaitingCost[],
  writes: "retried" | "last" = "retried",
): Promise<boolean> {
  const { taskId, userId, projectId } = runEnd;
  const credits = toChargeCredits(billedCredits(taskId, wait, pending));
  const delivery = storedDelivery(result, durationMs, credits);
  const model = delivery.reportedModel ?? runEnd.model;
  const billed = await taskService.markBilledAndCharge(taskId, credits, {
    actorUserId: userId,
    projectId: projectId ?? null,
    amount: credits,
    description: `Task: ${taskType}`,
    model,
    provider: wait.servedBy,
    releaseHold: taskId,
  });
  /**
   * Run one write after the billing commit, as `writes` says.
   * @param name - Which write, for the log.
   * @param work - The write.
   * @returns Nothing once it ran.
   */
  const write = async (name: string, work: () => Promise<unknown>): Promise<void> => {
    if (writes === "retried") {
      await work();
      return;
    }
    await work().catch((err: unknown) => logger.error({ err, taskId, write: name }, "waiting_task_write_failed"));
  };
  if (billed) {
    logGenerationUsage({ taskId, taskType, model, provider: wait.servedBy, credits, durationMs, userId, projectId });
    await write("usage_rows", () => recordLookedUpCalls(runEnd, pending));
  }
  await write("charge", () => settleRunCharge({ taskId, userId, projectId: projectId ?? null, wasFirst: billed, creditsUsed: credits }));
  // The rows written while it waited carry the billed amount now.
  if (runEnd.nodeIds.length > 0) await write("history_credits", () => nodeHistoryService.updateGenerationCredits(taskId, credits));
  await write("activity", () => recordDeliveredActivity(runEnd, taskType, delivery));
  logger.info({ taskId, taskType, credits, billed }, "task_billed_after_cost_wait");
  return billed;
}

// ─── Activity feed emission ─────────────────────────────────────────

/**
 * Append the generation outcome to the project activity feed + announce
 * it to the collab control plane (ADR 2026-07-04 project-activity-feed).
 *
 * Outcome-authoritative dedup (one row per taskId): SUCCESS wins
 * (`upsertGenerationSucceeded` overwrites a premature / crash-net
 * failed row), FAILURE never overwrites (`insertGenerationFailedIfAbsent`).
 * So the feed always converges on the true final state regardless of
 * interleaving — a billed task that crashed before Stage 4 and got a
 * crash-net `generation:failed` is corrected to succeeded when its
 * success is re-asserted on redelivery. Best-effort by design: the task
 * outcome (billing, node write-backs) is already committed, so a failed
 * audit write logs instead of failing the job.
 * @param args - Row fields for the generation activity.
 * @param args.projectId - Project the task ran in.
 * @param args.userId - Requesting user (feed actor).
 * @param args.taskId - Task id (idempotency key).
 * @param args.succeeded - Terminal outcome flag (success authoritative).
 * @param args.spaceId - Space the target nodes live in, when node-bound.
 * @param args.nodeId - Single target node, or null for multi-output tasks.
 * @param args.source - Enqueue source (task / mini_tool / understand).
 * @param args.toolName - Mini-tool name, when source is mini_tool.
 * @param args.model - Provider model used.
 * @param args.outputCount - Number of persisted outputs (success only).
 * @param args.errorMessage - Terminal failure reason (failure only).
 * @param args.kind - Renderable media modality of the primary output (#1622; omitted for non-media).
 * @param args.fileUrl - Primary output URL, the hover-preview src (#1622; success + media only).
 * @param args.thumbnailUrl - Video cover URL (#1622; video only).
 * @param args.credits - Actual credits deducted for the run (#1622; success only).
 * @param args.billingPending - Whether the task still waits on its cost: `credits` is what is known so far, and the
 *   row is written only over one still pending (inner#1743).
 * @returns Nothing.
 */
async function recordGenerationActivity(args: {
  projectId: string;
  userId: string;
  taskId: string;
  succeeded: boolean;
  spaceId?: string;
  nodeId?: string | null;
  source?: GenerationSource;
  toolName?: string;
  model?: string;
  outputCount?: number;
  errorMessage?: string;
  // #1622: media preview + credits for the activity feed (success rows).
  kind?: "image" | "video" | "audio";
  fileUrl?: string;
  thumbnailUrl?: string;
  credits?: number;
  billingPending?: boolean;
}): Promise<void> {
  const payload = {
    source: args.source ?? "task",
    ...(args.toolName !== undefined && { toolName: args.toolName }),
    ...(args.model !== undefined && { model: args.model }),
    ...(args.outputCount !== undefined && { outputCount: args.outputCount }),
    executedOn: "backend" as const,
    ...(args.errorMessage !== undefined && { errorMessage: args.errorMessage }),
    // #1622 preview fields — only present on success + media outputs.
    ...(args.kind !== undefined && { kind: args.kind }),
    ...(args.fileUrl !== undefined && { fileUrl: args.fileUrl }),
    ...(args.thumbnailUrl !== undefined && { thumbnailUrl: args.thumbnailUrl }),
    ...(args.credits !== undefined && { credits: args.credits }),
    ...(args.billingPending === true && { billing: "pending" as const }),
  };
  const common = {
    projectId: args.projectId,
    actorUserId: args.userId,
    spaceId: args.spaceId ?? null,
    nodeId: args.nodeId ?? null,
    taskId: args.taskId,
    payload,
  };
  try {
    let changed = false;
    if (args.succeeded) {
      // Success is authoritative — it lands over a failed row; a pending
      // amount lands only over a row still pending.
      const written = await projectActivitiesRepo.upsertGenerationSucceeded(
        { ...common, type: "generation:succeeded" },
        { whilePending: args.billingPending === true },
      );
      changed = written !== null;
    } else {
      // Failure only lands if the task has no row yet.
      const inserted = await projectActivitiesRepo.insertGenerationFailedIfAbsent({
        ...common,
        type: "generation:failed",
      });
      changed = inserted !== null;
    }
    if (changed) {
      await publishActivityNew(args.projectId);
      await reportCollaboratorFirstAction({ projectId: args.projectId, userId: args.userId, action: "generation" });
    }
  } catch (err) {
    logger.warn(
      { err, taskId: args.taskId, projectId: args.projectId },
      "activity_record_failed",
    );
  }
}

/** What a row holds when the run came back with nothing to show (#196). */
const NO_RESULT: TaskFailureReason = "no_result";

/**
 * Record node_history AND emit the success write-back for each target node
 * (#1618). Shared by the Stage-4 success path and the billed-redelivery
 * re-record. Recording is idempotent (createGenerationSuccessIfAbsent, backed
 * by the migration-0036 (task, node) and migration-0087 content-per-node
 * partial uniques), so calling this more than once for a task — double-live
 * concurrent executions, or a redelivery — writes at most one history row per
 * (task, node), and none when the node's history already holds the result. A
 * billed task is recorded when its node_tasks.node_history_id is set. On a live run a node that cannot be
 * recorded or settled fails the job, so BullMQ redelivers and the remaining
 * nodes are reached on that pass; on the crash-net pass, where no delivery is
 * left, node K's failure neither skips K+1..N nor escapes. Outputs whose url
 * is not a string are skipped.
 * @param streamRedis - Redis client for the cross-service stream DB.
 * @param docName - Canvas doc the target nodes live in.
 * @param ctx - Shared task context + generation metadata.
 * @param ctx.projectId - Project owning the nodes.
 * @param ctx.userId - User who triggered the generation.
 * @param ctx.taskId - Task that produced the result (node_history idempotency key).
 * @param ctx.taskType - Task type (drives the image thumbnail fallback).
 * @param ctx.metadata - Generation metadata stored on each history row.
 * @param ctx.metadata.model - Model identifier that produced the result.
 * @param ctx.metadata.credits - Credits charged for the generation. Not the
 *   dollars the service charged us: the row's chip is labelled in credits.
 * @param ctx.metadata.durationMs - How long the run took from its first start, in milliseconds.
 * @param ctx.metadata.params - Provider/tool parameters used for the generation.
 * @param outputs - Per-node results; one with no url settles its row as
 *   failed rather than leaving it for the expiry sweep (#196).
 * @param opts - Failure-handling options.
 * @param opts.rethrowOnRecordFailure - When true, a node_history record
 *   failure is RE-THROWN (a billed generation MUST be recorded — the throw
 *   fails the job so BullMQ redelivers and the re-entry guard re-records
 *   idempotently). When false (terminal crash-net, no retry left), the
 *   failure is best-effort/swallowed. The settle that carries the result
 *   follows the same rule, being the only path the result takes to the node.
 * @returns Resolves once every node has been recorded + emitted.
 */
export async function recordGenerationForNodes(
  streamRedis: ReturnType<typeof getStreamRedis>,
  docName: string,
  ctx: {
    projectId: string;
    userId: string;
    taskId: string;
    taskType: string;
    metadata: {
      model?: string;
      credits?: number;
      durationMs?: number;
      params?: Record<string, unknown>;
    };
  },
  outputs: Array<{
    nodeId: string;
    /**
     * What this node gets: a generated file's address, or the text a read
     * produced. One field because the node holds one — its `content`, the
     * history row's `content`, and the settle's `content` are all this.
     */
    content?: string;
    coverUrl?: string;
    width?: number | null;
    height?: number | null;
    duration?: number | null;
    mimeType?: string | null;
    size?: number | null;
  }>,
  opts: { rethrowOnRecordFailure?: boolean } = {},
): Promise<void> {
  for (const o of outputs) {
    const content = typeof o.content === "string" ? o.content : null;
    // What the node is handed, and what the history row keeps so a restore
    // can hand it back (#2184).
    const result: NodeTaskResult | null =
      content === null
        ? null
        : {
            content,
            coverUrl: o.coverUrl ?? null,
            width: o.width ?? null,
            height: o.height ?? null,
            duration: o.duration ?? null,
            mimeType: o.mimeType ?? null,
            size: o.size ?? null,
          };
    /** The history row holding this result, which the task row points at. */
    let historyId: string | undefined;
    if (result !== null) {
      try {
        const entry = await nodeHistoryService.recordGenerationSuccess({
          projectId: ctx.projectId,
          nodeId: o.nodeId,
          userId: ctx.userId,
          content: result.content,
          thumbnailUrl: o.coverUrl ?? (ctx.taskType === "image" ? result.content : undefined),
          taskId: ctx.taskId,
          metadata: ctx.metadata,
          media: result,
        });
        historyId = entry.id;
      } catch (err) {
        // #1618 A: a billed generation MUST land in node_history. On a live run
        // (rethrowOnRecordFailure) re-throw so BullMQ redelivers and the
        // re-entry guard re-records idempotently; on the terminal crash-net path
        // (no retry left) fall back to best-effort.
        logger.error({ err, taskId: ctx.taskId, nodeId: o.nodeId }, "node_history record failed");
        if (opts.rethrowOnRecordFailure) throw err;
      }
    }
    // The row this run opened on that node (#186, design §3.6). It settles
    // either way: a run that came back with nothing was still billed by
    // Stage 3, and a row left unsettled is harvested as `expired` by the next
    // read of the node's list (#196) — which names a deadline that never
    // passed. The cause is one we author, so it travels as a code and becomes
    // a sentence in the user's language (§7.1).
    const ending: Parameters<typeof settleTaskForNode>[2] =
      result === null
        ? {
            taskId: ctx.taskId,
            nodeId: o.nodeId,
            outcome: "failed",
            errorMessage: NO_RESULT,
          }
        : {
            taskId: ctx.taskId,
            nodeId: o.nodeId,
            outcome: "done",
            ...(historyId !== undefined && { nodeHistoryId: historyId }),
            result,
          };
    try {
      await settleTaskForNode(streamRedis, docName, ending);
    } catch (err) {
      // This call is the only way the result reaches the node, so on a live
      // run it fails the job: BullMQ redelivers, and `settle` reports the
      // result landed for a row already holding this outcome, so the second
      // pass publishes it. The crash-net pass has no delivery left to make.
      logger.error({ err, taskId: ctx.taskId, nodeId: o.nodeId }, "node_task settle (success) failed");
      if (opts.rethrowOnRecordFailure) throw err;
    }
  }
}

/**
 * Settle the 3D Space row a generation names (inner#1691) and tell the
 * Space's members to refresh its list. The row's own rule decides what moves:
 * it leaves `running` once, and a success finding it expired still lands.
 * @param taskId - The run, for the log.
 * @param sceneRowId - The row the job names.
 * @param outcome - How the run ended.
 * @param opts - Failure handling.
 * @param opts.rethrow - Rethrow a failed read or settle: on a live run that
 *   was billed, so BullMQ delivers it again and the billed re-entry settles
 *   the row from the stored output. The vendor is not called again.
 * @throws {Error} When `rethrow` is set and the row could not be read or settled.
 */
export async function settleSceneRow(
  taskId: string,
  sceneRowId: string,
  outcome: sceneTaskService.SceneOutcome,
  opts: { rethrow?: boolean } = {},
): Promise<void> {
  let settled: Awaited<ReturnType<typeof sceneTaskService.settleById>>;
  try {
    settled = await sceneTaskService.settleById(sceneRowId, outcome);
    if (settled === null) {
      logger.error({ taskId, sceneRowId }, "scene_row_missing");
      return;
    }
  } catch (err) {
    logger.error({ err, taskId, sceneRowId, outcome: outcome.outcome }, "scene_row_settle_failed");
    if (opts.rethrow) throw err;
    return;
  }
  const { row } = settled;
  try {
    await publishSpaceTasksChanged(row.projectId, row.spaceId);
  } catch (err) {
    // The row is settled; a member's list catches up on its next read.
    logger.error({ err, taskId, sceneRowId, projectId: row.projectId, spaceId: row.spaceId }, "space_tasks_publish_failed");
  }
}

// ─── Failure-path helpers ────────────────────────────────────────────

/** How a failed run's node rows end: out of its two hours, or failed for any other cause. */
type FailedOutcome = "failed" | "expired";

/** A run, as every way out of it names it. */
export type RunContext = Omit<FailedRunEnd, "errorMessage" | "outcome" | "settles">;

/** Everything a failed run needs to finish itself. */
export interface FailedRunEnd {
  streamRedis: ReturnType<typeof getStreamRedis>;
  taskId: string;
  projectId: string | undefined;
  spaceId: string | undefined;
  /** The canvas document the target nodes live in, when they live on one. */
  canvasDocName: string | null | undefined;
  nodeIds: string[];
  /** The 3D Space's own row the run settles in place of a node (inner#1691). */
  sceneRowId?: string | undefined;
  userId: string;
  model: string | undefined;
  params: Record<string, unknown>;
  source: GenerationSource | undefined;
  toolId: string | undefined;
  /** The one text the task row, the history, the node and the feed all carry. */
  errorMessage: string;
  /** How the node rows end; `failed` unless the run ran out of its two hours. */
  outcome?: FailedOutcome;
  /**
   * Whether this attempt is the last word on the run.
   *
   * False while a retry is still to come: the attempt happened and is
   * recorded, but the outcome has not been reached.
   */
  settles: boolean;
}

/** A finished run, as the charge for it needs it. */
export interface RunCharge {
  taskId: string;
  userId: string;
  projectId: string | null;
  /** Whether this attempt is the one that marked the task completed; logged with a failed settlement. */
  wasFirst: boolean;
  /** What the run actually cost; logged with a failed settlement. */
  creditsUsed: number;
}

/**
 * Release a run's credit hold. A release that fails is logged and the hold
 * expires on its own; the run's outcome is written either way.
 * @param taskId - The run, whose task id keys its hold.
 * @param userId - Who started it, for the log.
 */
export async function releaseRunHold(taskId: string, userId: string): Promise<void> {
  await creditHoldService.releaseHold(taskId).catch((err: unknown) =>
    logger.error({ err, taskId, userId }, "credit_hold_release_failed"),
  );
}

/**
 * Settle a completed run's charge, or release what was held for it
 * (inner#1611, inner#1617).
 *
 * The attempt that completed the task recorded a charge request in the same
 * commit. Settling it charges what the run cost and releases the hold in the
 * settlement's own commit; a run with no pending request (it cost nothing,
 * another attempt or the sweep already settled it) only releases the hold.
 *
 * Nothing here throws: the result is already delivered. A settlement that
 * fails leaves the request pending and the hold standing, for the worker sweep
 * or the hold's expiry.
 * @param run - The run and what it cost.
 */
export async function settleRunCharge(run: RunCharge): Promise<void> {
  const { taskId, userId } = run;
  let requestId: string | null;
  try {
    requestId = await creditLotService.pendingChargeRequestId("task", userId, taskId);
  } catch (err) {
    logger.error(
      { err, taskId, userId, projectId: run.projectId, amount: run.creditsUsed },
      "credit_charge_request_lookup_failed",
    );
    return;
  }
  if (requestId === null) {
    await releaseRunHold(taskId, userId);
    return;
  }
  await settleChargeLogged(requestId, {
    taskId,
    userId,
    projectId: run.projectId,
    amount: run.creditsUsed,
    wasFirst: run.wasFirst,
  });
}

/**
 * End a run that produced nothing, on every surface that was told it started.
 *
 * Five things, and every exit that ends a run does all five through here.
 * Two of them record the ATTEMPT — the task row is marked failed and each
 * target node gets a history entry — and happen however many attempts are
 * left. Three record the OUTCOME — the upstream steps still pending or
 * submitted are failed, the node's row is settled so its count stops saying a
 * run is happening, and the project feed gets the result — and wait for
 * `settles`, because a retry resumes from those steps and a row settled while
 * it is on its way reads as failed to anyone looking and leaves the retry
 * nothing running to finish.
 *
 * The feed row names the node when the run had exactly one, which is what
 * lets a user open it from the feed.
 *
 * The history, settle and feed surfaces are best-effort: each logs its own
 * failure and the next one is still written. Marking the task failed and
 * failing its open upstream steps are not; a throw there ends the function.
 * The exception is the zombie fence in {@link runTask},
 * which calls none of this on purpose — a handler that has lost its job lock
 * must write nothing at all, or it clobbers the live attempt that replaced it.
 * @param end - The run, and what to say about it.
 */
export async function finishFailedRun(end: FailedRunEnd): Promise<void> {
  // A task completed and waiting on its cost is not failed by a stale run:
  // its result is delivered and its own job bills it (inner#1743).
  if (!(await taskService.markFailed(end.taskId, end.errorMessage, { settles: end.settles }))) {
    logger.warn({ taskId: end.taskId }, "failed_run_left_a_task_waiting_on_its_cost");
    return;
  }
  // A retry resumes from the steps; once the run is over, none will run again.
  if (end.settles) await upstreamStepRepo.failOpenSteps(end.taskId, end.errorMessage);
  // The run is over, so what was held for it is free again (inner#1611). A
  // release that fails leaves the hold to expire; the outcome is still written.
  if (end.settles) await releaseRunHold(end.taskId, end.userId);
  await recordFailureHistory(
    end.taskId,
    end.projectId,
    end.nodeIds,
    end.userId,
    generationMetadata({
      reportedModel: undefined,
      jobModel: end.model,
      credits: undefined,
      durationMs: undefined,
      params: end.params,
      toolId: end.source === "mini_tool" ? end.toolId : undefined,
    }),
    end.errorMessage,
  );
  if (end.canvasDocName && end.settles) {
    await settleFailedBestEffort(
      end.streamRedis,
      end.canvasDocName,
      end.nodeIds,
      end.errorMessage,
      end.taskId,
      end.outcome ?? "failed",
    );
  }
  if (end.sceneRowId !== undefined && end.settles) {
    await settleSceneRow(end.taskId, end.sceneRowId, { outcome: "failed", errorMessage: end.errorMessage });
  }
  if (end.projectId && end.settles) {
    await recordGenerationActivity({
      projectId: end.projectId,
      userId: end.userId,
      taskId: end.taskId,
      succeeded: false,
      spaceId: end.spaceId,
      nodeId: end.nodeIds.length === 1 ? end.nodeIds[0] : null,
      source: end.source,
      toolName: end.toolId,
      model: end.model,
      errorMessage: end.errorMessage,
    });
  }
}

/**
 * Record failed-generation entries in node_history (non-fatal).
 * @param taskId - Task whose failure is being recorded
 * @param projectId - Project the failed nodes belong to; when undefined the call is a no-op
 * @param nodeIds - Canvas nodes that should receive a failure history entry
 * @param userId - User who owns the failed task
 * @param metadata - What the history row says about the run
 * @param errorMessage - Human-readable failure reason
 */
async function recordFailureHistory(
  taskId: string,
  projectId: string | undefined,
  nodeIds: string[],
  userId: string,
  metadata: ReturnType<typeof generationMetadata>,
  errorMessage: string,
): Promise<void> {
  if (!projectId || nodeIds.length === 0) return;
  for (const nodeId of nodeIds) {
    try {
      await nodeHistoryService.recordGenerationFailure({
        projectId,
        nodeId,
        userId,
        errorMessage,
        taskId,
        metadata,
      });
    } catch (err) {
      logger.warn({ err, taskId, nodeId }, "Failed to record node history (failure)");
    }
  }
}

// ── Normalisation + persistence helpers ────────────────────────────

/**
 * Split a run's result into its outputs and the rest of what it says (its model, notice, finish reason). Every run
 * answers `{ outputs: [...] }`; a result with none has produced nothing.
 * @param raw - The run's result.
 * @returns Its outputs, and every other field.
 */
function toUnifiedOutputs(raw: Record<string, unknown>): {
  outputs: PersistedOutput[];
  extras: Record<string, unknown>;
} {
  const { outputs, ...extras } = raw;
  return { outputs: Array.isArray(outputs) ? (outputs as PersistedOutput[]) : [], extras };
}

/**
 * Map an AIGC task type to the coarse asset kind for studio_assets.
 * @param taskType - The generation task type.
 * @returns The asset kind.
 */
function taskTypeToAssetKind(
  taskType: string,
): "image" | "video" | "audio" | "document" | "file" {
  if (taskType === "image") return "image";
  if (taskType === "video") return "video";
  if (taskType === "audio" || taskType === "tts") return "audio";
  return "file";
}

/**
 * The renderable media modality for the activity-feed preview (#1622), or
 * `undefined` when the task produces no previewable media. Normalizes
 * through {@link taskTypeToAssetKind} (tts→audio) and keeps only the three
 * modalities the HoverPreview can render — file (3d) drops to `undefined`
 * so the payload omits `kind` and stays valid.
 * @param taskType - The generation task type.
 * @returns `image` / `video` / `audio`, or `undefined` for non-media.
 */
export function mediaKindForActivity(
  taskType: string,
): "image" | "video" | "audio" | undefined {
  const kind = taskTypeToAssetKind(taskType);
  return kind === "image" || kind === "video" || kind === "audio"
    ? kind
    : undefined;
}

/** The extension each task type's output is stored under. */
const OUTPUT_EXTENSIONS: Record<string, string> = {
  image: ".png",
  video: ".mp4",
  audio: ".mp3",
  tts: ".mp3",
  three_d: ".glb",
};

/**
 * What each task type's output is served as.
 *
 * The ticket has to declare this before a byte moves, so it comes off the task
 * type rather than off whatever a provider's response happened to say — the
 * same place the extension above comes from, which keeps the two agreeing.
 */
const OUTPUT_CONTENT_TYPES: Record<string, string> = {
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg",
  tts: "audio/mpeg",
  three_d: "model/gltf-binary",
};

/**
 * The type a run's model declares it returns, which its result is stored as
 * (inner#1305 §7.4). A mini-tool's job carries no model, so a model tool's is
 * the one the registry pins it to.
 * @param model - The job's model.
 * @param toolId - The job's mini-tool, when it runs one.
 * @returns The declared type, or undefined when the model declares none or
 *   the run has no model.
 */
export function declaredOutputType(model: string | undefined, toolId: string | undefined): string | undefined {
  const spec = toolId === undefined ? undefined : miniToolById(toolId);
  const runModel = model ?? (spec === undefined ? undefined : modelOf(spec));
  return runModel === undefined ? undefined : catalogEntryOf(modelCatalog.getModelCatalog(), runModel)?.output_type;
}

/**
 * The extension a result is stored under when its model declares the type it
 * returns (inner#1305), one per media type an upload may be.
 */
const EXTENSION_OF_TYPE: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/mp4": ".m4a",
  "audio/webm": ".webm",
};

/**
 * Put every output of a generation into R2, through the ingest Worker.
 *
 * Which lane an output takes is decided by where its bytes are (#181 §2):
 * the bytes of a file an upstream answered inline are ours to send, while an
 * upstream's temporary link is handed to the Worker to pull — the bytes behind
 * it never enter this process, because downloading and re-uploading them would
 * move every one of them twice.
 *
 * A URL that is already ours takes neither lane: a local mini-tool's output
 * has been through this once, and pulling our own object would store a second
 * copy of it.
 *
 * What comes back on each lane is the registered row's canonical URL. On a
 * within-studio dedup hit the ledger keeps an existing row whose key differs
 * from the one just written, and that one is queued for offline reclaim —
 * pinning it would 404 (storage rule ②).
 * @param outputs - Unified outputs, each possibly carrying a temp URL or raw buffer.
 * @param opts - Persistence context.
 * @param opts.taskType - Task type, which decides the key's segment and extension.
 * @param opts.userId - User the stored assets are attributed to.
 * @param opts.projectId - Project the assets belong to, if any.
 * @param opts.taskId - Producing task id (asset cost link).
 * @param opts.deadlineAt - When the task runs out; every store is cut there.
 * @param opts.outputType - The type the run's model declares it returns, which
 *   names the key's extension and the stored type in place of the task type's.
 * @returns The outputs with temp URLs / buffers replaced by canonical storage URLs.
 * @throws {Error} When an output could not be stored or registered. Registering
 *   is not separable here: the report the Worker sends is what registers, so a
 *   refusal comes back as the upload having failed (storage rule ③).
 */
export async function persistOutputs(
  outputs: PersistedOutput[],
  opts: { taskType: string; userId: string; projectId?: string; taskId: string; deadlineAt: number; outputType?: string | undefined },
): Promise<PersistedOutput[]> {
  const persisted: PersistedOutput[] = [];
  const adapter = await getStorageAdapter();
  const projectId = opts.projectId;

  /**
   * What this task's outputs are stored as.
   * @param contentType - The type the producer declared, when it declared one.
   * @returns The upload context for one of this task's outputs.
   */
  const uploadContext = (contentType?: string): BackendUploadContext => {
    // The project decides the owner studio, so an output that needs storing
    // and has no project has nowhere to be filed. This is only reached by an
    // output that does need storing, so a project-less task whose outputs are
    // already ours passes through untouched.
    if (projectId === undefined) {
      throw new Error(`task ${opts.taskId} has no project to own its outputs`);
    }
    return {
      projectId,
      actingUserId: opts.userId,
      assetSource: "ai",
      generationTaskId: opts.taskId,
      deadlineAt: opts.deadlineAt,
      taskType: opts.taskType,
      ext:
        (opts.outputType === undefined ? undefined : EXTENSION_OF_TYPE[opts.outputType]) ??
        OUTPUT_EXTENSIONS[opts.taskType] ??
        ".bin",
      contentType:
        contentType ?? opts.outputType ?? OUTPUT_CONTENT_TYPES[opts.taskType] ?? "application/octet-stream",
    };
  };

  for (const out of outputs) {
    const next: PersistedOutput = { ...out };
    const extra = next.extra ?? {};

    // Lane ②: the bytes of a file a model run answered with itself. They live
    // in extra.buffer / extra.contentType, where `produced` put them.
    if (Buffer.isBuffer(extra.buffer)) {
      try {
        const buf = extra.buffer;
        // These bytes are already resident, so the copy a Blob makes is the
        // one that was always going to happen.
        const stored = await storeBytes(
          new Blob([buf]),
          uploadContext(extra.contentType as string | undefined),
        );
        Object.assign(next, storedAsOutput(stored));
        logger.info({ size: buf.length, url: stored.fileUrl }, "Persisted inline output bytes");
      } finally {
        delete extra.buffer;
        delete extra.contentType;
      }
    } else if (
      typeof next.url === "string" &&
      next.url.startsWith("http")
    ) {
      if (adapter.keyFromUrl(next.url) === null) {
        // Lane ③: the ingest Worker pulls a provider's temporary link.
        const stored = await storeFromUrl(next.url, uploadContext());
        if (!next.extra) next.extra = {};
        next.extra.url_original = next.url;
        Object.assign(next, storedAsOutput(stored));
      } else if (projectId !== undefined) {
        // Existing objects are accepted without moving their bytes. The
        // ledger owns both metadata and the optional eligible video cover.
        const stored = await resolveRegisteredProjectMedia(projectId, next.url);
        delete next.cover_url;
        Object.assign(next, storedAsOutput(stored));
      }
    }

    persisted.push(next);
  }

  return persisted;
}

// ── A model run on Cloudflare (#1532 design 4.7, state table 5.8 F7) ──

/** What a model run launches with: the model, what it writes and what the user knows it as. */
interface ModelLaunch {
  model: string;
  modality: CatalogModality;
  /** One entry per output the task writes, in output order. */
  outputs: AigcOutputKind[];
  /** What the user knows the model as, for a failure that names it. */
  displayName: string;
}

/** Where a model run's instance stands, as this pickup found it. */
type CloudStep =
  | { kind: "message"; instanceId: string; grants: MiniToolJobOutput[]; message: AigcMessage }
  | { kind: "expired"; instanceId: string; grants: MiniToolJobOutput[] };

/** A result or cost message of an ai_ instance. */
type AigcMessage = AigcResultMessage | AigcCostMessage;

/** One clone a run made or retired, as the instance reports it. */
interface ReportedClone {
  upstream: string;
  kind: "voice" | "vocal" | "element";
  sourceKey: string;
  upstreamId: string;
}

/**
 * What one output is stored as, from the node type it lands on and the type its model declares.
 * @param taskType - The node type.
 * @param outputType - The type the model declares it returns, when it declares one.
 * @returns The output's kind.
 */
function outputKindOf(taskType: string, outputType: string | undefined): AigcOutputKind {
  return {
    taskType,
    ext: (outputType === undefined ? undefined : EXTENSION_OF_TYPE[outputType]) ?? OUTPUT_EXTENSIONS[taskType] ?? ".bin",
    contentType: outputType ?? OUTPUT_CONTENT_TYPES[taskType] ?? "application/octet-stream",
  };
}

/**
 * The launch of a job that runs a catalog model: a generation on the job's model, or a model mini-tool on the model
 * its registry entry pins, one output per declared output.
 * @param data - The job's data.
 * @returns The launch, or null for a job that runs no model.
 * @throws {Error} When a generation names no model.
 */
function modelLaunchOf(data: TaskJobData): ModelLaunch | null {
  let launch: Omit<ModelLaunch, "displayName">;
  if (data.source === "mini_tool" && data.toolId !== undefined) {
    const spec = miniToolById(data.toolId);
    if (spec === undefined || !isModelTool(spec)) return null;
    const outputType = declaredOutputType(undefined, data.toolId);
    launch = {
      model: spec.run.model,
      modality: spec.outputs[0]!.modality as CatalogModality,
      outputs: spec.outputs.map((output) => outputKindOf(output.modality, outputType)),
    };
  } else {
    if (!MODEL_TASK_TYPES.has(data.taskType)) return null;
    if (!data.model) throw new Error(`a ${data.taskType} task names no model`);
    launch = {
      model: data.model,
      modality: data.taskType as CatalogModality,
      outputs: [outputKindOf(data.taskType, declaredOutputType(data.model, undefined))],
    };
  }
  const entry = catalogEntryOf(modelCatalog.getModelCatalog(), launch.model);
  return { ...launch, displayName: entry?.display_name || launch.model };
}

/**
 * The output grants a model run on Cloudflare recorded with `callbackMode`, or null for any other task.
 * @param result - The task's stored result.
 * @returns The grants, in output order.
 */
function outputGrantsOf(result: unknown): MiniToolJobOutput[] | null {
  if (typeof result !== "object" || result === null) return null;
  const { callbackMode, outputGrants } = result as { callbackMode?: unknown; outputGrants?: unknown };
  return callbackMode === true && Array.isArray(outputGrants) ? (outputGrants as MiniToolJobOutput[]) : null;
}

/**
 * Whether a failure settled the task (`result.settledAt`, written with `failed` by a settling `markFailed`).
 * @param result - The task's stored result.
 * @returns True once settled.
 */
function settledAtOf(result: unknown): boolean {
  return typeof result === "object" && result !== null && typeof (result as { settledAt?: unknown }).settledAt === "string";
}

/**
 * Replay the closing effects of a task a failure already settled, idempotently: the hold released, each node's row
 * settled, the 3D row and the feed. The row, the history and the instance are left as they are.
 * @param runEnd - The run.
 * @param existing - The task row.
 * @returns A failure marker.
 */
async function replaySettledFailure(runEnd: RunContext, existing: TaskEntity): Promise<Record<string, unknown>> {
  const errorMessage = existing.errorMessage ?? ("internal" satisfies TaskFailureReason);
  const outcome: FailedOutcome = errorMessage === new DeadlinePassed().message ? "expired" : "failed";
  logger.info({ taskId: runEnd.taskId }, "task_already_settled_replaying_closing_effects");
  await releaseRunHold(runEnd.taskId, runEnd.userId);
  if (runEnd.canvasDocName) {
    await settleFailedBestEffort(runEnd.streamRedis, runEnd.canvasDocName, runEnd.nodeIds, errorMessage, runEnd.taskId, outcome);
  }
  if (runEnd.sceneRowId !== undefined) {
    await settleSceneRow(runEnd.taskId, runEnd.sceneRowId, { outcome: "failed", errorMessage });
  }
  if (runEnd.projectId) {
    await recordGenerationActivity({
      projectId: runEnd.projectId,
      userId: runEnd.userId,
      taskId: runEnd.taskId,
      succeeded: false,
      spaceId: runEnd.spaceId,
      nodeId: runEnd.nodeIds.length === 1 ? runEnd.nodeIds[0] : null,
      source: runEnd.source,
      toolName: runEnd.toolId,
      model: runEnd.model,
      errorMessage,
    });
  }
  return { failed: true, reason: errorMessage };
}

/**
 * Remove the instance's message from the job, once what it said is committed or set aside.
 * @param job - The job.
 */
async function clearMessage(job: Job<TaskJobData>): Promise<void> {
  if (job.data.callbackMessage === undefined) return;
  const { callbackMessage: _done, ...rest } = job.data;
  await job.updateData(rest);
}

/**
 * Read a message body as this task's own instance's result or cost message.
 * @param body - The body, as the pull loop or the status route handed it over.
 * @param taskId - The task.
 * @param instanceId - The task's instance.
 * @returns The message, or null for a body that is not one from this instance.
 */
function aigcMessageOf(body: unknown, taskId: string, instanceId: string): AigcMessage | null {
  const parsed = completionMessageSchema.safeParse(body);
  if (!parsed.success) return null;
  const message = parsed.data;
  if (message.kind !== "aigc_result" && message.kind !== "aigc_cost") return null;
  return message.source === instanceId && message.objectId === taskId ? message : null;
}

/**
 * The message this pickup was woken by, when it is one from the task's own instance; any other is set aside.
 * @param job - The job.
 * @param instanceId - The task's instance.
 * @returns The message, or null.
 */
async function wokenBy(job: Job<TaskJobData>, instanceId: string): Promise<AigcMessage | null> {
  const body = job.data.callbackMessage;
  if (body === undefined) return null;
  const message = aigcMessageOf(body, job.data.taskId, instanceId);
  if (message !== null) return message;
  // An older instance's message, or one that cannot be read: the instance's status says where the run is.
  logger.warn({ taskId: job.data.taskId, instanceId }, "aigc_message_set_aside");
  await clearMessage(job);
  return null;
}

/**
 * The launch spec of a run. A run none of whose candidates has a key fails for good, naming the variables.
 * @param job - The job.
 * @param launch - The run's launch.
 * @param deadlineAt - The task's deadline.
 * @returns The spec and the sealed keys.
 * @throws {MediaRunFailed} When no candidate upstream can take the run.
 */
async function launchSpecOf(job: Job<TaskJobData>, launch: ModelLaunch, deadlineAt: number): Promise<LaunchSpec> {
  try {
    return await launchSpecFor({
      taskId: job.data.taskId,
      modality: launch.modality,
      model: launch.model,
      params: job.data.params,
      projectId: job.data.projectId,
      outputCount: launch.outputs.length,
      deadlineAt,
    });
  } catch (err) {
    if (err instanceof NoUpstreamAvailable) throw new MediaRunFailed(err, [], launch.displayName);
    throw err;
  }
}

/** One pickup of a model run on Cloudflare, before its conclusion. */
interface CloudPickup {
  job: Job<TaskJobData>;
  launch: ModelLaunch;
  /** The grants recorded with `callbackMode`; null before the first pickup opened them. */
  grants: MiniToolJobOutput[] | null;
  waiter: CompletionWaiter;
  deadlineAt: number;
}

/**
 * Create the task's instance and sleep until its final check; a create that fails waits locally and creates again
 * under the same id.
 * @param pickup - The pickup.
 * @param instanceId - The task's instance.
 * @param grants - The task's grants.
 * @param now - Epoch ms.
 * @returns Never.
 * @throws {StillRunning} Always: until the final check, or a poll interval for a create that failed.
 * @throws {MediaRunFailed} When no candidate upstream can take the run.
 */
async function startInstance(pickup: CloudPickup, instanceId: string, grants: MiniToolJobOutput[], now: number): Promise<never> {
  const { job, deadlineAt } = pickup;
  const { spec, sealedKeys } = await launchSpecOf(job, pickup.launch, deadlineAt);
  try {
    await createAiInstance({ instanceId, taskId: job.data.taskId, waiter: pickup.waiter, spec, sealedKeys, grants, deadlineAt });
  } catch (err) {
    logger.warn({ err, taskId: job.data.taskId, instanceId }, "ai_instance_create_failed");
    throw new StillRunning(resumeAtFor("local", deadlineAt, now), "local");
  }
  throw new StillRunning(resumeAtFor("remote", deadlineAt, now), "remote");
}

/**
 * Restart an instance that errored; a restart that fails is checked again on the next pickup.
 * @param taskId - The task.
 * @param instanceId - The instance.
 */
async function restartInstance(taskId: string, instanceId: string): Promise<void> {
  try {
    await restartAiInstance(instanceId);
  } catch (err) {
    logger.warn({ err, taskId, instanceId }, "ai_instance_restart_failed");
  }
}

/**
 * Terminate an instance the task ended on our side; the task's conclusion is committed already and stands either way.
 * @param taskId - The task.
 * @param instanceId - The instance.
 */
async function terminateInstance(taskId: string, instanceId: string): Promise<void> {
  try {
    await terminateAiInstance(instanceId);
  } catch (err) {
    logger.error({ err, taskId, instanceId }, "ai_instance_terminate_failed");
  }
}

/**
 * One pickup of a model run on Cloudflare (design 4.7, 4.4). The first opens one grant per output, records
 * `callbackMode` with the grants in one write, creates the instance and sleeps until the final check. A later one
 * reads the message it was woken by, or else the instance's status route: an instance still running is checked again
 * later, an errored one restarted, a missing one created again before the deadline, and one that ran out of time ends
 * the task as expired.
 * @param pickup - The pickup.
 * @returns The instance's conclusion, or the run's expiry.
 * @throws {StillRunning} When the run goes on.
 * @throws {MediaRunFailed} When no candidate upstream can take the run.
 * @throws {Error} When the grants cannot be opened or recorded; the queue retries.
 */
async function stepOnCloudflare(pickup: CloudPickup): Promise<CloudStep> {
  const { job, deadlineAt } = pickup;
  const { taskId, userId, projectId } = job.data;
  const instanceId = await workflowInstanceId("ai", taskId);
  const now = Date.now();
  if (pickup.grants === null) {
    if (projectId === undefined) throw new Error(`task ${taskId} has no project to own its outputs`);
    await clearMessage(job);
    const grants = await openAigcOutputs({ projectId, actingUserId: userId, taskId, deadlineAt, outputs: pickup.launch.outputs });
    // "Holds callbackMode" is "its grants are open" (design 4.7): both land in one write, before the instance starts.
    await taskRepo.recordCallbackMode(taskId, grants);
    return startInstance(pickup, instanceId, grants, now);
  }
  const grants = pickup.grants;
  const pastDeadline = now >= deadlineAt;
  const message = await wokenBy(job, instanceId);
  if (message !== null) {
    if (message.status !== "instance_error") return { kind: "message", instanceId, grants, message };
    if (pastDeadline) return { kind: "expired", instanceId, grants };
    await restartInstance(taskId, instanceId);
    await clearMessage(job);
    throw new StillRunning(now + getWorkerConfig().poll_interval, "remote");
  }

  const read = await readRemoteWithRetries(() => readAiInstance(instanceId));
  if (!read.ok) {
    logger.warn({ err: read.err, taskId, instanceId }, "ai_instance_read_failed");
    if (pastDeadline) return { kind: "expired", instanceId, grants };
    throw new StillRunning(now + getWorkerConfig().poll_interval, "remote");
  }
  const reading = read.value;
  if (reading === null) {
    if (!pastDeadline) return startInstance(pickup, instanceId, grants, now);
    // Only after our services were down past the instance's retention.
    logger.error({ taskId, instanceId }, "ai_instance_missing");
    return { kind: "expired", instanceId, grants };
  }
  if (reading.status === "complete") {
    const output = aigcMessageOf(reading.output, taskId, instanceId);
    if (output !== null && output.status !== "instance_error") return { kind: "message", instanceId, grants, message: output };
    logger.error({ taskId, instanceId }, "ai_instance_output_unreadable");
    return { kind: "expired", instanceId, grants };
  }
  if (reading.status === "terminated" || pastDeadline) return { kind: "expired", instanceId, grants };
  if (reading.status === "errored") {
    await restartInstance(taskId, instanceId);
    throw new StillRunning(now + getWorkerConfig().poll_interval, "remote");
  }
  throw new StillRunning(resumeAtFor("remote", deadlineAt, now), "remote");
}

/**
 * Read a list of a message's costs with provider's schema; an entry that does not read is logged and left out.
 * @param taskId - The task, for the log.
 * @param entries - The entries.
 * @returns The costs.
 */
function costsFrom(taskId: string, entries: readonly unknown[]): Cost[] {
  const costs: Cost[] = [];
  for (const entry of entries) {
    const parsed = costSchema.safeParse(entry);
    if (parsed.success) costs.push(parsed.data);
    else logger.warn({ taskId, entry }, "cost_unreadable");
  }
  return costs;
}

/**
 * What one looked-up cost found; a lookup that came back still pending, or none at all, is missing.
 * @param taskId - The task, for the log.
 * @param found - What the cost message carries for it.
 * @returns The cost.
 */
function foundCost(taskId: string, found: unknown): Cost {
  const [cost] = found === undefined ? [] : costsFrom(taskId, [found]);
  return cost === undefined || cost.state === "pending" ? { state: "missing", reason: "never answered" } : cost;
}

/**
 * Read the clones a message reports; an entry that is not one is logged and left out.
 * @param taskId - The task, for the log.
 * @param entries - The entries.
 * @returns The clones.
 */
function clonesFrom(taskId: string, entries: readonly unknown[]): ReportedClone[] {
  const clones: ReportedClone[] = [];
  for (const entry of entries) {
    const clone = entry as Partial<ReportedClone> | null;
    if (
      typeof clone?.upstream === "string" &&
      (clone.kind === "voice" || clone.kind === "vocal" || clone.kind === "element") &&
      typeof clone.sourceKey === "string" &&
      typeof clone.upstreamId === "string"
    ) {
      clones.push({ upstream: clone.upstream, kind: clone.kind, sourceKey: clone.sourceKey, upstreamId: clone.upstreamId });
    } else {
      logger.warn({ taskId, entry }, "clone_unreadable");
    }
  }
  return clones;
}

/**
 * Write back the clones a run made and retired into the studio's cache, and log what provider asked to be logged
 * (as the in-process run's `absorb` did).
 * @param runEnd - The run.
 * @param message - The instance's message.
 */
async function absorbMessage(runEnd: RunContext, message: AigcMessage): Promise<void> {
  const { taskId, projectId } = runEnd;
  for (const entry of message.warnings) {
    const warning = entry as { code?: unknown; detail?: unknown } | null;
    if (typeof warning?.code !== "string") continue;
    const detail = typeof warning.detail === "object" && warning.detail !== null ? warning.detail : {};
    logger.warn({ taskId, ...detail }, warning.code);
  }
  if (projectId === undefined) return;
  const made = clonesFrom(taskId, message.clones);
  const retired = clonesFrom(taskId, message.retiredClones);
  if (made.length === 0 && retired.length === 0) return;
  const studioId = await assetService.resolveOwnerStudioId(projectId);
  for (const clone of made) await upstreamCloneRepo.recordClone(studioId, clone.upstream, clone.kind, clone.sourceKey, clone.upstreamId);
  for (const clone of retired) await upstreamCloneRepo.retireClone(studioId, clone.upstream, clone.kind, clone.upstreamId);
}

/**
 * What a failed run's row holds: an upstream's own words after its name, as before the move; otherwise the reason.
 * @param message - The instance's message.
 * @returns The stored failure.
 */
function failedRunMessage(message: AigcMessage): string {
  if (message.servedBy !== undefined && message.upstreamMessage !== undefined) {
    return `${message.servedBy} task failed: ${message.upstreamMessage}`;
  }
  return message.reason ?? message.upstreamMessage ?? ("internal" satisfies TaskFailureReason);
}

/**
 * Register one stored output against its grant (design 4.2's shared registration, idempotent by key).
 * @param taskId - The task, for the log.
 * @param report - The Worker's report on the stored object.
 * @returns The stored output, or the reason it was refused.
 * @throws {Error} When the ledger cannot be read or written; the queue retries.
 */
async function registerOutput(taskId: string, report: StorageReport): Promise<{ output: PersistedOutput } | { refused: string }> {
  const { outcome } = await settleMeasuredUpload({ storageKey: report.storageKey, status: "done", report });
  // What registration could not do beside the upload comes back as `…Failed` flags: each is the only account of it.
  const failed = Object.entries(outcome).filter(([flag, set]) => flag.endsWith("Failed") && set === true).map(([flag]) => flag);
  if (failed.length > 0) logger.error({ taskId, key: report.storageKey, failed }, "aigc_output_side_effects_failed");
  if (outcome.status !== "registered" && outcome.status !== "already_registered") {
    logger.warn({ taskId, key: report.storageKey, status: outcome.status }, "aigc_output_refused");
    return { refused: outcome.status === "rejected" ? outcome.reason : "internal" };
  }
  logger.info({ taskId, key: report.storageKey, status: outcome.status }, "aigc_output_registered");
  return {
    output: storedAsOutput({
      fileUrl: outcome.fileUrl,
      coverUrl: outcome.coverUrl,
      width: outcome.width,
      height: outcome.height,
      durationSeconds: outcome.durationSeconds,
      mimeType: outcome.mimeType,
      sizeBytes: outcome.sizeBytes,
      assetId: outcome.assetId,
      kind: outcome.kind,
    }),
  };
}

/** A model run's pickup that found its instance's conclusion. */
interface CloudConclusion {
  job: Job<TaskJobData>;
  token: string | undefined;
  runEnd: RunContext;
  taskType: string;
  startedAt: Date;
  launch: ModelLaunch;
  step: CloudStep;
}

/**
 * Conclude a model run from its instance's conclusion (design 4.7): the clones written back, then a done run's
 * outputs registered grant by grant and the run charged on the dollars it reported, converted to credits by the
 * deployment's multiplier, or completed to wait on its pending costs; a failed run settled without a charge; an
 * expired one settled as expired and its instance terminated. The message is cleared once the conclusion is
 * committed.
 * @param conclusion - The pickup and what it found.
 * @returns The task's result, or a failure marker.
 * @throws {DelayedError} When the task waits on its cost.
 * @throws {Error} When the ledger or a delivery write fails; the job is delivered again and concludes again.
 */
async function concludeOnCloudflare(conclusion: CloudConclusion): Promise<Record<string, unknown>> {
  const { job, runEnd, launch, step } = conclusion;
  const { taskId, nodeIds } = runEnd;
  /**
   * Settle the run as expired, the conclusion committed before the instance is terminated.
   * @returns A failure marker.
   */
  const expire = async (): Promise<Record<string, unknown>> => {
    await finishFailedRun({ ...runEnd, errorMessage: new DeadlinePassed().message, settles: true, outcome: "expired" });
    await terminateInstance(taskId, step.instanceId);
    await clearMessage(job);
    return { failed: true, reason: "expired" };
  };
  if (step.kind === "expired") return expire();
  const { message, grants } = step;
  await absorbMessage(runEnd, message);
  if (message.status === "expired") return expire();
  if (message.status !== "done") {
    const errorMessage = failedRunMessage(message);
    logger.warn({ taskId, reason: message.reason, costs: message.costs, passedOverCosts: message.passedOverCosts }, "failed_run_costs");
    await finishFailedRun({ ...runEnd, errorMessage, settles: true });
    await clearMessage(job);
    return { failed: true, reason: errorMessage };
  }

  // ─── Stage 2: register each output against its grant ─────────────
  // Only the grants this task opened are registered, in output order; an
  // output the instance stored past them was never one the task writes.
  const outputs: PersistedOutput[] = [];
  for (const grant of grants) {
    const report = message.outputs.find((output) => output.storageKey === grant.storageKey);
    if (report === undefined) continue;
    const registered = await registerOutput(taskId, report);
    if ("refused" in registered) {
      await finishFailedRun({ ...runEnd, errorMessage: registered.refused, settles: true });
      await clearMessage(job);
      return { failed: true, reason: "persist_failed" };
    }
    outputs.push(registered.output);
  }
  if (outputs.length < grants.length || (runEnd.source === "mini_tool" && nodeIds.length > 0 && outputs.length !== nodeIds.length)) {
    logger.error({ taskId, toolId: runEnd.toolId, outputs: outputs.length, grants: grants.length, nodes: nodeIds.length }, "aigc_output_count_mismatch");
    await finishFailedRun({ ...runEnd, errorMessage: "no_result" satisfies TaskFailureReason, settles: true });
    await clearMessage(job);
    return { failed: true, reason: "output_count_mismatch" };
  }

  // A cost message carries what each pending cost's lookup found, in the order of `pending`.
  const found = message.kind === "aigc_cost" ? message.pending.map((_, i) => foundCost(taskId, message.lookedUpCosts[i])) : [];
  const priced = pricedCosts(taskId, [...costsFrom(taskId, message.costs), ...found]);
  const pending = message.kind === "aigc_cost"
    ? priced.pending
    : [...priced.pending, ...costsFrom(taskId, message.pending).filter((cost): cost is Extract<Cost, { state: "pending" }> => cost.state === "pending")];
  // A step provider gave up is not charged; what it cost stays in the log.
  if (message.notice !== undefined) logger.warn({ taskId, notice: message.notice, passedOverCosts: message.passedOverCosts }, "optional_step_failed");
  const result: Record<string, unknown> = {
    callbackMode: true,
    outputGrants: grants,
    outputs,
    model: launch.model,
    ...(message.notice !== undefined && { notice: message.notice }),
  };
  return finishProduced({
    job,
    token: conclusion.token,
    runEnd,
    taskType: conclusion.taskType,
    result,
    outputs,
    run: { result, credits: priced.credits, pending, ...(message.servedBy !== undefined && { servedBy: message.servedBy }) },
    durationMs: Date.now() - conclusion.startedAt.getTime(),
    callbackMode: true,
    afterCommit: () => clearMessage(job),
  });
}

/**
 * How long a model run on Cloudflare holds its credits while it waits on its cost: past the window and its grace, by
 * one poll interval, so the pickup that bills it finds them held.
 * @param wait - The wait.
 * @param now - The clock now.
 * @returns When the hold may expire.
 */
function callbackHoldUntil(wait: CostWait, now: number): Date {
  return new Date(Math.max(now, wait.windowEndsAt) + getNodeTaskConfig().cost_wait_grace_ms + getWorkerConfig().poll_interval);
}

/**
 * Bill a model run on Cloudflare waiting on its cost (design 4.7, F7 "等花费"): on the costs its cost message found;
 * woken by anything else, on what the instance's status route answers once it ended; a run still going is checked
 * again every poll interval until the window and its grace run out, when the known part is billed as missing and the
 * instance terminated. A run never delivered is delivered first.
 * @param pickup - The task and its wait.
 * @returns The task's result.
 * @throws {DelayedError} When the cost is not in yet and the task checks again later.
 */
async function settleCallbackCostWait(pickup: CostWaitPickup): Promise<Record<string, unknown>> {
  const { job, token, runEnd, taskType, result } = pickup;
  const { taskId } = runEnd;
  const now = Date.now();
  await creditHoldService.extendHold(taskId, callbackHoldUntil(pickup.wait, now));
  const wait = await deliverWaiting(runEnd, taskType, result, pickup.durationMs, pickup.wait);
  if (wait.delivered === true && pickup.wait.delivered !== true) await taskRepo.updateCostWait(taskId, { ...result, costWait: wait });
  const instanceId = await workflowInstanceId("ai", taskId);
  const message = await wokenBy(job, instanceId);

  let ended: AigcMessage | null = null;
  let terminate = false;
  if (message?.kind === "aigc_cost") {
    ended = message;
  } else if (message === null && now < wait.windowEndsAt) {
    return await comeBackFor(job, token, taskId, wait.windowEndsAt, result);
  } else {
    const read = await readRemoteWithRetries(() => readAiInstance(instanceId));
    const reading = read.ok ? read.value : undefined;
    if (!read.ok) logger.warn({ err: read.err, taskId, instanceId }, "ai_instance_read_failed");
    if (reading?.status === "complete") {
      ended = aigcMessageOf(reading.output, taskId, instanceId);
    } else if (reading !== null && reading?.status !== "terminated") {
      // Still going (its last lookup or message not done yet), errored, or not read.
      if (reading?.status === "errored") await restartInstance(taskId, instanceId);
      if (now < wait.windowEndsAt + getNodeTaskConfig().cost_wait_grace_ms) {
        await clearMessage(job);
        return await comeBackFor(job, token, taskId, now + getWorkerConfig().poll_interval, result);
      }
      terminate = true;
    }
  }

  // The looked-up costs, in the order of the pending ones; a run that ended without them bills the known part.
  const lookedUp = ended?.kind === "aigc_cost" ? ended.lookedUpCosts : [];
  const pending = pickup.pending.map((entry, i) =>
    entry.cost !== undefined && entry.cost.state !== "pending" ? entry : { ...entry, cost: foundCost(taskId, lookedUp[i]) },
  );
  const final = { ...result, costWait: { ...wait, attempts: wait.attempts + 1 }, pendingCosts: pending };
  await taskRepo.updateCostWait(taskId, final);

  // #1580 zombie fence, as before every charge.
  if (!(await verifyJobLockOwnership(job, token, getWorkerConfig().lock_duration_ms))) {
    logger.error({ taskId, jobId: job.id }, "job_lock_lost_zombie_execution_aborting_before_billing");
    return { failed: true, reason: "job_lock_lost_zombie" };
  }
  await billWaitingTask(runEnd, taskType, final, pickup.durationMs, wait, pending);
  if (terminate) await terminateInstance(taskId, instanceId);
  await clearMessage(job);
  return final;
}

// ── Execution Path Helpers ───────────────────────────────────────────

interface RunMiniToolOpts {
  /** The registry id the job names. */
  toolId: string;
  params: Record<string, unknown>;
  /** The stored object a container tool reads. */
  sourceKey?: string;
  /** The stored objects a join reads after its source, in order. */
  extraKeys?: string[];
  userId: string;
  projectId: string | undefined;
  taskId: string;
  /** The task's deadline, in epoch milliseconds. */
  deadlineAt: number;
  /** The running queue job, which a container's completion message wakes; a container tool needs it. */
  waiter?: CompletionWaiter;
  /** Whether no retry follows this attempt. */
  lastAttempt: boolean;
}

/**
 * Execution path 1: run a container mini-tool as a container job (inner#888
 * §6.2). A model tool runs on its pinned model as an ai_ instance, which the
 * task starts itself (#1532 design 4.7), never through here.
 *
 * Exported for its tests.
 * @param opts - The run.
 * @returns What the run produced and what it cost.
 * @throws {Error} When the registry holds no such container tool, or the run has no project, source or waiter.
 */
export async function runMiniTool(opts: RunMiniToolOpts): Promise<RunProduce> {
  const { toolId, params, userId, projectId, taskId, deadlineAt, waiter } = opts;
  const spec = miniToolById(toolId);
  if (!spec) throw new Error(`mini-tool ${toolId} is not in the registry`);
  if (isModelTool(spec)) throw new Error(`mini-tool ${toolId} runs as an ai_ instance, never in runMiniTool`);

  if (spec.run.kind === "container") {
    // Its outputs are stored against the project's studio, and its source is
    // the stored object the server resolved the request's address to.
    if (projectId === undefined || opts.sourceKey === undefined || waiter === undefined) {
      throw new Error(`mini-tool ${toolId} ran with no project, no source key or no waiter`);
    }
    const [result, credits] = await runContainerJob(spec, spec.run.op, {
      taskId,
      userId,
      projectId,
      params,
      sourceKey: opts.sourceKey,
      ...(opts.extraKeys !== undefined && { extraKeys: opts.extraKeys }),
      deadlineAt,
      waiter,
    });
    return { result, credits, pending: [] };
  }

  throw new Error(`mini-tool ${toolId} runs in the browser and never reaches the worker`);
}

/**
 * Execution path 2: read one node's media into text.
 *
 * The capability lives in `@breatic/domain` and the agent's tool calls the
 * same one: getting the media and asking about it is one order of steps with
 * one set of limits between them, and a second assembly of it here would
 * classify failures its own way. This path supplies the figures — its own,
 * from `config/understand.yaml`, sized for one press producing one task —
 * and hands over.
 *
 * The task reads the node's source URL and returns text to that node.
 *
 * Exported so a test that pins what this path sends can call it.
 * @param params - Task params carrying `source_type`, `source_url` and an optional prompt.
 * @param usage - The task's recorder; the call is recorded on it.
 * @param deadlineAt - When the task runs out; every part of the reading gets
 *   what is left of it (inner#1367).
 * @param execution - Stable task identity and ownership for long-media processing.
 * @param execution.taskId - The durable task identifier.
 * @param execution.projectId - The owning project, when the task has one.
 * @param execution.actorUserId - The user who initiated the task.
 * @param execution.waiter - The running queue job, which a long-media round's completion message wakes.
 * @returns A `[result, credits, servedBy]` tuple: one output holding the text, the credits of what is known, unrounded
 *   (the charge rounds them once), and the upstream that billed the reading (none when nothing was billed).
 * @throws {MediaUnavailable} when the address yields no usable media.
 * @throws {UnderstandRefused} when the service would not answer.
 * @throws {StillRunning} when the Container is still producing registered segments or every reading place is taken.
 * @throws {Error} when canonical asset or long-media processing fails.
 * @throws {AnsweredNothing} when an understanding returns empty text.
 * @throws {TranscriptionBlocked} when a content filter blocks a transcription.
 * @throws {CutShort} when a transcription reaches the output ceiling.
 * @throws {StoppedPartWay} when a transcription ends for another abnormal reason.
 */
export async function runUnderstand(
  params: Record<string, unknown>,
  usage: UsageRecorder,
  deadlineAt: number,
  execution?: { taskId: string; projectId?: string; actorUserId: string; waiter?: CompletionWaiter },
): Promise<[Record<string, unknown>, number, string | undefined]> {
  const sourceType = params.source_type as string;
  const cfg = getUnderstandConfig();
  // A transcription is the same reading with its own question and allowance
  // (inner#856): a transcript is every word said, and asking for an answer
  // language makes the model translate.
  const transcribing = isTranscription(params);
  // A job queued before #1378 was deployed names the locale only under its
  // old name. Carries the old name until #1387 removes it, in the release
  // that also runs the rename migration again.
  const userLocale = params.user_locale ?? params.reader_locale;
  const question = transcribing
    ? transcribeQuestion(sourceType, params.keep_fillers !== false, userLocale)
    : understandQuestion(params.prompt, sourceType, userLocale);

  let servedBy: string | undefined;
  /**
   * Hand the lookups of the answers a failed reading was billed for to be recorded; the failed task charges nothing.
   * @returns Nothing once they are queued, or the failure to queue them logged.
   */
  const recordUnpriced = async (): Promise<void> => {
    const lookups = usage.awaitingLookup();
    if (lookups.length === 0) return;
    await handOffLookups(lookups, usage.operation, { description: "Task: understand", charge: false })
      .catch((err: unknown) => logger.error({ err, operationKey: usage.operation.operationKey }, "usage_lookup_enqueue_failed"));
  };
  /**
   * Record one billed answer of this run.
   * @param cost - What it cost.
   * @param upstream - The upstream that billed it.
   */
  const record = (cost: Cost, upstream: string): void => {
    servedBy = upstream;
    usage.recordModelCall({ source: "model", model: UNDERSTAND_PINS.model, upstream, cost, requests: 1 });
  };

  let answer: Awaited<ReturnType<typeof understandMediaAt>>;
  try {
    const sourceUrl = params.source_url as string;
    const canCheckLongMedia = (sourceType === "audio" || sourceType === "video") &&
      execution?.projectId !== undefined && execution.taskId !== undefined;
    const storage = canCheckLongMedia ? await getStorageAdapter() : null;
    const sourceKey = storage?.keyFromUrl(sourceUrl) ?? null;
    const studioId = canCheckLongMedia && execution?.projectId
      ? await assetService.resolveOwnerStudioId(execution.projectId)
      : null;
    const sourceAsset = sourceKey && studioId ? await assetRepo.findLiveByKeyInStudio(studioId, sourceKey) : null;
    const shouldSegment = sourceAsset !== null && sourceAsset.sizeBytes > cfg.max_media_bytes &&
      (sourceAsset.mimeType.startsWith("audio/") || sourceAsset.mimeType.startsWith("video/"));

    if (shouldSegment && sourceAsset !== null && execution?.projectId && execution.taskId && execution.waiter) {
      const progress = await advanceLongMediaSegmentation({
        source: {
          key: sourceAsset.storageKey,
          sha256: sourceAsset.contentHash,
          sizeBytes: sourceAsset.sizeBytes,
          mimeType: sourceAsset.mimeType,
        },
        sourceUrl,
        actorUserId: execution.actorUserId,
        projectId: execution.projectId,
        operationId: execution.taskId,
        deadlineAt,
        maxSourceBytes: cfg.max_media_bytes,
        waiter: execution.waiter,
      });
      if (progress.kind === "pending") {
        // The Durable Object writes a completion message on every segment
        // change, stop and ending, which wakes the job sooner.
        throw new StillRunning(resumeAtFor("remote", deadlineAt, Date.now()), "remote");
      }
      const durableOperation = await openLongMediaBatchOperation({
        actorUserId: execution.actorUserId,
        projectId: execution.projectId,
        originKind: "canvas_task",
        originKey: execution.taskId,
        userActionKey: execution.taskId,
        source: {
          key: sourceAsset.storageKey,
          sha256: sourceAsset.contentHash,
          sizeBytes: sourceAsset.sizeBytes,
          mimeType: sourceAsset.mimeType,
        },
        question,
        model: UNDERSTAND_PINS.model,
        deadlineAt: new Date(deadlineAt),
      }, cfg.long_media.operation_lease_ms);
      try {
        answer = await withUnderstandSlot(() => understandMediaInBatches({
          question,
          maxBytes: cfg.max_media_bytes,
          maxItems: getAgentConfig().understand_media_max_items,
          ...readingLimitsUntil(deadlineAt, cfg.max_media_bytes),
          model: UNDERSTAND_PINS.model,
          maxOutputTokens: transcribing ? cfg.transcribe_max_output_tokens : cfg.max_output_tokens,
          checkpoint: durableOperation.checkpoint,
          signal: durableOperation.signal,
          onBilled: record,
        }, progress.segments));
        await durableOperation.complete();
      } finally {
        await durableOperation.release();
      }
    } else {
      answer = await withUnderstandSlot(() => understandMediaAt({
        items: [{
          url: sourceUrl,
          // The ledger's judgement outranks storage's filename-based type.
          ...(typeof params.source_mime_type === "string"
            ? { ledgerType: params.source_mime_type }
            : {}),
        }],
        question,
        model: UNDERSTAND_PINS.model,
        maxBytes: cfg.max_media_bytes,
        ...readingLimitsUntil(deadlineAt, cfg.max_media_bytes),
        maxOutputTokens: transcribing ? cfg.transcribe_max_output_tokens : cfg.max_output_tokens,
        onBilled: record,
      }));
    }
  } catch (err) {
    // A call the service billed before failing was recorded; its row lands
    // before the failure goes on, and a row that cannot be written is logged
    // rather than let it replace the failure the run is really ending with.
    await usage.settle().catch((recordErr: unknown) =>
      logger.error({ err: recordErr }, "agent_usage_record_failed"),
    );
    await recordUnpriced();
    // A 403 is a key, a budget or a content block; only the upstream's own
    // word says which. A block was measured once in three sends of the same
    // audio, so a transcription takes it as one worth asking again.
    if (transcribing && err instanceof UnderstandRefused && err.blocked) {
      throw new TranscriptionBlocked("content_blocked");
    }
    throw err;
  }
  const credits = await usage.settle();
  try {
    if (transcribing) return [transcriptOf(answer), credits, servedBy];

    // A run that answered nothing finished having put nothing on the node.
    // Writing it would replace what the user had with an empty node while
    // the count says the run succeeded, so it fails instead and the row says
    // so. The call was still paid for — the media was the prompt — and its row
    // above says what it cost; a run that fails charges nothing.
    if (answer.text === "") throw new AnsweredNothing();
  } catch (err) {
    await recordUnpriced();
    throw err;
  }

  return [
    { outputs: [{ content: answer.text }], finish_reason: answer.finishReason },
    credits,
    servedBy,
  ];
}

/**
 * What a transcription puts on its node, or why it puts nothing (inner#856).
 *
 * A normal stop preserves the model's text verbatim, including empty text.
 * Explicit service failures do not write a partial result.
 * @param answer - What the model wrote and why it stopped.
 * @param answer.text - What the model wrote.
 * @param answer.finishReason - Why it stopped, in the service's own words.
 * @returns One output holding the transcript.
 * @throws {TranscriptionBlocked} when a content filter stopped the answer.
 * @throws {CutShort} when the answer reached the output ceiling.
 * @throws {StoppedPartWay} when it stopped for any other reason.
 */
function transcriptOf(
  answer: { text: string; finishReason: string },
): Record<string, unknown> {
  if (answer.finishReason === "content-filter") throw new TranscriptionBlocked("content-filter");
  if (answer.finishReason === "length") throw new CutShort();
  if (answer.finishReason !== "stop") throw new StoppedPartWay(answer.finishReason);
  return { outputs: [{ content: answer.text }], finish_reason: answer.finishReason };
}
