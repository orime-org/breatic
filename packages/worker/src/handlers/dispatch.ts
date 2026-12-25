// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * BullMQ job handlers for task execution.
 *
 * Task execution paths:
 * 1. Mini-tool analysis → its SQL-owned analysis lifecycle
 * 2. Planned mini-tool → its SQL-owned execution lifecycle
 * 3. Mini-tool → a model run through provider, or a container job
 * 4. Understand → media analysis / ASR
 * 5. Generation → a model run through provider
 * 6. Mini-tool delivery and delivery discovery → runMiniToolDeliveryJob
 *
 * Anything else throws.
 */


import { logLines } from "@worker/services/log-lines.js";
import { DelayedError, WaitingChildrenError, type Job } from "bullmq";
import { ContainerJobFailed, runContainerJob } from "@worker/handlers/container/run-container-job.js";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolExecutionTask } from "@worker/handlers/mini-tool/run-execution-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { runMiniToolDeliveryJob } from "@worker/handlers/mini-tool/delivery-worker.js";
import { MINI_TOOL_DELIVERY_JOB, MINI_TOOL_DELIVERY_DISCOVERY_JOB, type MiniToolDeliveryWake, type MiniToolDeliveryDiscovery } from "@breatic/core";
import { assertBeforeDeadline, DeadlinePassed, extensionOfMediaType, type CompletionWaiter, type HalfWidthRoll } from "@breatic/shared";
import { StillRunning } from "@worker/handlers/still-running.js";
import { SyncChildAdded, type SyncParent } from "@worker/handlers/provider-sync-wait.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { taskDeadline } from "@worker/handlers/task-deadline.js";
import { withUnderstandSlot } from "@worker/handlers/understand-slots.js";
import { announceSpaceTasksVersion, getStreamRedis, getWorkerConfig, projectActivitiesRepo, projectsRepo, publishActivityNew } from "@breatic/core";
import { runWithConsent } from "@breatic/core";
import { getStorageAdapter, getUnderstandConfig, getAgentConfig } from "@breatic/core";
import { accountKeyFailureIn, costsOf, noteFailedCall, type Cost, type KeySet } from "@breatic/provider";
import { ticketState, type MediaOutput } from "@breatic/provider/media";
import { failureOutcome, gradeFailure, keyOwnerOf, RESULT_STEP, RUN_STEP_JOB, taskRepo, taskService, upstreamStepRepo, type MiniToolAnalysisJob, type MiniToolExecutionJob } from "@breatic/domain";
import { creditHoldService, creditLotService, toChargeCredits } from "@breatic/domain";
import { modelCatalog, nodeHistoryService, provider, sceneTaskService } from "@breatic/domain";
import {
  assetRepo,
  assetService,
  createUsageRecorder,
  handOffLookups,
  keysById,
  materialFacts,
  settleTaskForNode,
  readingLimitsUntil,
  understandMediaAt,
  understandMediaInBatches,
  openLongMediaBatchOperation,
  advanceLongMediaSegmentation,
  LongMediaProcessingFailed,
  UnderstandRefused,
  UNDERSTAND_PINS,
} from "@breatic/domain";
import type { AigcOutputKind, MaterialTable, UsageRecorder } from "@breatic/domain";
import {
  AnsweredNothing,
  CutShort,
  StoppedPartWay,
  TranscriptionBlocked,
  settlesNow,
} from "@worker/handlers/understand-failure.js";
import { storedFailure } from "@worker/handlers/stored-failure.js";
import {
  settleHandoverOutputs,
  storeOutputsAtIngest,
  voidOutputGrants,
  type FactOutput,
  type OutputGrant,
  type OutputsStanding,
} from "@worker/handlers/aigc/store-outputs.js";
import { resolveRegisteredProjectMedia } from "@worker/services/project-media.service.js";
import {
  cellsOf,
  isOneVersion,
  generationMetadata,
  missingOf,
  nodeResultOf,
  nodeResultsFrom,
  storedAsOutput,
  type MissingOutput,
  type PersistedOutput,
  type StoredCell,
} from "@worker/handlers/persisted-output.js";
import { canvasSpaceDocName, encodeTaskFailure, NO_CONSENT, threeDSpaceDocName, type ConsentSnapshot, type GenerationSource } from "@breatic/shared";
import { MINI_TOOL_ANALYSIS_JOB, catalogEntryOf, isModelTool, miniToolById, modelOf, modelRunOf, type MiniToolOutput } from "@breatic/shared/mini-tools";
import { fillResultMedia, OUTPUT_COUNT_TASK_TYPES, outputCountFor, requestsFor, resolveParams, type NodeResultCell, type NodeTaskCountsEvent, type NodeTaskResult, type TaskEntity, type TaskFailureReason } from "@breatic/shared";
import { logger } from "@breatic/core";
import { abandonedCosts, runModelTask, stepTickets, type ModelTask } from "@worker/handlers/model-task.js";
import { MediaRunFailed, ToolNotOffered, type MediaRunDone } from "@worker/handlers/media-run.js";
import { displayNameOf, entryOf, type CatalogModality } from "@worker/handlers/model-params.js";
import {
  billedCredits,
  cellBilledCredits,
  costWaitOf,
  holdUntil,
  lastLookup,
  lookUp,
  nextLookupAt,
  openWait,
  pricedCosts,
  unanswered,
  keyRowOf,
  partOf,
  payerOf,
  type CostWait,
  type LookupKeys,
  type RecordAs,
  type WaitingCost,
  liveKeys,
} from "@worker/handlers/cost-wait.js";
import { understandQuestion } from "@worker/handlers/understand-question.js";
import { evenShares, splitChargedCredits } from "@worker/handlers/split-charge.js";
import {
  isTranscription,
  transcribeQuestion,
} from "@worker/handlers/transcribe-question.js";
import { reportFirstGeneration } from "@worker/handlers/first-generation.js";
import { settleChargeLogged } from "@worker/handlers/settle-charge.js";
import { draftBaseOf, draftInfoOf } from "@worker/handlers/draft-info.js";
import { passRunningGate } from "@worker/handlers/running-gate.js";
import { takeRunStepJob, type RunStepJob } from "@worker/handlers/run-step.js";

/** The task types that run a catalog model. */
const MODEL_TASK_TYPES: ReadonlySet<string> = new Set(["image", "audio", "video", "tts", "three_d"]);


/** The model a cost's call was made on, when a run made calls on two (inner#1696). */
type OnModel = { model?: string };

/** What a run produced and what it cost, as the completion reads it. */
export interface RunProduce {
  /** The outputs and whatever else the run reported. */
  result: Record<string, unknown>;
  /** The credits of what is known of its cost. */
  credits: number;
  /**
   * Costs no upstream has billed yet; the task waits on them before it is billed. On a run of several results each
   * names the results its request landed (`cells`), whose history rows share it evenly (inner#2037, inner#2370);
   * `cell`, one result, is read only on costs recorded before that.
   */
  pending: Array<Extract<Cost, { state: "pending" }> & { cell?: number; cells?: number[] } & OnModel>;
  /** The upstream that served a model run, which the charge names. */
  servedBy?: string;
  /** How its pending calls are recorded once looked up. */
  recordAs?: RecordAs;
  /** A model run's costs, each saying who paid it, for its usage rows (inner#1953). */
  costs?: (Cost & OnModel)[];
  /** A model run's vendor-returned fact and the bytes it answered inline, which only this pickup holds. */
  fact?: { runDone: RunDone; inline: (Blob | undefined)[] };
}

/**
 * What the vendor answered a model run, written on the task row before anything else happens to it (`result.runDone`,
 * inner#2072): the outputs the task writes (links, or markers for bytes answered inline), what it cost and
 * who served it. Once written, the run is never asked of the vendor again; it is billed from this.
 */
export interface RunDone {
  outputs: FactOutput[];
  model: string;
  notice?: string;
  servedBy: string;
  credits: number;
  pending: (Extract<Cost, { state: "pending" }> & OnModel)[];
  /** What the optional steps provider gave up cost; never charged. */
  passedOverCosts: Cost[];
  costs?: (Cost & OnModel)[];
  recordAs?: RecordAs;
  /** The nodes the run made no output for, each with its reason (inner#2082). */
  missing?: MissingOutput[];
  /** The gateway's reference to the draft the run made (inner#2410, inner#2425); kept off the node and the history. */
  draftRef?: string;
}

/** The kind of medium a URL's file extension names, for an output the upstream gave no type. */
const MODALITY_OF_EXTENSION: Readonly<Record<string, string>> = {
  ".mp4": "video", ".mov": "video", ".m4v": "video",
  ".mp3": "audio", ".wav": "audio", ".m4a": "audio", ".aac": "audio", ".flac": "audio", ".ogg": "audio",
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image",
};

/**
 * The kind of medium an output is: the family of the type it was answered as, or what its URL's extension names.
 * @param output - The output.
 * @returns `video`, `audio`, `image` or another type's family; undefined when neither says.
 */
function modalityOf(output: MediaOutput): string | undefined {
  if (output.contentType !== undefined) return output.contentType.split("/")[0];
  if (output.kind !== "url") return undefined;
  const path = output.url.split(/[?#]/)[0]!;
  return MODALITY_OF_EXTENSION[path.slice(path.lastIndexOf(".")).toLowerCase()];
}

/**
 * The outputs of a run laid out in the order of the nodes waiting for them. A run that is no mini-tool's keeps its
 * outputs in order. A mini-tool's run whose results are matched by the track the upstream names each output
 * (inner#2082) gives each node the output of its track; a node whose track the answer lacks is left without one,
 * failing as `track_missing`, and outputs of tracks no node waits for are dropped. Any other mini-tool's run takes the
 * outputs of the medium its results are, when the upstream answered others beside them (a dubbed video's subtitles
 * and audio, inner#2082), and all of them when none says it is. A run whose one node takes every result
 * (inner#2467) keeps them all.
 * @param outputs - What provider answered, every one of them.
 * @param outputCount - How many outputs the task writes, unless its one node takes every result.
 * @param tool - The mini-tool's results, in node order; undefined for a run that is no mini-tool's.
 * @returns The outputs in node order and the nodes left without one.
 */
function laidOut(
  outputs: readonly MediaOutput[],
  outputCount: number,
  tool: readonly MiniToolOutput[] | undefined,
): { outputs: MediaOutput[]; missing: MissingOutput[] } {
  if (tool === undefined) return { outputs: outputs.slice(0, outputCount), missing: [] };
  if (tool.every((result) => result.track === undefined)) {
    const typed = outputs.filter((output) => modalityOf(output) === tool[0]?.modality);
    const kept = typed.length > 0 ? typed : outputs;
    if (takesEvery(tool)) return { outputs: [...kept], missing: [] };
    const picked = kept.slice(0, outputCount);
    // A run that answered some of its nodes lands those, and each node left without an output fails on its own, as a
    // node whose track is missing does (inner#2370: one of Suno Extend's two songs); a run that answered none fails whole.
    const short = picked.length === 0 ? 0 : outputCount - picked.length;
    const missing = Array.from({ length: short }, (_, i): MissingOutput => ({ index: picked.length + i, reason: "no_result" satisfies TaskFailureReason }));
    return { outputs: picked, missing };
  }
  const missing: MissingOutput[] = [];
  const matched: MediaOutput[] = [];
  tool.forEach(({ track }, index) => {
    const found = outputs.find((output) => output.label === track);
    if (found === undefined) missing.push({ index, reason: encodeTaskFailure("track_missing", { track }) });
    else matched.push(found);
  });
  return { outputs: matched, missing };
}

/**
 * Whether a mini-tool's one node takes every result its run answered, however many (inner#2467).
 * @param tool - The mini-tool's results, in node order; undefined for a run that is no model tool's.
 * @returns True when it does.
 */
function takesEvery(tool: readonly MiniToolOutput[] | undefined): boolean {
  return tool?.[0]?.every === true;
}

/**
 * The model a mini-tool's model run is pinned to and the results it writes, in node order, for the way its params
 * chose (inner#2082).
 * @param toolId - The mini-tool, when the run is one.
 * @param params - The run's params, which pick among a tool's ways to run.
 * @returns The model and the results, or undefined for a run that is no model tool's.
 */
export function miniToolRunOf(toolId: string | undefined, params: Readonly<Record<string, unknown>>): { model: string; outputs: readonly MiniToolOutput[] } | undefined {
  const spec = toolId === undefined ? undefined : miniToolById(toolId);
  return spec === undefined || !isModelTool(spec) ? undefined : modelRunOf(spec, params);
}

/**
 * The catalog model a task's run went out on, and its modality: the job's own for a generation, the tool's pinned one
 * for a model mini-tool's.
 * @param data - The job's data.
 * @param data.taskType - The task's type.
 * @param data.model - The model the job names, when it names one.
 * @param data.source - Where the task came from.
 * @param data.toolId - The mini-tool, when the task is one.
 * @param data.params - The run's params.
 * @returns The model and its modality, or undefined for a run of no catalog model.
 */
function modelRunIn(data: { taskType: string; model?: string; source?: string; toolId?: string; params: Readonly<Record<string, unknown>> }): { modality: CatalogModality; model: string } | undefined {
  if (data.model !== undefined && MODEL_TASK_TYPES.has(data.taskType)) return { modality: data.taskType as CatalogModality, model: data.model };
  const run = data.source === "mini_tool" ? miniToolRunOf(data.toolId, data.params) : undefined;
  return run === undefined ? undefined : { modality: run.outputs[0]!.modality as CatalogModality, model: run.model };
}

/**
 * A finished model run as the completion reads it: each output as an address or as bytes to store, and the
 * vendor-returned fact of the outputs the task writes. Only what our keys paid is charged. A run on an account's key
 * row (inner#1953) also carries its costs, so each is recorded as usage, an account's at 0 credits under its key row;
 * a run wholly on our keys is logged as before.
 * @param taskId - The task, for the log.
 * @param model - The model it ran on.
 * @param answered - What provider answered.
 * @param rows - The account key rows its account-paid costs are recorded under: the media's and the language-model
 *   step's, each null on our keys.
 * @param rows.keyId - The media's row.
 * @param rows.llmKeyId - The language-model step's row.
 * @param feature - What its usage rows say spent the account's key: a canvas generation or a mini-tool.
 * @param outputCount - How many outputs the task writes; the rest are not stored, unless its one node takes every result.
 * @param tool - A mini-tool's results, in node order, which pick the outputs each node takes (inner#2082).
 * @returns The run's outputs, costs and fact.
 */
export function produced(
  taskId: string,
  model: string,
  answered: MediaRunDone,
  rows: { keyId: string | null; llmKeyId: string | null },
  feature: ModelTask["feature"],
  outputCount: number,
  tool?: readonly MiniToolOutput[],
): RunProduce {
  const { keyId, llmKeyId } = rows;
  const laid = laidOut(answered.outputs, outputCount, tool);
  const done: MediaRunDone = { ...answered, outputs: laid.outputs };
  const missing = laid.missing.length === 0 ? {} : { missing: laid.missing };
  const outputs: PersistedOutput[] = done.outputs.map((output) =>
    output.kind === "url" ? { url: output.url } : { extra: { buffer: Buffer.from(output.bytes), contentType: output.contentType } },
  );
  // A step provider gave up is not charged; what it cost stays in the log.
  if (done.notice) logger.warn({ taskId, notice: done.notice, passedOverCosts: done.passedOverCosts }, "optional_step_failed");
  const draftRef = done.values?.[0];
  const drafted = draftRef === undefined ? {} : { draftRef };
  const produce: RunProduce = {
    result: { outputs, model, ...(done.notice && { notice: done.notice }), ...missing },
    ...pricedCosts(taskId, done.costs),
    servedBy: done.servedBy,
    ...((keyId !== null || llmKeyId !== null) && {
      costs: done.costs,
      recordAs: { feature, model, ...(keyId !== null && { keyId }), ...(llmKeyId !== null && { llmKeyId }) },
    }),
  };
  const { result: _result, fact: _fact, ...priced } = produce;
  return {
    ...produce,
    fact: {
      runDone: {
        ...priced,
        servedBy: done.servedBy,
        outputs: done.outputs.map((output) => (output.kind === "url" ? { url: output.url } : { inline: true, contentType: output.contentType })),
        model,
        ...(done.notice && { notice: done.notice }),
        passedOverCosts: done.passedOverCosts,
        ...missing,
        ...drafted,
      },
      inline: done.outputs.map((output) => (output.kind === "bytes" ? new Blob([Buffer.from(output.bytes)]) : undefined)),
    },
  };
}

/**
 * The run a vendor-returned fact stands for, as the completion bills it.
 * @param runDone - The fact.
 * @returns The run.
 */
function produceOf(runDone: RunDone): RunProduce {
  const { outputs: _outputs, model, notice, passedOverCosts: _passed, missing: _missing, draftRef: _draftRef, ...priced } = runDone;
  return { ...priced, result: { outputs: [], model, ...(notice !== undefined && { notice }) } };
}


/** Job data shape from BullMQ. */
export interface TaskJobData {
  taskId: string;
  taskType: string;
  userId: string;
  /**
   * The requesting browser's analytics consent when the task was queued
   * (inner#1442). Absent on jobs queued before it existed; read as no consent.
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
  /** The stored objects a join reads after its source, in order (inner#1825). */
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
   * Execution mode. Required — producer (server
   * routes) must always declare intent.
   *
   * When `'overwrite'`, the server already SETNX-locked the (single)
   * target node before enqueuing this job. The worker:
   *   1. Verifies the lock value still matches `taskId` before publishing
   *      results (TTL-expiry / reclaim defense).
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
}

/** Task-identified computation producers retain their original execution payloads. */
export type TasksJobData = TaskJobData | MiniToolAnalysisJob | MiniToolExecutionJob;
/** The existing tasks queue also transports pure delivery and discovery identities, and run step releases (inner#2193). */
export type TasksQueueJobData = TasksJobData | MiniToolDeliveryWake | MiniToolDeliveryDiscovery | RunStepJob;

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
      const settled = await settleTaskForNode(streamRedis, docName, {
        taskId,
        nodeId,
        outcome,
        errorMessage,
      });
      logLines(settled?.releaseFailures ?? [], { taskId, nodeId });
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
 *   3. Once the provider has returned a result, it is never asked again —
 *      a model run's redelivery after `result.runDone` was written goes on
 *      storing its outputs (inner#2072); any other run's redelivery
 *      after `providerResultUrl` was recorded fails the task at once.
 *   4. Each successful completion charges exactly once: the `tasks.billed_at`
 *      CAS and the task's charge request commit together in
 *      `markCompletedAndBill`, and the request is settled once (inner#1617).
 *
 * Execution stages:
 *   [re-entry guard] → [provider call] → [record runDone / providerResultUrl]
 *   → [persist to storage, a model run's through ft_ / up_ instances] → [complete + request charge] → [settle charge]
 *
 * Errors before the provider result is recorded cause BullMQ to retry
 * the job. A storage failure after it marks the task failed with **no
 * charge**; the user can re-run from scratch if they want the result. A
 * billing or delivery failure goes back to the queue: a model run's
 * redelivery finds `result.runDone` and stores and bills its outputs, any
 * other run's redelivery finds `providerResultUrl` and fails with no charge.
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
 * @param job - BullMQ job carrying its producer's original execution payload
 * @param token - This attempt's lock token (2nd Processor argument);
 *   threaded to the zombie fence before the billing critical section
 * @returns The result dict on success, or a failure status marker (e.g. `{ failed: true, reason }`)
 */
export async function runTask(
  job: Job<TasksQueueJobData>,
  token?: string,
): Promise<Record<string, unknown>> {
  if (job.name === MINI_TOOL_DELIVERY_JOB || job.name === MINI_TOOL_DELIVERY_DISCOVERY_JOB) return runMiniToolDeliveryJob(job);
  if (job.name === RUN_STEP_JOB) return takeRunStepJob((job.data as RunStepJob).taskId);
  const analyticsConsent = "analyticsConsent" in job.data ? job.data.analyticsConsent : undefined;
  return await runWithConsent(analyticsConsent ?? NO_CONSENT, () => {
    if (job.name === MINI_TOOL_ANALYSIS_JOB) {
      return runMiniToolAnalysisTask(job as Job<MiniToolAnalysisJob>, token, runMiniToolContainerAnalysis);
    }
    if ("executionKind" in job.data) {
      if (job.name !== "execute-mini-tool" || job.data.executionKind !== "planned" || job.data.source !== "mini_tool") {
        throw new Error("Planned execution requires its original queue discriminator");
      }
      return runMiniToolExecutionTask(job as Job<MiniToolExecutionJob>, token);
    }
    if ("hostNodeId" in job.data) throw new Error("Analysis execution requires its job discriminator");
    return runTaskBody(job as Job<TaskJobData>, token);
  });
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
  if (existing?.params?.miniToolExecution !== undefined) throw new Error("Planned execution cannot enter the legacy task lane");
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
        nodeResultsFrom(nodeIds, storedOutputs, cellsOf(existing.result), missingOf(existing.result)),
        { rethrowOnRecordFailure: true },
      );
      // A task billed after waiting on its cost wrote its rows with the part
      // known then (inner#1743); they carry the billed amount from here on.
      const waited = costWaitOf(existing.result);
      if (waited !== null) await writeBilledHistoryCredits(taskId, existing.result, waited.pending, existing.billedCredits ?? 0, nodeIds);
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
  // The account key rows the task was submitted on (inner#1953): every pickup reads the keys by these ids.
  const keyId = existing?.keyId ?? null;
  const llmKeyId = existing?.llmKeyId ?? null;
  // Completed and delivered, waiting on its upstream's bill (inner#1743).
  const waiting = existing === null ? null : costWaitOf(existing.result);
  if (existing !== null && waiting !== null) {
    // Anything that woke a delivered result before its next lookup (a long-media or container completion message
    // promoting the job) changes nothing the wait knows.
    const { nextAt } = waiting.wait;
    if (nextAt !== undefined && Date.now() < nextAt) return await comeBackFor(job, token, taskId, nextAt, existing.result ?? {});
    const keys = { media: keyId === null ? undefined : await liveKeys(keyId), llm: llmKeyId === null ? undefined : await liveKeys(llmKeyId) };
    return await settleCostWait({ job, token, runEnd, taskType, result: existing.result ?? {}, durationMs: existing.durationMs ?? undefined, keys, ...waiting });
  }
  // A failure that settled the task: only its closing effects are replayed (inner#2072 re-entry guard). A
  // failure a retry follows records only its attempt's error, and its retry runs.
  if (existing !== null && settledAtOf(existing.result)) {
    return await replaySettledFailure(runEnd, existing);
  }
  // A handover a pickup left (inner#2287): settled into the vendor-returned fact, or dropped so the run is sent again.
  let syncResends = syncResendsOf(existing?.result);
  const pending = existing === null || runDoneOf(existing.result) !== null ? null : pendingRunOf(existing.result);
  if (existing !== null && pending !== null) {
    const startedAt = existing.startedAt ?? (await taskService.markRunning(taskId, job.id ?? "", new Date()));
    const deadlineAt = await taskDeadline(taskId, startedAt);
    const held = (await taskRepo.getProviderTicket(taskId)).ticket;
    const step = held === null ? null : ticketState(held);
    const countSyncResend = token !== undefined && step !== null && step.phase === "send" && step.sync === true;
    const settled = await settlePendingRun({ runEnd, taskType, deadlineAt, waiter: { queue: "tasks", jobId: job.id ?? taskId }, pending, countSyncResend });
    if (settled === "superseded") return await runTask(job, token);
    if (settled === "done") {
      return await storeAndComplete({ job, token, runEnd, taskType, startedAt, deadlineAt, runDone: pending.runDone, grants: pending.outputGrants });
    }
    if (countSyncResend) syncResends += 1;
  }
  // A model run the vendor already answered: its outputs are being stored, and it is never run again (inner#2072).
  const runDone = existing === null ? null : runDoneOf(existing.result);
  if (existing !== null && runDone !== null) {
    const startedAt = existing.startedAt ?? (await taskService.markRunning(taskId, job.id ?? "", new Date()));
    return await storeAndComplete({
      job,
      token,
      runEnd,
      taskType,
      startedAt,
      deadlineAt: await taskDeadline(taskId, startedAt),
      runDone,
      grants: (existing.result as { outputGrants?: OutputGrant[] }).outputGrants,
    });
  }
  if (existing?.providerResultUrl) {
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
  // next read) is still the same run: markRunning keeps its first start. A
  // task nobody has run yet first passes the running-task gate (inner#1968):
  // it starts when its person runs fewer tasks than the limit, or goes back
  // on the queue without spending an attempt. Placed before the retry warning
  // and the deadline, since a waiting task has no start yet.
  let startedAt: Date;
  if (existing === null || existing.status === "running") {
    startedAt = await taskService.markRunning(taskId, job.id ?? "", new Date());
  } else {
    const gate = await passRunningGate(job, token, taskId);
    if (gate.outcome === "ended") {
      // A task the old code failed while a retry was due: its open upstream steps end with it.
      if (gate.failed === true) await upstreamStepRepo.failOpenSteps(taskId, existing?.errorMessage ?? "internal");
      return { ended: true };
    }
    startedAt = gate.started;
  }

  // A canvas picture, video, music or sound-effect generation asking for several results runs them as cells of this
  // one task (inner#2037); any other run makes one result, whatever its params say. A model whose one request makes
  // several results (inner#2370) runs as cells from one request's worth.
  const perRun = model === undefined ? undefined : catalogEntryOf(modelCatalog.getModelCatalog(), model)?.outputs_per_run;
  const cellCount = outputCountFor(params.output_count, perRun);
  if (source !== "mini_tool" && OUTPUT_COUNT_TASK_TYPES.includes(taskType)) {
    // A run whose model calls another on its own picture (inner#1696) goes by cells whatever it asks for: its two calls
    // are two steps of a cell.
    const followed = model === undefined ? undefined : followedRunOf(taskType as CatalogModality, model, params);
    if (cellCount > 1 || followed !== undefined) {
      if (!model) throw new Error(`a ${taskType} task names no model`);
      return await runCells({ job, token, runEnd, taskType, model, startedAt, cellCount, perRun: perRun ?? 1, keyId, llmKeyId, ...(followed !== undefined && { followed }) });
    }
  }

  // ─── Stage 1: Run the work ────────────────────────────────────────
  // Errors here rethrow → BullMQ retries. A model run goes ticket by ticket
  // (inner#1743): every paid send is preceded by a stored ticket and a mark,
  // so a retry asks about what an upstream already took instead of sending it
  // again. A run still going is not an error here: it goes back to the queue.
  let run: RunProduce;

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
      ...(llmKeyId !== null && { keyId: llmKeyId }),
    });

  // The work this job waits on names it, so its completion message wakes it.
  const waiter: CompletionWaiter = { queue: "tasks", jobId: job.id ?? taskId };
  // Set before any work runs, so every still-going answer below has it.
  let deadlineAt = Number.POSITIVE_INFINITY;
  // How long a still-going run goes back on the queue. A container job judges
  // its own deadline, with a grace for its last report.
  let delayUntil = Number.POSITIVE_INFINITY;
  try {
    deadlineAt = await taskDeadline(taskId, startedAt);
    if (!containerRun) delayUntil = deadlineAt;
    if (source === "mini_tool" && toolId) {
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
        ...(keyId !== null && { keyId }),
        ...(llmKeyId !== null && { llmKeyId }),
        ...(token !== undefined && { sync: { job, token, resends: syncResends } }),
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
      // Read before anything is sent: a row replaced or deleted since submit ends the reading here.
      const llm = llmKeyId === null ? null : await keysById(llmKeyId);
      const [result, credits, servedBy] = await runUnderstand(params, recorder, deadlineAt, {
        taskId,
        projectId: projectId ?? undefined,
        actorUserId: userId,
        waiter,
        ...(llm !== null && llmKeyId !== null && { keys: llm.keys, keyId: llmKeyId }),
      });
      // A call whose cost is pending wrote no usage row; the task waits on it and records it once looked up.
      const pending = recorder.awaitingLookup().map(({ lookup }) => ({ state: "pending" as const, lookup }));
      const recordAs: RecordAs = { feature, model: UNDERSTAND_PINS.model, ...(llmKeyId !== null && { llmKeyId }) };
      run = { result, credits, pending, recordAs, ...(servedBy !== undefined && { servedBy }) };
    } else if (MODEL_TASK_TYPES.has(taskType)) {
      if (!model) throw new Error(`a ${taskType} task names no model`);
      run = produced(taskId, model, await runModelTask({
        taskId,
        modality: taskType as CatalogModality,
        model,
        params,
        projectId,
        outputCount: 1,
        deadlineAt,
        lastAttempt: isTerminalAttempt(job),
        actorUserId: userId,
        feature: "canvas_generation",
        ...(keyId !== null && { keyId }),
        ...(llmKeyId !== null && { llmKeyId }),
        ...(token !== undefined && { sync: { job, token, resends: syncResends } }),
      }), { keyId, llmKeyId }, "canvas_generation", 1);
    } else {
      throw new Error(`Task type '${taskType}' has no runner`);
    }
  } catch (thrown) {
    // Waiting on its synchronous send's provider-sync job is not a failure:
    // BullMQ moved the job to wait for its child, which wakes it (inner#2160).
    if (thrown instanceof WaitingChildrenError) throw thrown;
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
    // A failure of the payer's own key names whose key it was; both of a task's rows belong to the one payer.
    const keyOwner = accountKeyFailureIn(err instanceof MediaRunFailed ? err.reason : err) === undefined ? undefined : await keyOwnerOf(keyId ?? llmKeyId);
    const ran = modelRunIn({ taskType, params, ...(model !== undefined && { model }), ...(source !== undefined && { source }), ...(toolId !== undefined && { toolId }) });
    const errorMsg = storedFailure(taskType, err, {
      ...(typeof params.source_url === "string" && { sourceUrl: params.source_url }),
      ...(isTranscription(params) && { reading: "transcribe" }),
      keyOwner,
      ...(ran !== undefined && { model: displayNameOf(ran.modality, ran.model) }),
    });
    // The error itself, beside what the row will hold. A reading stores a
    // code of ours, and `internal` says only that a part of this broke —
    // which part is what `err` carries, and the log is where it lands. How the
    // run ends says whose fault it is: a wait cut at the deadline is the deadline's.
    const { level, ...why } = gradeFailure(err);
    logger[level]({ err: thrown, ...why, ...(ran !== undefined && { model: ran.model }), taskId, error: errorMsg }, "provider_call_failed");
    // Two ways this is the last word on the run: the queue has no attempts
    // left, or the failure itself settles now — a further attempt reaches the
    // same answer, or the failed call relies only on the transport's own
    // sends and the user starts it again. The second matters where an attempt
    // is not free — a reading re-fetches the media up to its ceiling, and a
    // refusal from the service means that call was paid for.
    const settles = isTerminalAttempt(job) || settlesNow(err, taskType === "understand");
    // A failed run is not charged; what it cost upstream is logged.
    await logFailedRunCosts(taskId, thrown, settles);
    await finishFailedRun({
      ...runEnd,
      errorMessage: errorMsg,
      settles,
      outcome: err instanceof DeadlinePassed ? "expired" : "failed",
    });
    // Rethrow to let BullMQ schedule a retry, unless the failure settled the
    // row: the user has been told, and starts the run again if they want it.
    if (!settles) throw err;
    return { failed: true, reason: errorMsg };
  }

  // ─── Normalize to unified outputs shape ──────────────────────────
  // Provider and container paths collapse here so the rest of runTask works
  // with a single `{outputs:[{url,cover_url?,extra?}], extras}` view.
  const unified = toUnifiedOutputs(run.result);
  const mismatch = await endOnOutputMismatch(runEnd, run);
  if (mismatch !== null) return mismatch;

  // ─── Point of no return: record that the provider has returned ───
  // From here on, any failure must NOT re-run the provider. A model run writes
  // the vendor-returned fact first (inner#2072): a pickup that finds it goes on
  // storing the outputs, and the run is billed from it. Any other run writes
  // provider_result_url (or a sentinel if it returned raw bytes with no
  // upstream URL) so the re-entry guard at the top of runTask can detect a
  // duplicate delivery and fail-fast.
  const providerUrlSentinel = providerUrlOf(taskId, unified.outputs[0]?.url);
  if (run.fact !== undefined) {
    const handed = await handOverReturned({ runEnd, taskType, deadlineAt, fact: run.fact, waiter });
    if ("ended" in handed) return handed.ended;
    return await finishStanding({ job, token, runEnd, taskType, startedAt, deadlineAt, runDone: run.fact.runDone }, handed.standing);
  }
  await taskService.recordProviderResult(taskId, providerUrlSentinel);
  // The send that finished a model run kept its mark until the result was
  // recorded (inner#1743): a crash before this line resumes the send.
  await taskRepo.clearSending(taskId);

  // ─── Stage 2: Persist to permanent storage ────────────────────────
  // Any error here marks the task failed with NO CHARGE and NO RETRY.
  let persistedOutputs: PersistedOutput[];
  try {
    persistedOutputs = await persistOutputs(unified.outputs, { projectId });
  } catch (err) {
    return await failStorage(runEnd, deadlineAt, err, unchargedRun(runEnd, run));
  }
  return await completeRun({ job, token, runEnd, taskType, startedAt, run, extras: unified.extras, outputs: persistedOutputs });
}

/** One model call of a cell. */
interface CellCall {
  model: string;
  params: Record<string, unknown>;
}

/** A canvas generation asking for several results, or whose one result takes two calls, on one pickup. */
interface CellsRun {
  job: Job<TaskJobData>;
  token: string | undefined;
  runEnd: RunContext;
  taskType: string;
  model: string;
  startedAt: Date;
  cellCount: number;
  /** How many results, and so cells, one request makes (inner#2370). */
  perRun: number;
  keyId: string | null;
  llmKeyId: string | null;
  /** The call each cell makes on its first call's picture (inner#1696), its `images` still to be given it. */
  followed?: CellCall;
}

/**
 * The call that follows a run's own on another model of ours (inner#1696).
 * @param modality - The run's modality.
 * @param model - The run's model.
 * @param params - The run's params as submitted.
 * @returns The call, or undefined when none follows.
 * @throws {Error} When the catalog has no such model.
 */
function followedRunOf(modality: CatalogModality, model: string, params: Readonly<Record<string, unknown>>): CellCall | undefined {
  if (provider().followedRun(model, params) === undefined) return undefined;
  // Read off the resolved params: a setting left at its default decides the second call's as one picked does.
  const followed = provider().followedRun(model, resolveParams(entryOf(modality, model), params));
  return followed === undefined ? undefined : { model: followed.model, params: { ...followed.params, ...(params.route !== undefined && { route: params.route }) } };
}

/** Where one request's step stands after this pickup advanced it: its results fill its cells in order. */
type CellStanding =
  | { state: "done"; index: number; outputs: PersistedOutput[]; runDone: RunDone }
  | { state: "failed"; index: number; reason: string }
  | { state: "waiting"; resumeAt: number }
  /** Its synchronous send went to a provider-sync child this pickup added. */
  | { state: "children" };

/** What a result step of a several-result generation holds (inner#2037). */
interface CellOutput {
  /** Its picture is stored turned half way round (inner#1696), a second call's laid into the first's. */
  rollHalfWidth?: HalfWidthRoll;
  /** It is a cell's first call, whose picture only feeds the second and files no asset. */
  intermediate?: true;
  runDone?: RunDone;
  /** A handover in progress (inner#2287), as `result.pendingRun` is for a run of one. */
  pendingRun?: PendingRun;
  outputGrants?: OutputGrant[];
  /** How many times this cell's send was handed to a new provider-sync child after its handover lost its bytes. */
  syncResends?: number;
  stored?: PersistedOutput;
  /** The results after the first of a request that makes several (inner#2370). */
  storedMore?: PersistedOutput[];
  attempts?: number;
  error?: string;
}

/**
 * Run a canvas generation that asked for several results (inner#2037 design 2.1): one model request per cell, each on
 * its own result step with its own ticket, vendor-returned fact and output grants. Every pickup moves every cell on;
 * whatever a cell throws stays with that cell. Once every cell has an outcome the task is billed once with what the
 * successful cells cost and delivers all of them, or, with none successful, fails as a run of one does.
 * @param cells - The run.
 * @returns The result, or a failure marker.
 * @throws {DelayedError} When a cell still waits on its upstream or its storage: the job sleeps, spending no attempt.
 * @throws {WaitingChildrenError} When a cell's synchronous send went to a provider-sync child: the job waits on every
 *   cell's child at once, holding no place.
 * @throws {Error} When billing or delivery fails after every cell ended; the queue delivers the job again.
 */
async function runCells(cells: CellsRun): Promise<Record<string, unknown>> {
  const { job, token, runEnd, taskType, model } = cells;
  const { taskId } = runEnd;
  const deadlineAt = await taskDeadline(taskId, cells.startedAt);
  // One result step per request, a request making `perRun` results (inner#2370).
  const requests = requestsFor(cells.cellCount, cells.perRun);
  /**
   * One result step per request.
   * @param output - What each says besides being one.
   * @returns The steps to plan.
   */
  const plan = (output: CellOutput): Parameters<typeof upstreamStepRepo.ensureSteps>[1] =>
    Array.from({ length: requests }, () => ({ kind: "generate" as const, endpoint: "", itemIndex: null, output: { type: RESULT_STEP, ...output } }));
  // A run of two calls adds one step per request for the first, after the result steps, so a result step's position
  // stays its request's place.
  const planned = cells.followed === undefined ? plan({}) : [...plan({}), ...plan({ rollHalfWidth: true, intermediate: true })];
  const steps = (await upstreamStepRepo.ensureSteps(taskId, planned)).filter((step) => step.output.type === RESULT_STEP);
  const firsts = steps.filter((step) => (step.output as CellOutput).intermediate === true);
  const results = steps.filter((step) => (step.output as CellOutput).intermediate !== true);
  // Every cell's request settles before a failed one is answered, so no cell is left mid-send when the pickup ends.
  const settled = await Promise.allSettled(results.map((step, i) => advanceCell(cells, deadlineAt, step, firsts[i])));
  const rejected = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
  if (rejected !== undefined) throw rejected.reason;
  const standings = (settled as PromiseFulfilledResult<CellStanding>[]).map((outcome) => outcome.value);

  // Every cell's child is added before the job waits, so their ends wake it once and every cell comes round again.
  if (token !== undefined && standings.some((standing) => standing.state === "children")) {
    if (await job.moveToWaitingChildren(token)) throw new WaitingChildrenError();
    return await comeBackFor(job, token, taskId, Date.now(), {});
  }
  const waiting = standings.filter((standing): standing is Extract<CellStanding, { state: "waiting" }> => standing.state === "waiting");
  if (waiting.length > 0) return await comeBackFor(job, token, taskId, Math.min(...waiting.map((w) => w.resumeAt)), {});

  const ended = standings as Exclude<CellStanding, { state: "waiting" | "children" }>[];
  const uncharged = await failedCellCalls(taskId, ended, requests);
  // Request p's results fill cells p * perRun onwards, in order; the cells it returned no result for fail, and its
  // cost is shared by the cells that got one (inner#2370).
  const { perRun } = cells;
  // A run of one result is delivered and billed as one, whichever steps it took.
  const several = cells.cellCount > 1;
  const stored: StoredCell[] = ended.flatMap((step) => Array.from({ length: perRun }, (_, k): StoredCell => {
    const index = step.index * perRun + k;
    if (step.state === "failed") return { index, status: "failed", reason: step.reason };
    const output = step.outputs[k];
    return output === undefined
      ? { index, status: "failed", reason: "no_result" satisfies TaskFailureReason }
      : { index, status: "done", output, credits: step.runDone.credits / step.outputs.length };
  }));
  const done = ended.filter((cell): cell is Extract<CellStanding, { state: "done" }> => cell.state === "done");
  const first = done[0];
  if (first === undefined) {
    const failed = ended as Extract<CellStanding, { state: "failed" }>[];
    const reason = failed[0]?.reason ?? ("internal" satisfies TaskFailureReason);
    const expired = failed.every((cell) => cell.reason === new DeadlinePassed().message);
    await finishFailedRun({ ...runEnd, errorMessage: reason, settles: true, outcome: expired ? "expired" : "failed", uncharged });
    return { failed: true, reason };
  }
  // The run is billed as one: the successful cells' costs together, rounded once, and only theirs.
  const run: RunProduce = {
    // The stored outputs go to completeRun on their own, as produceOf leaves them out of a run of one.
    result: { outputs: [], model: first.runDone.model },
    credits: done.reduce((total, cell) => total + cell.runDone.credits, 0),
    // A request's cost billed late is shared by the cells it landed, as its known cost is.
    pending: done.flatMap((step) => {
      const landed = stored.filter((cell) => cell.status === "done" && Math.floor(cell.index / perRun) === step.index).map((cell) => cell.index);
      return step.runDone.pending.map((cost) => ({ ...cost, ...(several && { cells: landed }) }));
    }),
    servedBy: first.runDone.servedBy,
    // Each cell's costs name the upstream that served that cell, so a usage row never falls back to the first cell's.
    ...(done.some((cell) => cell.runDone.costs !== undefined) && {
      costs: done.flatMap((cell) => costsServed(cell.runDone)),
    }),
    ...(first.runDone.recordAs !== undefined && { recordAs: first.runDone.recordAs }),
  };
  return await completeRun({
    job,
    token,
    runEnd,
    taskType,
    startedAt: cells.startedAt,
    run,
    extras: { model: first.runDone.model ?? model, ...(several && { cells: stored }) },
    outputs: stored.flatMap((cell) => (cell.status === "done" ? [cell.output] : [])),
    uncharged,
  });
}

/** A call the vendor answered and no charge covers: the run it belongs to, or its cell, ended without a result. */
interface UnchargedCall {
  /** Its step's position, on a run of several steps, as the log of a call that failed names it. */
  cell?: number;
  model: string | undefined;
  credits: number;
  pending: RunProduce["pending"];
}

/**
 * Log what answered calls no charge covers cost, once nothing can end them another way.
 * @param taskId - The task.
 * @param calls - The calls; one that cost nothing is left out.
 */
function logUncharged(taskId: string, calls: readonly UnchargedCall[]): void {
  for (const { cell, model, credits, pending } of calls) {
    if (credits > 0 || pending.length > 0) logger.warn({ taskId, ...(cell !== undefined && { cell }), model, credits, pending }, "failed_run_costs");
  }
}

/**
 * The calls of a run's failed cells that the vendor answered: a call that failed logged its own cost (`cellFailure`),
 * while one that was answered holds it on its step, whichever process then failed the cell.
 * @param taskId - The task.
 * @param ended - Every cell's outcome.
 * @param requests - How many result steps the run has; a cell's first call sits that many places after its own.
 * @returns The calls, in the order of their steps.
 * @throws {Error} When the steps cannot be read.
 */
async function failedCellCalls(taskId: string, ended: readonly CellStanding[], requests: number): Promise<UnchargedCall[]> {
  const failed = new Set(ended.flatMap((cell) => (cell.state === "failed" ? [cell.index] : [])));
  if (failed.size === 0) return [];
  return (await upstreamStepRepo.listSteps(taskId)).flatMap(({ position, output }) => {
    const { runDone } = output as CellOutput;
    if (output.type !== RESULT_STEP || !failed.has(position % requests) || runDone === undefined) return [];
    return [{ cell: position, model: runDone.model, credits: runDone.credits, pending: runDone.pending }];
  });
}

/**
 * A run's costs, each known one naming the upstream that served it.
 * @param run - The run's vendor-returned fact.
 * @returns The costs.
 */
function costsServed(run: RunDone): (Cost & OnModel)[] {
  return (run.costs ?? []).map((cost) => (cost.state === "pending" || cost.upstream !== undefined ? cost : { ...cost, upstream: run.servedBy }));
}

/**
 * The two calls of a cell as the one run the user started (inner#1696): the model picked, what both cost, and each
 * cost's own model.
 * @param first - The first call's fact.
 * @param second - The second call's.
 * @returns The run's fact.
 */
function joinedRun(first: RunDone, second: RunDone): RunDone {
  const both = [first, second];
  return {
    ...first,
    outputs: second.outputs,
    credits: first.credits + second.credits,
    pending: both.flatMap((run) => run.pending.map((cost) => ({ ...cost, model: run.model }))),
    ...(both.some((run) => run.costs !== undefined) && { costs: both.flatMap((run) => costsServed(run).map((cost) => ({ ...cost, model: run.model }))) }),
  };
}

/**
 * Move one cell on as far as this pickup can. A cell of two calls (inner#1696) finishes the first, whose picture is
 * stored turned half way round, before the second is sent it; the second's is laid into it and turned back. Either
 * failing ends the cell.
 * @param cells - The run.
 * @param deadlineAt - The task's deadline.
 * @param step - The cell's result step.
 * @param first - The step of the cell's first call, when it makes two.
 * @returns Where the cell stands.
 * @throws {Error} When a step write fails or the first picture is not in our storage; nothing of the cell is lost, and the queue delivers the job again.
 */
async function advanceCell(cells: CellsRun, deadlineAt: number, step: upstreamStepRepo.UpstreamStep, first: upstreamStepRepo.UpstreamStep | undefined): Promise<CellStanding> {
  const { model, followed } = cells;
  const { taskId, params } = cells.runEnd;
  if (first === undefined || followed === undefined) return await advanceStep(cells, deadlineAt, step, { model, params });
  const drawn = await advanceStep(cells, deadlineAt, first, { model, params });
  if (drawn.state === "failed") return { ...drawn, index: step.position };
  if (drawn.state !== "done") return drawn;
  const url = drawn.outputs[0]?.url;
  const repairOf = url === undefined ? null : (await getStorageAdapter()).keyFromUrl(url);
  if (repairOf === null) throw new Error(`a first call's picture is not in our storage: ${url}`);
  const laid = { rollHalfWidth: { repairOf } } satisfies CellOutput;
  // Written before the send: a provider-sync child reads it off the step when it stores the answer.
  if ((step.output as CellOutput).rollHalfWidth === undefined) await upstreamStepRepo.mergeStepOutput(taskId, step.id, laid);
  const second = { ...step, output: { ...step.output, ...laid } };
  const finished = await advanceStep(cells, deadlineAt, second, { model: followed.model, params: { ...followed.params, images: [url] } });
  return finished.state === "done" ? { ...finished, runDone: joinedRun(drawn.runDone, finished.runDone) } : finished;
}

/**
 * Move one step of a cell on as far as this pickup can: send its request until the vendor returns, then store its
 * output.
 * @param cells - The run.
 * @param deadlineAt - The task's deadline.
 * @param step - The step.
 * @param call - The model and params its request goes out with.
 * @returns Where the step stands.
 * @throws {Error} When a step write fails; nothing of the cell is lost, and the queue delivers the job again.
 */
async function advanceStep(cells: CellsRun, deadlineAt: number, step: upstreamStepRepo.UpstreamStep, call: CellCall): Promise<CellStanding> {
  const { runEnd, taskType, job, token } = cells;
  const { model } = call;
  const { taskId } = runEnd;
  const index = step.position;
  const output = step.output as CellOutput;
  if (step.status === "failed") return { state: "failed", index, reason: output.error ?? ("internal" satisfies TaskFailureReason) };
  let runDone = output.runDone;
  if (step.status === "done" && output.stored !== undefined && runDone !== undefined) return { state: "done", index, outputs: [output.stored, ...(output.storedMore ?? [])], runDone };
  const waiter: CompletionWaiter = { queue: "tasks", jobId: job.id ?? taskId };
  let grants = output.outputGrants;
  let syncResends = output.syncResends ?? 0;
  // A handover a pickup left (inner#2287): settled into the cell's vendor-returned fact, or dropped so the cell is
  // sent again.
  if (runDone === undefined && output.pendingRun !== undefined) {
    const pending = output.pendingRun;
    const held = (await stepTickets(taskId, step.id).getProviderTicket(taskId)).ticket;
    const ticketStep = held === null ? null : ticketState(held);
    const countSyncResend = token !== undefined && ticketStep !== null && ticketStep.phase === "send" && ticketStep.sync === true;
    const settled = await settleCellPending({ runEnd, taskType, deadlineAt, waiter, step, pending, countSyncResend });
    if (settled === "superseded") return { state: "waiting", resumeAt: Date.now() };
    if (settled === "done") {
      runDone = pending.runDone;
      grants = pending.outputGrants;
    } else if (countSyncResend) syncResends += 1;
  }

  if (runDone === undefined) {
    let fact: NonNullable<RunProduce["fact"]>;
    try {
      const answer = await runModelTask({
        taskId,
        modality: taskType as CatalogModality,
        model,
        ...(model !== cells.model && { displayModel: cells.model }),
        params: call.params,
        projectId: runEnd.projectId,
        outputCount: cells.perRun,
        deadlineAt,
        // Counted on the cell's step as `cellFailure` counts them, against the queue's allowance as `isTerminalAttempt` does.
        lastAttempt: (output.attempts ?? 0) + 1 >= (job.opts?.attempts ?? 1),
        actorUserId: runEnd.userId,
        feature: "canvas_generation",
        cell: index,
        cellAttempts: output.attempts ?? 0,
        ...(cells.keyId !== null && { keyId: cells.keyId }),
        ...(cells.llmKeyId !== null && { llmKeyId: cells.llmKeyId }),
        ...(token !== undefined && { sync: { job, token, resends: syncResends } }),
      });
      fact = produced(taskId, model, answer, { keyId: cells.keyId, llmKeyId: cells.llmKeyId }, "canvas_generation", cells.perRun).fact!;
    } catch (thrown) {
      return await cellFailure(cells, deadlineAt, step, model, thrown);
    }
    return await handOverCell({ runEnd, taskType, deadlineAt, step, fact, waiter });
  }

  return await storeCellOutputs({ runEnd, taskType, deadlineAt, step, runDone, grants, waiter });
}

/** One cell whose vendor-returned fact is written, its outputs on their way to storage. */
interface CellHandover {
  runEnd: RunContext;
  taskType: string;
  deadlineAt: number;
  step: Pick<upstreamStepRepo.UpstreamStep, "id" | "position" | "output">;
  runDone: RunDone;
  /** The output grants the fact goes with. */
  grants: OutputGrant[] | undefined;
  /** The job each output's completion message wakes: the generation job. */
  waiter: CompletionWaiter;
}

/**
 * End one cell as failed, with no charge.
 * @param step - The cell's result step.
 * @param deadlineAt - The task's deadline.
 * @param runDone - The cell's vendor-returned fact, kept on the step for what it cost.
 * @returns The cell's standing.
 * @throws {Error} When the step write fails.
 */
async function storageFailedCell(step: Pick<upstreamStepRepo.UpstreamStep, "id" | "position">, deadlineAt: number, runDone: RunDone): Promise<CellStanding> {
  const reason = failureOutcome(deadlineAt) === "expired" ? new DeadlinePassed().message : ("internal" satisfies TaskFailureReason);
  await upstreamStepRepo.markFailed(step.id, reason, { runDone });
  return { state: "failed", index: step.position, reason };
}

/**
 * Where one cell stands once its outputs' storage reports where it stands.
 * @param taskId - The task.
 * @param step - The cell's result step.
 * @param deadlineAt - The task's deadline.
 * @param runDone - The cell's vendor-returned fact.
 * @param standing - Where storing its outputs stands.
 * @returns Where the cell stands.
 * @throws {Error} When a step write fails.
 */
async function cellStandingOf(taskId: string, step: Pick<upstreamStepRepo.UpstreamStep, "id" | "position">, deadlineAt: number, runDone: RunDone, standing: OutputsStanding): Promise<CellStanding> {
  if (standing.state === "waiting") return { state: "waiting", resumeAt: standing.resumeAt };
  // Every result the request returned, one or, on a model that makes several a request, more (inner#2370).
  const [storedOutput, ...storedMore] = standing.state === "stored" ? standing.outputs : [];
  if (storedOutput === undefined) {
    logger.error({ taskId, cell: step.position }, "persist_failed_no_charge");
    return await storageFailedCell(step, deadlineAt, runDone);
  }
  // A draft's reference stays on its own result's step, where a final of that result reads it (inner#2410).
  await upstreamStepRepo.markDone(step.id, {
    stored: storedOutput,
    ...(storedMore.length > 0 && { storedMore }),
    ...(runDone.draftRef !== undefined && { draftRef: runDone.draftRef }),
  });
  return { state: "done", index: step.position, outputs: [storedOutput, ...storedMore], runDone };
}

/**
 * See where one cell's outputs stand in storage once its vendor-returned fact is written: a failure here ends the cell
 * with no charge and never sends it again.
 * @param handover - The cell.
 * @returns Where the cell stands.
 * @throws {Error} When a step write fails.
 */
async function storeCellOutputs(handover: CellHandover): Promise<CellStanding> {
  const { runEnd, taskType, deadlineAt, step, runDone } = handover;
  let standing: OutputsStanding;
  try {
    standing = await storeOutputsAtIngest({
      ...outputsToStore(runEnd, taskType, deadlineAt, handover.waiter, runDone, step),
      grants: handover.grants,
      recordGrants: (outputGrants) => upstreamStepRepo.mergeStepOutput(runEnd.taskId, step.id, { outputGrants }),
    });
  } catch (err) {
    logger.error({ err, taskId: runEnd.taskId, cell: step.position }, "persist_failed_no_charge");
    return await storageFailedCell(step, deadlineAt, runDone);
  }
  return await cellStandingOf(runEnd.taskId, step, deadlineAt, runDone, standing);
}

/**
 * The vendor-returned step of one cell (inner#2037), in the job its vendor answered in, as `handOverReturned` is for a
 * run of one (inner#2287): the grants are opened and held with the answer as the step's `pendingRun`, every output's
 * ft_ or up_ instance is created (inline bytes leave this process here), then `pendingRun` turns into the cell's
 * vendor-returned fact. A pickup that lost the handover to another one meanwhile writes nothing more.
 * @param returned - The cell, its fact and its waiter.
 * @param returned.runEnd - The run.
 * @param returned.taskType - Its task type.
 * @param returned.deadlineAt - Its deadline.
 * @param returned.step - The cell's result step.
 * @param returned.fact - The cell's vendor-returned fact and inline bytes.
 * @param returned.waiter - The generation job.
 * @returns Where the cell stands; waiting at once when another pickup took the handover over.
 * @throws {Error} When a step write fails before `pendingRun` is written.
 */
export async function handOverCell(returned: {
  runEnd: RunContext;
  taskType: string;
  deadlineAt: number;
  step: Pick<upstreamStepRepo.UpstreamStep, "id" | "position" | "output">;
  fact: NonNullable<RunProduce["fact"]>;
  waiter: CompletionWaiter;
}): Promise<CellStanding> {
  const { runEnd, taskType, deadlineAt, step, fact, waiter } = returned;
  const { taskId } = runEnd;
  // Written by the grants' recorder below, read after the store returns.
  const handover: { held: PendingRun | null } = { held: null };
  const superseded: CellStanding = { state: "waiting", resumeAt: Date.now() };
  /**
   * End the handover when storing failed: the cell fails with no charge, unless another pickup took it over.
   * @param err - What broke, when something threw.
   * @returns Where the cell stands.
   */
  const failed = async (err: unknown): Promise<CellStanding> => {
    const { held } = handover;
    if (held !== null && !(await upstreamStepRepo.holdsStepPendingRun(taskId, step.id, held))) return superseded;
    logger.error({ err, taskId, cell: step.position }, "persist_failed_no_charge");
    return await storageFailedCell(step, deadlineAt, fact.runDone);
  };
  let standing: OutputsStanding;
  try {
    standing = await storeOutputsAtIngest({
      ...outputsToStore(runEnd, taskType, deadlineAt, waiter, fact.runDone, step),
      grants: undefined,
      recordGrants: async (outputGrants) => {
        const pendingRun: PendingRun = { runDone: fact.runDone, outputGrants };
        await upstreamStepRepo.mergeStepOutput(taskId, step.id, { pendingRun });
        // Held only once written: a write that failed leaves nothing another pickup could have taken over.
        handover.held = pendingRun;
      },
      inline: fact.inline,
    });
  } catch (err) {
    return await failed(err);
  }
  if (standing.state === "failed") return await failed(undefined);
  const { held } = handover;
  if (held === null || !(await upstreamStepRepo.promoteStepPendingRun(taskId, step.id, held))) return superseded;
  return await cellStandingOf(taskId, step, deadlineAt, fact.runDone, standing);
}

/**
 * Settle a cell's handover a pickup left behind (the step's `pendingRun`, inner#2287), as `settlePendingRun` does for
 * a run of one; both re-entry guards (the tasks job, the cell's provider-sync child) call it. Every output that can
 * still reach storage keeps the vendor's answer, so it turns into the cell's vendor-returned fact. An inline output
 * whose bytes left with the process that held them voids every grant and drops the handover so the cell is sent again
 * once; a resend a new provider-sync child must carry is counted in the step's `syncResends`.
 * @param settling - The cell and its handover.
 * @param settling.runEnd - The run.
 * @param settling.taskType - Its task type.
 * @param settling.deadlineAt - Its deadline.
 * @param settling.waiter - The job each completion message wakes.
 * @param settling.step - The cell's result step.
 * @param settling.pending - The handover.
 * @param settling.countSyncResend - Whether a resend goes through a new provider-sync child.
 * @returns `done` once it is the vendor-returned fact, `resend` once dropped, `superseded` when another pickup took it.
 */
export async function settleCellPending(settling: {
  runEnd: RunContext;
  taskType: string;
  deadlineAt: number;
  waiter: CompletionWaiter;
  step: Pick<upstreamStepRepo.UpstreamStep, "id" | "position" | "output">;
  pending: PendingRun;
  countSyncResend: boolean;
}): Promise<"done" | "resend" | "superseded"> {
  const { runEnd, taskType, deadlineAt, waiter, step, pending, countSyncResend } = settling;
  const { taskId } = runEnd;
  const reach = await settleHandoverOutputs({
    ...outputsToStore(runEnd, taskType, deadlineAt, waiter, pending.runDone, step),
    grants: pending.outputGrants,
    recordGrants: async () => undefined,
  });
  if (reach === "bytesLost") {
    logger.warn({ taskId, cell: step.position }, "aigc_handover_bytes_lost_resending");
    await voidOutputGrants(pending.outputGrants);
    if (!(await upstreamStepRepo.dropStepPendingRun(taskId, step.id, pending, countSyncResend))) return "superseded";
    logUncharged(taskId, [{ ...pending.runDone, cell: step.position }]);
    return "resend";
  }
  return (await upstreamStepRepo.promoteStepPendingRun(taskId, step.id, pending)) ? "done" : "superseded";
}

/**
 * What a cell's failed send comes to (inner#2037 design 2.1): it stays with that cell. Upstream work still going waits
 * until the deadline; a failure that settles now ends the cell; any other takes another attempt of the cell's own, up
 * to the queue's allowance, counted on its step.
 * @param cells - The run.
 * @param deadlineAt - The task's deadline.
 * @param step - The cell's step.
 * @param model - The model its request went out on.
 * @param thrown - What its send threw.
 * @returns Where the cell stands.
 * @throws {Error} When a step write fails.
 */
async function cellFailure(cells: CellsRun, deadlineAt: number, step: upstreamStepRepo.UpstreamStep, model: string, thrown: unknown): Promise<CellStanding> {
  const { taskId } = cells.runEnd;
  const index = step.position;
  // Its send went to a provider-sync child; the cells run waits on every child at once.
  if (thrown instanceof SyncChildAdded) return { state: "children" };
  const now = Date.now();
  let err = thrown;
  if (err instanceof StillRunning) {
    if (now < deadlineAt) return { state: "waiting", resumeAt: err.resumeAt };
    err = new DeadlinePassed();
  }
  if (!(err instanceof DeadlinePassed) && failureOutcome(deadlineAt) === "expired") err = new DeadlinePassed();
  const keyOwner = accountKeyFailureIn(err instanceof MediaRunFailed ? err.reason : err) === undefined ? undefined : await keyOwnerOf(cells.keyId ?? cells.llmKeyId);
  const reason = storedFailure(cells.taskType, err, { keyOwner, model: displayNameOf(cells.taskType as CatalogModality, cells.model) });
  const { level, ...why } = gradeFailure(err);
  logger[level]({ err: thrown, ...why, model, taskId, cell: index, error: reason }, "provider_call_failed");
  const attempts = ((step.output as CellOutput).attempts ?? 0) + 1;
  if (!settlesNow(err, false) && attempts < (cells.job.opts?.attempts ?? 1)) {
    await upstreamStepRepo.mergeStepOutput(taskId, step.id, { attempts });
    return { state: "waiting", resumeAt: now + getWorkerConfig().poll_interval };
  }
  // A failed cell is not charged; what it cost upstream is logged. A failed answer carries every cost of the cell; any
  // other ending leaves its own ticket's to ask for, as a run of one does (`logFailedRunCosts`).
  const costs = thrown instanceof MediaRunFailed ? thrown.costs : [...costsOf(thrown), ...(await abandonedCosts(taskId, index))];
  if (costs.length > 0) logger.warn({ taskId, cell: index, costs }, "failed_run_costs");
  await upstreamStepRepo.markFailed(step.id, reason);
  return { state: "failed", index, reason };
}

/** A model run whose vendor has returned, on the pickup that stores its outputs. */
interface StoringRun {
  job: Job<TaskJobData>;
  token: string | undefined;
  runEnd: RunContext;
  taskType: string;
  startedAt: Date;
  deadlineAt: number;
  runDone: RunDone;
  /** The output grants already opened (`result.outputGrants`), or undefined when none were. */
  grants: OutputGrant[] | undefined;
}

/** A model run's outputs on their way to storage, as the job holding them hands them over. */
interface OutputsHandover {
  runEnd: RunContext;
  taskType: string;
  deadlineAt: number;
  runDone: RunDone;
  /** The output grants already opened (`result.outputGrants`), or undefined when none were. */
  grants: OutputGrant[] | undefined;
  /** The job each output's completion message wakes: the generation job. */
  waiter: CompletionWaiter;
}

/** Where a handover left a run: settled as a Stage 2 failure, or its outputs standing in storage. */
type Handover = { ended: Record<string, unknown> } | { standing: Exclude<OutputsStanding, { state: "failed" }> };

/**
 * What a run of one that ends without its result cost.
 * @param runEnd - The run.
 * @param run - What it produced and cost.
 * @returns Its call.
 */
function unchargedRun(runEnd: RunContext, run: RunProduce): UnchargedCall {
  return { model: (run.result.model as string | undefined) ?? runEnd.model, credits: run.credits, pending: run.pending };
}

/**
 * End a mini-tool run whose outputs do not match its nodes, before anything is recorded of it.
 * @param runEnd - The run.
 * @param run - What the run produced and cost.
 * @returns The failure marker once the run is settled failed, or null when the outputs match.
 */
export async function endOnOutputMismatch(runEnd: RunContext, run: RunProduce): Promise<Record<string, unknown> | null> {
  const { result } = run;
  const { taskId, source, toolId, nodeIds } = runEnd;
  const outputs = toUnifiedOutputs(result).outputs;
  // A node a run matched by track left without an output counts as answered; a run that answered none still fails whole.
  const missing = missingOf(result).length;
  const every = takesEvery(miniToolRunOf(toolId, runEnd.params)?.outputs);
  if (source !== "mini_tool" || nodeIds.length === 0 || (outputs.length > 0 && (every || outputs.length + missing === nodeIds.length))) return null;
  logger.error({ taskId, toolId, outputs: outputs.length, missing, nodes: nodeIds.length }, "mini_tool_output_count_mismatch");
  await finishFailedRun({
    ...runEnd,
    errorMessage: "no_result" satisfies TaskFailureReason,
    settles: true,
    uncharged: [unchargedRun(runEnd, run)],
  });
  return { failed: true, reason: "output_count_mismatch" };
}

/** A handover in progress (`result.pendingRun`, inner#2287): the vendor's answer and the grants its outputs go to. */
export interface PendingRun {
  runDone: RunDone;
  outputGrants: OutputGrant[];
}

/**
 * How many times a run's send was handed to a new provider-sync child after its handover lost its bytes (inner#2287).
 * @param result - The task's stored result.
 * @returns The count, 0 when none.
 */
function syncResendsOf(result: unknown): number {
  const count = typeof result === "object" && result !== null ? (result as { syncResends?: unknown }).syncResends : undefined;
  return typeof count === "number" ? count : 0;
}

/**
 * The handover a task's result holds, if any.
 * @param result - The task's stored result.
 * @returns The handover, or null.
 */
export function pendingRunOf(result: unknown): PendingRun | null {
  const pending = typeof result === "object" && result !== null ? (result as { pendingRun?: unknown }).pendingRun : undefined;
  return typeof pending === "object" && pending !== null ? (pending as PendingRun) : null;
}

/**
 * The provider result a run records: its first output's link, or a sentinel when that output is raw bytes.
 * @param taskId - The task.
 * @param firstUrl - The first output's link, if it has one.
 * @returns The url to record.
 */
function providerUrlOf(taskId: string, firstUrl: string | undefined): string {
  return firstUrl ?? `buffer://${taskId}`;
}

/**
 * The vendor-returned step of a model run, in the job the vendor answered in (inner#2072, inner#2160,
 * inner#2287): the grants are opened and held with the answer as `pendingRun`, every output's ft_ or up_ instance is
 * created (inline bytes leave this process here), then `pendingRun` turns into the vendor-returned fact and the
 * provider result is recorded and the sending mark cleared. From here on the vendor is never asked again. A pickup that
 * lost the handover to another one meanwhile writes nothing more.
 * @param returned - The run, its fact and its waiter.
 * @param returned.runEnd - The run.
 * @param returned.taskType - Its task type.
 * @param returned.deadlineAt - Its deadline.
 * @param returned.fact - Its vendor-returned fact and inline bytes.
 * @param returned.waiter - The generation job.
 * @returns Where the handover left the run.
 */
export async function handOverReturned(returned: {
  runEnd: RunContext;
  taskType: string;
  deadlineAt: number;
  fact: NonNullable<RunProduce["fact"]>;
  waiter: CompletionWaiter;
}): Promise<Handover> {
  const { runEnd, taskType, deadlineAt, fact, waiter } = returned;
  const { taskId } = runEnd;
  // Written by the grants' recorder below, read after the store returns.
  const handover: { held: PendingRun | null } = { held: null };
  /**
   * End the handover when storing failed: settled as a Stage 2 failure, unless another pickup took the handover over.
   * @param err - What broke, when something threw.
   * @returns The end.
   */
  const failed = async (err: unknown): Promise<Handover> => {
    const { held } = handover;
    if (held !== null && !(await taskRepo.holdsPendingRun(taskId, held))) return { ended: { superseded: true } };
    return { ended: await failStorage(runEnd, deadlineAt, err, fact.runDone) };
  };
  let standing: OutputsStanding;
  try {
    standing = await storeOutputsAtIngest({
      ...outputsToStore(runEnd, taskType, deadlineAt, waiter, fact.runDone),
      grants: undefined,
      recordGrants: async (outputGrants) => {
        const pendingRun: PendingRun = { runDone: fact.runDone, outputGrants };
        await taskRepo.mergeResult(taskId, { pendingRun });
        // Held only once written: a write that failed leaves nothing another pickup could have taken over.
        handover.held = pendingRun;
      },
      inline: fact.inline,
    });
  } catch (err) {
    return await failed(err);
  }
  if (standing.state === "failed") return await failed(undefined);
  const { held } = handover;
  if (held === null || !(await taskRepo.promotePendingRun(taskId, held))) return { ended: { superseded: true } };
  await recordReturned(taskId, fact.runDone);
  return { standing };
}

/**
 * Record a model run's provider result and clear its sending mark, once its vendor-returned fact is written: the send
 * that finished the run kept its mark until then (inner#1743).
 * @param taskId - The task.
 * @param runDone - The fact.
 * @returns Once both are written.
 */
async function recordReturned(taskId: string, runDone: RunDone): Promise<void> {
  const first = runDone.outputs[0];
  await taskService.recordProviderResult(taskId, providerUrlOf(taskId, first !== undefined && "url" in first ? first.url : undefined));
  await taskRepo.clearSending(taskId);
}

/**
 * What storing a run's outputs needs besides its grants.
 * @param runEnd - The run.
 * @param taskType - Its task type.
 * @param deadlineAt - Its deadline.
 * @param waiter - The job each completion message wakes.
 * @param runDone - The vendor's answer.
 * @param step - The step of a cell the outputs are of, which says how they are stored (inner#1696).
 * @returns The outputs to store.
 */
function outputsToStore(runEnd: RunContext, taskType: string, deadlineAt: number, waiter: CompletionWaiter, runDone: RunDone, step?: Pick<upstreamStepRepo.UpstreamStep, "output">): Omit<Parameters<typeof storeOutputsAtIngest>[0], "grants" | "recordGrants"> {
  const outputType = declaredOutputType(runEnd.model, runEnd.toolId);
  const { rollHalfWidth, intermediate } = (step?.output ?? {}) as CellOutput;
  return {
    taskId: runEnd.taskId,
    projectId: runEnd.projectId,
    userId: runEnd.userId,
    deadlineAt,
    waiter,
    outputs: runDone.outputs,
    kinds: runDone.outputs.map((output) => ({
      ...outputKindOf(taskType, outputType, "inline" in output ? output.contentType : undefined),
      ...(intermediate === true && { intermediate }),
    })),
    ...(rollHalfWidth !== undefined && { rollHalfWidth }),
  };
}

/**
 * Settle a handover a pickup left behind (`pendingRun` with no `runDone`, inner#2287); both re-entry guards (a tasks
 * job, a provider-sync child) call it. Every output that can still reach storage keeps the vendor's answer, so it turns
 * into the vendor-returned fact and the vendor is not asked again. An inline output whose bytes left with the process
 * that held them voids every grant and drops the handover so the run is sent again once; a resend a new provider-sync
 * child must carry is counted in `syncResends`, which gives that child a new id.
 * @param settling - The run and the handover.
 * @param settling.runEnd - The run.
 * @param settling.taskType - Its task type.
 * @param settling.deadlineAt - Its deadline.
 * @param settling.waiter - The job each completion message wakes.
 * @param settling.pending - The handover.
 * @param settling.countSyncResend - Whether a resend goes through a new provider-sync child.
 * @returns `done` once it is the vendor-returned fact, `resend` once dropped, `superseded` when another pickup took it.
 */
export async function settlePendingRun(settling: {
  runEnd: RunContext;
  taskType: string;
  deadlineAt: number;
  waiter: CompletionWaiter;
  pending: PendingRun;
  countSyncResend: boolean;
}): Promise<"done" | "resend" | "superseded"> {
  const { runEnd, taskType, deadlineAt, waiter, pending, countSyncResend } = settling;
  const { taskId } = runEnd;
  const reach = await settleHandoverOutputs({
    ...outputsToStore(runEnd, taskType, deadlineAt, waiter, pending.runDone),
    grants: pending.outputGrants,
    recordGrants: async () => undefined,
  });
  if (reach === "bytesLost") {
    logger.warn({ taskId }, "aigc_handover_bytes_lost_resending");
    await voidOutputGrants(pending.outputGrants);
    if (!(await taskRepo.dropPendingRun(taskId, pending, countSyncResend))) return "superseded";
    logUncharged(taskId, [pending.runDone]);
    return "resend";
  }
  if (!(await taskRepo.promotePendingRun(taskId, pending))) return "superseded";
  await recordReturned(taskId, pending.runDone);
  return "done";
}

/**
 * Hand a model run's outputs to storage, or see where storing them stands, once the vendor-returned fact is written:
 * a failure here settles the task as a Stage 2 failure with no charge and never goes back to the queue.
 * @param handover - The outputs.
 * @returns Where they stand, or the failure marker once the task is settled.
 */
async function standOutputs(handover: OutputsHandover): Promise<Handover> {
  const { runEnd, taskType, deadlineAt, runDone } = handover;
  let standing: OutputsStanding;
  try {
    standing = await storeOutputsAtIngest({
      ...outputsToStore(runEnd, taskType, deadlineAt, handover.waiter, runDone),
      grants: handover.grants,
      recordGrants: (outputGrants) => taskRepo.mergeResult(runEnd.taskId, { outputGrants }),
    });
  } catch (err) {
    return { ended: await failStorage(runEnd, deadlineAt, err, runDone) };
  }
  if (standing.state === "failed") return { ended: await failStorage(runEnd, deadlineAt, undefined, runDone) };
  return { standing };
}

/**
 * Store a model run's outputs through the ingest Worker, then bill and deliver once every one is registered
 * (inner#2072). The vendor-returned fact is already written, so a failure here settles the task as a Stage 2
 * failure with no charge and never goes back to the queue; a pickup still waiting on an output sleeps until its next
 * check.
 * @param storing - The run.
 * @returns The result, or a failure marker.
 * @throws {DelayedError} When an output is still being stored: the job sleeps, spending no attempt.
 * @throws {Error} When billing or delivery fails after every output was stored; the queue delivers the job again.
 */
async function storeAndComplete(storing: StoringRun): Promise<Record<string, unknown>> {
  const handed = await standOutputs({ ...storing, waiter: { queue: "tasks", jobId: storing.job.id ?? storing.runEnd.taskId } });
  if ("ended" in handed) return handed.ended;
  return await finishStanding(storing, handed.standing);
}

/**
 * Go on from where a model run's outputs stand: sleep until the next check while one is still being stored, else bill
 * and deliver.
 * @param storing - The run.
 * @param standing - Where its outputs stand.
 * @returns The result, or a failure marker.
 * @throws {DelayedError} When an output is still being stored: the job sleeps, spending no attempt.
 * @throws {Error} When billing or delivery fails; the queue delivers the job again.
 */
async function finishStanding(storing: Omit<StoringRun, "grants">, standing: Exclude<OutputsStanding, { state: "failed" }>): Promise<Record<string, unknown>> {
  const { job, token, runEnd, taskType, runDone } = storing;
  if (standing.state === "waiting") return await comeBackFor(job, token, runEnd.taskId, standing.resumeAt, {});
  // The results of a node that takes every one of them land on it as one set, as a run of several requests' do.
  const every = runEnd.source === "mini_tool" && takesEvery(miniToolRunOf(runEnd.toolId, runEnd.params)?.outputs) && standing.outputs.length > 1;
  const cells = every ? standing.outputs.map((output, index): StoredCell => ({ index, status: "done", output })) : undefined;
  return await completeRun({
    job,
    token,
    runEnd,
    taskType,
    startedAt: storing.startedAt,
    run: produceOf(runDone),
    extras: {
      model: runDone.model,
      ...(runDone.notice !== undefined && { notice: runDone.notice }),
      ...(runDone.missing !== undefined && { missing: runDone.missing }),
      // A final of this draft reads the reference here (inner#2410).
      ...(runDone.draftRef !== undefined && { draftRef: runDone.draftRef }),
      ...(cells !== undefined && { cells }),
    },
    outputs: standing.outputs,
  });
}

/**
 * The vendor-returned fact a task's result holds, if any.
 * @param result - The task's stored result.
 * @returns The fact, or null.
 */
export function runDoneOf(result: unknown): RunDone | null {
  const runDone = typeof result === "object" && result !== null ? (result as { runDone?: unknown }).runDone : undefined;
  return typeof runDone === "object" && runDone !== null ? (runDone as RunDone) : null;
}

/**
 * Settle a run whose outputs could not be stored (Stage 2): failed with no charge and no retry; expired when the
 * store was cut at the deadline.
 * @param runEnd - The run.
 * @param deadlineAt - Its deadline.
 * @param err - What broke, when something threw.
 * @param answered - The call whose outputs they are.
 * @returns The failure marker.
 */
async function failStorage(runEnd: RunContext, deadlineAt: number, err: unknown, answered: UnchargedCall): Promise<Record<string, unknown>> {
  logger.error({ err, taskId: runEnd.taskId }, "persist_failed_no_charge");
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
    uncharged: [answered],
  });
  // Returned, not thrown: the queue must not retry what is never charged.
  return { failed: true, reason: "persist_failed" };
}

/** A run whose outputs are stored, on the pickup that bills and delivers it. */
interface StoredRun {
  job: Job<TaskJobData>;
  token: string | undefined;
  runEnd: RunContext;
  taskType: string;
  startedAt: Date;
  run: RunProduce;
  /** What the run reported beside its outputs: its model, its notice. */
  extras: Record<string, unknown>;
  outputs: PersistedOutput[];
  /** The answered calls of its failed cells, logged by the attempt that completes the task. */
  uncharged?: readonly UnchargedCall[];
}

/**
 * Bill a run whose outputs are stored and deliver it (Stages 3 and 4), charging once.
 * @param stored - The run.
 * @returns The result, or a failure marker when the job's lock was lost.
 * @throws {DelayedError} When the run waits on its cost.
 * @throws {Error} When the billing commit or the delivery fails; the queue delivers the job again.
 */
async function completeRun(stored: StoredRun): Promise<Record<string, unknown>> {
  const { job, token, runEnd, taskType, run, extras } = stored;
  const { taskId, userId, projectId } = runEnd;
  const { outputs: persistedOutputs, uncharged = [] } = stored;
  // Canonical result dict stored on the task row — mirrors the unified
  // outputs schema so downstream consumers (history, audits) see one shape.
  const result: Record<string, unknown> = {
    ...extras,
    outputs: persistedOutputs,
  };

  const durationMs = Date.now() - stored.startedAt.getTime();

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
  const usedModel = (result.model as string | undefined) ?? runEnd.model;
  const servedBy = run.servedBy ?? "unknown";
  const delivery: Delivery = {
    outputs: persistedOutputs,
    reportedModel: extras.model as string | undefined,
    credits: creditsUsed,
    durationMs,
    notice: result.notice,
    ...(cellsOf(result) !== undefined && { cells: cellsOf(result) }),
    missing: missingOf(result),
  };

  // ─── Stage 3, waiting on the cost: complete, deliver, come back to bill ──
  // An upstream that has not billed the run yet leaves the task completed and
  // delivered but unbilled, its credits held, until its own job looks the cost
  // up (inner#1743).
  if (run.pending.length > 0) {
    const now = Date.now();
    // The wait keeps the known part unrounded: the bill adds what the lookups find and rounds the sum once.
    const wait = openWait(run.credits, servedBy, now);
    const pendingCosts: WaitingCost[] = run.pending.map((cost) => ({
      lookup: cost.lookup,
      ...(run.recordAs !== undefined && { recordAs: { ...run.recordAs, ...(cost.model !== undefined && { model: cost.model }) } }),
      ...(cost.cell !== undefined && { cell: cost.cell }),
      ...(cost.cells !== undefined && { cells: cost.cells }),
    }));
    const waitingResult = { ...result, costWait: wait, pendingCosts };
    const wasFirst = await taskService.markCompleted(taskId, waitingResult, durationMs);
    await creditHoldService.extendHold(taskId, holdUntil(wait, now));
    if (wasFirst) logUncharged(taskId, uncharged);
    if (wasFirst) await reportFirstGeneration({ taskId, taskType, userId, projectId });
    if (wasFirst) await recordGenerationUsage(runEnd, run, usedModel, servedBy);
    await deliver(runEnd, taskType, { ...delivery, billingPending: true });
    const delivered: CostWait = { ...wait, delivered: true };
    const nextAt = nextLookupAt(delivered, now);
    await taskRepo.updateCostWait(taskId, { ...waitingResult, costWait: { ...delivered, nextAt } });
    logger.info({ taskId, taskType, credits: creditsUsed, pending: run.pending.length, provider: servedBy }, "task_completed_waiting_on_cost");
    return await comeBackFor(job, token, taskId, nextAt, waitingResult);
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
  if (wasFirst) logUncharged(taskId, uncharged);
  if (wasFirst) await reportFirstGeneration({ taskId, taskType, userId, projectId });
  // One line per finished generation, whatever it cost and whether or not a
  // charge follows. Not every modality carries a price yet, and a run whose
  // upstream reports nothing would otherwise leave no trace of the usage at
  // all — the charge below is skipped for exactly those.
  if (wasFirst) logGenerationUsage({ taskId, taskType, model: usedModel, provider: servedBy, credits: creditsUsed, durationMs, userId, projectId });
  if (wasFirst) await recordGenerationUsage(runEnd, run, usedModel, servedBy);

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
  /** Every result of a run that made several (inner#2037). */
  cells?: StoredCell[];
  /** The nodes the run made no output for (inner#2082). */
  missing?: MissingOutput[];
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
      nodeResultsFrom(nodeIds, delivery.outputs, delivery.cells, delivery.missing),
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
 * One recorder per account key row a task's calls are recorded under (none for ours), opened on first use.
 * @param end - The run.
 * @param feature - The task's feature.
 * @returns The recorder for a row.
 */
function recordersByRow(end: RunContext, feature: RecordAs["feature"]): { of: (row: string | undefined) => UsageRecorder; all: () => UsageRecorder[] } {
  const opened = new Map<string | undefined, UsageRecorder>();
  return {
    of: (row) => {
      let recorder = opened.get(row);
      if (recorder === undefined) {
        recorder = createUsageRecorder({
          operationKey: `task:${end.taskId}`,
          feature,
          actorUserId: end.userId,
          projectId: end.projectId ?? null,
          onMissingCost: (usageRow) => logger.error({ row: usageRow, taskId: end.taskId }, "agent_usage_cost_missing"),
          ...(row !== undefined && { keyId: row }),
        });
        opened.set(row, recorder);
      }
      return recorder;
    },
    all: () => [...opened.values()],
  };
}

/**
 * Write a finished model run's usage rows (inner#1953): every cost in hand, an account's at 0 credits under the key row
 * that paid it (an OpenRouter description under the LLM row, the rest under the media row); a pending cost is recorded
 * once its lookup answers. The charge was decided apart, so a row that fails to land is logged, never the run undone.
 * @param end - The run.
 * @param run - What it produced and cost.
 * @param model - The model it ran on.
 * @param servedBy - The upstream that served it.
 */
async function recordGenerationUsage(end: RunContext, run: RunProduce, model: string | undefined, servedBy: string): Promise<void> {
  const recordAs = run.recordAs;
  if (run.costs === undefined || (recordAs?.feature !== "canvas_generation" && recordAs?.feature !== "mini_tool")) return;
  try {
    const recorders = recordersByRow(end, recordAs.feature);
    for (const { model: calledOn, ...cost } of run.costs) {
      const upstream = cost.state === "pending" ? cost.lookup.upstream : (cost.upstream ?? servedBy);
      recorders.of(keyRowOf(recordAs, cost.payer, upstream, cost.part)).recordModelCall({ source: "model", model: calledOn ?? model ?? "unknown", upstream, cost, requests: 1 });
    }
    for (const recorder of recorders.all()) await recorder.settle();
  } catch (err) {
    logger.error({ err, taskId: end.taskId }, "agent_usage_record_failed");
  }
}

/**
 * Log what a failed run cost upstream; the task is not charged for it. A run that ends here on a throw is asked what
 * its ticket held.
 * @param taskId - The task.
 * @param thrown - What ended the attempt.
 * @param settles - Whether this attempt ends the run.
 */
async function logFailedRunCosts(taskId: string, thrown: unknown, settles: boolean): Promise<void> {
  const costs = thrown instanceof MediaRunFailed ? thrown.costs : costsOf(thrown);
  // A failed answer carries every cost of the run; any other ending leaves the ticket's own to ask for.
  if (settles && !(thrown instanceof MediaRunFailed)) costs.push(...(await abandonedCosts(taskId)));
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
  /** The task's account key sets, for the costs an account's keys paid. */
  keys: LookupKeys;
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
  const pending = await lookUp(pickup.pending, last, pickup.keys);
  if (!last && pending.some(unanswered)) {
    const attempted = { ...wait, attempts: wait.attempts + 1 };
    const nextAt = nextLookupAt(attempted, now);
    const updated = { ...result, costWait: { ...attempted, nextAt }, pendingCosts: pending };
    await taskRepo.updateCostWait(taskId, updated);
    return await comeBackFor(job, token, taskId, nextAt, updated);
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
  const cells = cellsOf(result);
  return { outputs: stored.outputs ?? [], reportedModel: stored.model, credits, durationMs, notice: stored.notice, ...(cells !== undefined && { cells }), missing: missingOf(result) };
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
  // Each call under the key row that paid it, as at completion.
  const recorders = recordersByRow(runEnd, first.recordAs.feature);
  for (const { lookup, cost, recordAs } of calls) {
    recorders.of(keyRowOf(recordAs, payerOf(cost, lookup), lookup.upstream, partOf(cost, lookup)))
      .recordLookedUpCall({ source: "model", model: recordAs.model, upstream: lookup.upstream, cost: cost ?? { state: "pending", lookup } });
  }
  // The task is billed; a usage row that fails to land is logged, never the billing undone.
  for (const recorder of recorders.all()) {
    await recorder.settle().catch((err: unknown) => logger.error({ err, taskId: runEnd.taskId }, "agent_usage_record_failed"));
  }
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
  if (runEnd.nodeIds.length > 0) await write("history_credits", () => writeBilledHistoryCredits(taskId, result, pending, credits, runEnd.nodeIds));
  await write("activity", () => recordDeliveredActivity(runEnd, taskType, delivery));
  logger.info({ taskId, taskType, credits, billed }, "task_billed_after_cost_wait");
  return billed;
}

/**
 * Write what a task that waited on its cost was billed on its history rows: the billed total on a run of one result's
 * rows; on a run of several (inner#2037), the billed total split across the results' rows by each one's share, the
 * part known when it finished and what its own calls' lookups found, so the rows add up to the total; on a mini-tool
 * run writing several nodes, the billed total split evenly across the nodes that got a result, as their rows were
 * recorded (`recordGenerationForNodes`). A mini-tool run whose one node takes every result has one row, billed whole.
 * @param taskId - The task.
 * @param result - The task's stored result, carrying its cells when it made several.
 * @param pending - The costs and what their lookups found.
 * @param credits - What the task was billed.
 * @param nodeIds - The nodes the run writes, in output order.
 * @throws {Error} When a row could not be written.
 */
export async function writeBilledHistoryCredits(
  taskId: string,
  result: unknown,
  pending: readonly WaitingCost[],
  credits: number,
  nodeIds: readonly string[],
): Promise<void> {
  const cells = cellsOf(result);
  if (cells === undefined && nodeIds.length > 1) {
    const stored = typeof result === "object" && result !== null ? toUnifiedOutputs(result as Record<string, unknown>).outputs : [];
    const delivered = nodeResultsFrom(nodeIds, stored, undefined, missingOf(result)).filter((node) => typeof node.content === "string");
    const shares = evenShares(credits, delivered.length);
    for (const [i, { nodeId }] of delivered.entries()) await nodeHistoryService.updateGenerationCredits(taskId, shares[i] ?? 0, undefined, nodeId);
    return;
  }
  if (cells === undefined || isOneVersion(cells)) {
    await nodeHistoryService.updateGenerationCredits(taskId, credits);
    return;
  }
  const done = cells.flatMap((cell) => (cell.status === "done" ? [{ index: cell.index, credits: cellBilledCredits({ index: cell.index, credits: cell.credits ?? 0 }, pending) }] : []));
  const shares = splitChargedCredits(credits, done);
  for (const [i, cell] of done.entries()) await nodeHistoryService.updateGenerationCredits(taskId, shares[i] ?? 0, cell.index);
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
    if (changed) await publishActivityNew(args.projectId);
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
 *   So does the read of the ledger that comes before any node; when false the
 *   results are handed on as they were stored (inner#2379).
 * @param opts.onHistoryRecorded - Observe the persisted history before attempting publication.
 * @param opts.onNodeSettled - Observe the original verdict after successful publication, including an absent row.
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
    resultOrigin?: NodeTaskCountsEvent["resultOrigin"];
    /**
     * Every result of a run that made several, all on the settle: one history row per success of a run that asked for
     * several (inner#2037), one row for the whole set of a mini-tool run whose one node takes them all (inner#2467).
     */
    cells?: StoredCell[];
    /** Why the run left this node without a result, when it says (inner#2082); `no_result` otherwise. */
    failure?: string;
  }>,
  opts: {
    rethrowOnRecordFailure?: boolean;
    onHistoryRecorded?: () => void;
    onNodeSettled?: (verdict: { landed: boolean } | null) => void;
  } = {},
): Promise<void> {
  // A mini-tool run writing several nodes splits what it was charged across the nodes that got a result, so their
  // rows add up to it rather than each carrying the whole charge.
  const charged = ctx.metadata.credits;
  // A draft's results each say which draft they are; the gateway's reference stays on the task (inner#2410, inner#2425).
  const draftBase = await draftBaseOf(ctx.taskId, ctx.metadata.model, ctx.metadata.params);
  const delivered = outputs.filter((o) => o.cells === undefined && typeof o.content === "string");
  const nodeShares = outputs.length > 1 && charged !== undefined ? evenShares(charged, delivered.length) : [];
  const nodeShare = new Map(delivered.map((o, i) => [o, nodeShares[i]]));
  // A result stored before its media could be read may have been read since: a run of several waits for its slowest one,
  // and a late read is told once, to the nodes and rows that hold the file by then (inner#2379).
  // A Project deleted meanwhile has no ledger to read, and its results are handed on as stored.
  let ledger: MaterialTable = new Map();
  try {
    const studioId = await projectsRepo.findOwnerStudioId(ctx.projectId);
    if (studioId !== undefined) ledger = await materialFacts(studioId, outputs
      .flatMap((o) => [o.content, ...(o.cells ?? []).map((cell) => (cell.status === "done" ? cell.output.url : undefined))])
      .filter((url) => typeof url === "string"));
  } catch (err) {
    logger.error({ err, taskId: ctx.taskId }, "result media ledger read failed");
    if (opts.rethrowOnRecordFailure) throw err;
  }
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
    // A run of several results keeps one history row per result that succeeded, each under its place in the run.
    /**
     * A result as it is handed on: with what the ledger holds of its file now, and its draft info when the run was a draft.
     * @param each - The result.
     * @param index - Its place.
     * @returns The result.
     */
    const handedOn = (each: NodeTaskResult, index: number): NodeTaskResult => {
      const facts = ledger.get(each.content) ?? "missing";
      return {
        ...(facts === "missing" ? each : fillResultMedia(each, facts.media)),
        ...(draftBase !== undefined && { draft: draftInfoOf(draftBase, index) }),
      };
    };
    // A set one node takes whole is one version: one row, holding the first and carrying them all (inner#2467).
    const versions = o.cells !== undefined && isOneVersion(o.cells) ? o.cells.slice(0, 1) : o.cells;
    const recorded = versions === undefined
      ? (result === null ? [] : [{ index: 0, result: handedOn(result, 0), credits: undefined }])
      : versions.flatMap((cell) => (cell.status === "done" ? [{ index: cell.index, result: handedOn(taskResultOf(cell.output), cell.index), credits: cell.credits }] : []));
    // The rows of a run of several split what it was charged, so they add up to it (inner#2037).
    const total = ctx.metadata.credits;
    const shares = o.cells !== undefined && total !== undefined ? splitChargedCredits(total, recorded.map(({ index, credits }) => ({ index, credits: credits ?? 0 }))) : undefined;
    // Each row of a run of several also keeps the run's cells, so restoring it brings back the node's strip (inner#2037).
    const cells = o.cells?.map((cell) => {
      const node = nodeCellOf(cell);
      return node.status === "done" ? { ...node, result: handedOn(node.result, cell.index) } : node;
    });
    if (recorded.length > 0) {
      try {
        for (const [i, { index, result: each, credits }] of recorded.entries()) {
          const share = shares?.[i] ?? nodeShare.get(o) ?? (credits === undefined ? undefined : toChargeCredits(credits));
          const entry = await nodeHistoryService.recordGenerationSuccess({
            projectId: ctx.projectId,
            nodeId: o.nodeId,
            userId: ctx.userId,
            content: each.content,
            thumbnailUrl: each.coverUrl ?? (ctx.taskType === "image" ? each.content : undefined),
            taskId: ctx.taskId,
            ...(o.cells !== undefined && { resultIndex: index }),
            // Each result's row carries its share of what the run was charged, not the run's total (inner#2037).
            metadata: {
              ...ctx.metadata,
              ...(share !== undefined && { credits: share }),
              ...(cells !== undefined && { results: cells, resultIndex: index }),
              ...(each.draft !== undefined && { draft: each.draft }),
            },
            media: each,
          });
          historyId ??= entry.id;
        }
        opts.onHistoryRecorded?.();
      } catch (err) {
        // #1618 A: a billed generation MUST land in node_history. On a live run
        // (rethrowOnRecordFailure) re-throw so BullMQ redelivers and the
        // re-entry guard re-records idempotently; on the terminal crash-net path
        // (no retry left) fall back to best-effort.
        logger.error({ err, taskId: ctx.taskId, nodeId: o.nodeId }, "node_history record failed");
        if (opts.rethrowOnRecordFailure) throw err;
      }
    }
    // The row this run opened on that node (#186). It settles
    // either way: a run that came back with nothing was still billed by
    // Stage 3, and a row left unsettled is harvested as `expired` by the next
    // read of the node's list (#196) — which names a deadline that never
    // passed. The cause is one we author, so it travels as a code and becomes
    // a sentence in the user's language.
    const ending: Parameters<typeof settleTaskForNode>[2] =
      result === null
        ? {
            taskId: ctx.taskId,
            nodeId: o.nodeId,
            outcome: "failed",
            errorMessage: o.failure ?? NO_RESULT,
          }
        : {
            taskId: ctx.taskId,
            nodeId: o.nodeId,
            outcome: "done",
            ...(historyId !== undefined && { nodeHistoryId: historyId }),
            // The node shows the run's first result, so it says which draft that one is.
            result: handedOn(result, recorded[0]?.index ?? 0),
            ...(o.resultOrigin !== undefined && { resultOrigin: o.resultOrigin }),
            ...(cells !== undefined && { results: cells }),
          };
    try {
      const verdict = await settleTaskForNode(streamRedis, docName, ending);
      logLines(verdict?.releaseFailures ?? [], { taskId: ctx.taskId, nodeId: o.nodeId });
      opts.onNodeSettled?.(verdict === null ? null : { landed: verdict.landed });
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
 * The content fields a node is handed for one stored output.
 * @param output - The output.
 * @returns Its fields, with no content when it holds none.
 */
function taskResultOf(output: PersistedOutput): NodeTaskResult {
  const fields = nodeResultOf(output);
  return { ...fields, content: fields.content ?? "", coverUrl: fields.coverUrl ?? null };
}

/**
 * What a node is told about one result of a run that made several (inner#2037).
 * @param cell - The stored cell.
 * @returns The cell in the event's shape.
 */
function nodeCellOf(cell: StoredCell): NodeResultCell {
  return cell.status === "done" ? { status: "done", result: taskResultOf(cell.output) } : { status: "failed", reason: cell.reason };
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
    await announceSpaceTasksVersion(threeDSpaceDocName(row.projectId, row.spaceId));
  } catch (err) {
    // The row is settled; a member's list catches up on its next read.
    logger.error({ err, taskId, sceneRowId, projectId: row.projectId, spaceId: row.spaceId }, "space_tasks_publish_failed");
  }
}

// ─── Failure-path helpers ────────────────────────────────────────────

/** How a failed run's node rows end: out of its two hours, or failed for any other cause. */
type FailedOutcome = "failed" | "expired";

/**
 * Whether a failure settled the task (`result.settledAt`, written with `failed` by a settling `markFailed`).
 * @param result - The task's stored result.
 * @returns True once settled.
 */
export function settledAtOf(result: unknown): boolean {
  return typeof result === "object" && result !== null && typeof (result as { settledAt?: unknown }).settledAt === "string";
}

/**
 * Replay the closing effects of a task a failure already settled, idempotently: the hold released, each node's row
 * settled, the 3D row and the feed. The row and the history are left as they are.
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
  /** Its calls the vendor answered, whose cost is logged once the end is written. */
  uncharged?: readonly UnchargedCall[];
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
 * Two of them record the ATTEMPT — the attempt's cause is written on the task
 * row (which stays running and keeps its running slot while a retry is to
 * come, and is marked failed only once `settles`) and each target node gets a
 * history entry — and happen however many attempts are left. Three record the OUTCOME — the upstream steps still pending or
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
  // An attempt with a retry to come keeps the task running, so it keeps its
  // running slot and the retry resumes it (inner#1968); only the last word
  // fails the row.
  const written = end.settles
    ? await taskService.markFailed(end.taskId, end.errorMessage, { settles: true })
    : await taskRepo.recordAttemptError(end.taskId, end.errorMessage);
  if (!written) {
    logger.warn({ taskId: end.taskId }, "failed_run_left_a_task_waiting_on_its_cost");
    return;
  }
  logUncharged(end.taskId, end.uncharged ?? []);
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
 * (inner#1305). A mini-tool's job carries no model, so a model tool's is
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
 * What one of a task's outputs is stored as: the key's segment and extension, and the type its ticket declares. A
 * model that declares what it returns (inner#1305) names both; inline bytes keep the type they were answered
 * as.
 * @param taskType - The task type, which decides the key's segment and, failing a declared type, its extension.
 * @param outputType - The type the run's model declares it returns.
 * @param contentType - The type inline bytes were answered as.
 * @returns The output's kind.
 */
export function outputKindOf(taskType: string, outputType: string | undefined, contentType?: string): AigcOutputKind {
  return {
    taskType,
    ext: (outputType === undefined ? undefined : extensionOfMediaType(outputType)) ?? OUTPUT_EXTENSIONS[taskType] ?? ".bin",
    contentType: contentType ?? outputType ?? OUTPUT_CONTENT_TYPES[taskType] ?? "application/octet-stream",
  };
}

/**
 * Accept the outputs of a run that is not a model run: a container tool's outputs are already registered objects of
 * ours, and a reading's are text. A model run's outputs are stored by `storeOutputsAtIngest` instead.
 *
 * An existing object is accepted into the project without moving its bytes; the ledger owns both its numbers and the
 * eligible video cover.
 * @param outputs - Unified outputs.
 * @param opts - Persistence context.
 * @param opts.projectId - Project the assets belong to, if any.
 * @returns The outputs, each object of ours pinned to its registered row.
 * @throws {Error} When an output is bytes or a link not in our storage, or accepting an object fails.
 */
export async function persistOutputs(
  outputs: PersistedOutput[],
  opts: { projectId?: string },
): Promise<PersistedOutput[]> {
  const adapter = await getStorageAdapter();
  const persisted: PersistedOutput[] = [];
  for (const out of outputs) {
    const next: PersistedOutput = { ...out };
    if (Buffer.isBuffer(next.extra?.buffer)) throw new Error("an output answered as bytes reached the store of objects of ours");
    if (typeof next.url === "string" && next.url.startsWith("http")) {
      if (adapter.keyFromUrl(next.url) === null) throw new Error(`an output not in our storage: ${next.url}`);
      if (opts.projectId !== undefined) {
        const stored = await resolveRegisteredProjectMedia(opts.projectId, next.url);
        delete next.cover_url;
        Object.assign(next, storedAsOutput(stored));
      }
    }
    persisted.push(next);
  }
  return persisted;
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
  /** The running queue job, which a container tool's completion message wakes. */
  waiter?: CompletionWaiter;
  /** Whether no retry follows this attempt. */
  lastAttempt: boolean;
  /** The account key row a model tool's media runs on, or null on ours (inner#1953). */
  keyId?: string | null;
  /** The account key row of a language-model step inside a model tool's run, or null on ours. */
  llmKeyId?: string | null;
  /** The tasks job a model tool's run belongs to, for a synchronous send's provider-sync job (inner#2160). */
  sync?: SyncParent;
}

/**
 * Execution path 1: run a mini-tool the way its registry entry says
 * (inner#888). A model tool runs on its pinned model, whatever the
 * params name, through provider; a container tool runs as a container job.
 *
 * Exported for its tests: the model branch must hand provider the tool's own
 * model, modality and output count.
 * @param opts - The run.
 * @returns What the run produced and what it cost.
 * @throws {MediaRunFailed} When the registry no longer holds the tool, or its model run failed.
 * @throws {Error} When a container run has no project, source or waiter.
 */
export async function runMiniTool(opts: RunMiniToolOpts): Promise<RunProduce> {
  const { toolId, params, userId, projectId, taskId, deadlineAt, lastAttempt, waiter } = opts;
  const spec = miniToolById(toolId);
  // A tool taken out of the registry (inner#2312) ends a run still queued for it at once: a redelivery finds it gone too.
  if (!spec) throw new MediaRunFailed(new ToolNotOffered(toolId), [], toolId);

  if (isModelTool(spec)) {
    const { model, outputs } = modelRunOf(spec, params);
    // The way the user picked chose the model; it is no param of that model (inner#2082).
    const modelParams = Object.fromEntries(Object.entries(params).filter(([key]) => key !== spec.variant?.key));
    const done = await runModelTask({
      taskId,
      modality: outputs[0]!.modality as CatalogModality,
      model,
      params: modelParams,
      projectId,
      // No count: every output comes back, for the tool's results to pick theirs (inner#2082).
      deadlineAt,
      lastAttempt,
      actorUserId: userId,
      feature: "mini_tool",
      ...(opts.keyId != null && { keyId: opts.keyId }),
      ...(opts.llmKeyId != null && { llmKeyId: opts.llmKeyId }),
      ...(opts.sync !== undefined && { sync: opts.sync }),
    });
    return produced(taskId, model, done, { keyId: opts.keyId ?? null, llmKeyId: opts.llmKeyId ?? null }, "mini_tool", outputs.length, outputs);
  }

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
 * @param execution.keys - The account's keys the reading runs on (inner#1953); ours when absent.
 * @param execution.keyId - Their key row, under which a lookup of a call they paid is queued.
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
  execution?: { taskId: string; projectId?: string; actorUserId: string; keys?: KeySet; keyId?: string; waiter?: CompletionWaiter },
): Promise<[Record<string, unknown>, number, string | undefined]> {
  const sourceType = params.source_type as string;
  const cfg = getUnderstandConfig();
  // A transcription is the same reading with its own question and allowance
  // (inner#856): a transcript is every word said, and asking for an answer
  // language makes the model translate.
  const transcribing = isTranscription(params);
  // A job queued before #1378 was deployed names the locale only under its
  // old name. Carries the old name until inner#2130 removes it, in the release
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
    await handOffLookups(lookups, usage.operation, { description: "Task: understand", charge: false, keyId: execution?.keyId ?? null })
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
      }).catch((err: unknown) => {
        logger.error({ err, taskId: execution.taskId }, "long_media_advance_failed");
        // The job could not process the file: the node says why (`understandFailureCode`).
        if (err instanceof LongMediaProcessingFailed) throw err;
        // A call to the ingest Worker that still fails was sent three times by the transport; the run settles now
        // with no queue retry, and the user starts it again.
        throw new ContainerJobFailed("internal");
      });
      if (progress.kind === "pending") {
        // The Durable Object writes a completion message on every segment
        // change, stop and ending, which wakes the job sooner.
        throw new StillRunning(resumeAtFor(deadlineAt, Date.now()));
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
          ...(execution?.keys !== undefined && { keys: execution.keys }),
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
        ...(execution?.keys !== undefined && { keys: execution.keys }),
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
      throw new TranscriptionBlocked("content_blocked", err);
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
    noteFailedCall(err, { model: UNDERSTAND_PINS.model, upstream: servedBy });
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
