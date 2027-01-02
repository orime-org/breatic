// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model run, a canvas generation or a model mini-tool, through provider (inner#1743).
 *
 * The task's params are made into the run provider takes: the prompt lifted out before the rest is validated
 * (#1967), the run laid out in our param names (`paramsToSend`), on the route the estimate used. The Nano
 * Banana text-to-image models' prompt is rewritten when the run is opened, never on a later pickup. The run itself goes ticket by ticket
 * (`runMedia`), against the task row, the studio's clone cache and what a task from before provider left behind.
 * Each pickup reads the account keys the task runs on by the key row ids it holds (inner#1953), never storing a key.
 */

import { getStorageAdapter, getUnderstandConfig, getWorkerConfig, logger } from "@breatic/core";
import {
  assetRepo, assetService, CHARGE_DESCRIPTIONS, createUsageRecorder, draftRefOf, keysById, provider, RESULT_STEP, taskRepo, taskService, upstreamCloneRepo, upstreamStepRepo, watchModelCalls,
} from "@breatic/domain";
import { copySourceKey, draftOfSchema, paramsToSend, routeSchema, type SendableModel } from "@breatic/shared";
import { accountKeyFailureIn, type Cost, type KeySet, type Route } from "@breatic/provider";
import { createMediaRunner, type LegacyRows, type LegacyStep, type MediaInput, type MediaRunner } from "@breatic/provider/media";

import { runMedia, type MediaRun, type MediaRunDeps, type MediaRunDone, type SourceFacts } from "@worker/handlers/media-run.js";
import { cellStep } from "@worker/handlers/result-step.js";
import { preparedFiles } from "@worker/handlers/prepare-files.js";
import { syncPlaceFor, type SyncParent } from "@worker/handlers/provider-sync-wait.js";
import { entryOf, validateModelParams, type CatalogModality } from "@worker/handlers/model-params.js";
import { takePromptAndValidate } from "@worker/handlers/prompt-params.js";
import { REWRITE_MODEL, rewrittenPrompt, REWRITTEN_MODELS, type RewriteBilled } from "@worker/handlers/prompt-rewrite.js";

/** A model run a task asks for. */
export interface ModelTask {
  taskId: string;
  modality: CatalogModality;
  model: string;
  /** The model the user picked, when this run is a second call on another (inner#1696): what a failure names. */
  displayModel?: string;
  /** The task's params as submitted, the prompt and the route among them. */
  params: Record<string, unknown>;
  /** The project, whose studio keys the clone cache; none leaves the cache alone. */
  projectId: string | undefined;
  /** How many outputs the task writes: 1 for a canvas generation; absent for a mini-tool, whose results pick theirs. */
  outputCount?: number;
  /** The task's deadline, in epoch milliseconds. */
  deadlineAt: number;
  /** Who started the task, whose usage rows a call inside it is recorded under. */
  actorUserId: string;
  /** What the task's usage rows say spent the account's key: a canvas generation or a mini-tool. */
  feature: "canvas_generation" | "mini_tool";
  /** The account key row the media runs on (`tasks.key_id`); null or absent on our keys. */
  keyId?: string | null;
  /** The account key row of a language-model step inside the run (`tasks.llm_key_id`); null or absent on ours. */
  llmKeyId?: string | null;
  /**
   * The result step of a generation asking for several results (inner#2037) or making a second call (inner#1696): its
   * ticket and send mark live there, and it opens under a key of its own. Absent for a run kept on the task row.
   */
  cell?: number;
  /** The cell's attempts so far, counted on its result step; none yet when absent. */
  cellAttempts?: number;
  /** The tasks job the run belongs to: a synchronous send goes to its own provider-sync job while it waits (inner#2160). */
  sync?: SyncParent;
}

/** Fields a task carries in its params that are not the model's. */
const TASK_FIELDS = ["node_ids", "project_id", "model", "route", "output_count"] as const;

let runner: { built: MediaRunner; on: unknown } | undefined;

/**
 * This process's media runner, built once per provider configuration: it holds each upstream's concurrency, and a
 * provider initialised again with another configuration gets a runner of its own rather than one sending to the old
 * upstreams.
 * @returns The runner.
 */
export function mediaRunner(): MediaRunner {
  const current = provider();
  if (runner === undefined || runner.on !== current.config) {
    runner = { on: current.config, built: createMediaRunner(current, {
      mediaLimits: { maxMediaBytes: getUnderstandConfig().max_media_bytes },
      pollIntervalMs: getWorkerConfig().poll_interval,
    }) };
  }
  return runner.built;
}

/**
 * What a task from before provider left behind: the vendor task id it stored, and its upstream steps.
 * @param taskId - The task.
 * @returns Its rows, empty for a task provider opened.
 */
async function legacyRows(taskId: string): Promise<LegacyRows> {
  const task = await taskService.getByIdInternal(taskId);
  const steps: LegacyStep[] = [];
  for (const step of await upstreamStepRepo.listSteps(taskId)) {
    // A container job is driven by its own executor, never by a model run; a result step is a cell of this task.
    if (step.kind === "container_job" || step.output.type === RESULT_STEP) continue;
    const { id: _id, itemIndex: _itemIndex, ...rest } = step;
    steps.push({ ...rest, kind: step.kind });
  }
  return { providerTaskId: task?.providerTaskId ?? null, steps };
}

/**
 * Whether a task from before provider already sent its generation: its prompt then went out as it was.
 * @param legacy - What the task left behind.
 * @returns True when an upstream holds the generation.
 */
function generationSent(legacy: LegacyRows): boolean {
  if ((legacy.providerTaskId ?? null) !== null) return true;
  return (legacy.steps ?? []).some((step) => step.kind === "generate" && step.predictionId !== null);
}

/**
 * Run a model task through provider, one pickup at a time.
 * @param task - The task.
 * @returns What the run made, its costs and the upstream that served it.
 * @throws {StillRunning} When the run is running upstream.
 * @throws {MediaRunFailed} When provider answered the run failed.
 * @throws {DeadlinePassed} When the deadline passed before a step could be sent, or cut a call.
 * @throws {AccountKeyFailure} `account_key_missing` when the media key row was replaced or deleted, or the language-model
 *   row was and the prompt rewrite asks for its key; nothing is sent, and our keys are never
 *   used instead.
 * @throws {Error} When the model is not in the catalog, a text param is longer than its cap or shorter than its least
 *   length once cleaned, or the task's route is not one `routeSchema` accepts.
 */
export async function runModelTask(task: ModelTask): Promise<MediaRunDone> {
  const own = { ...task.params };
  for (const field of TASK_FIELDS) delete own[field];
  const declared = entryOf(task.modality, task.model);
  const named = task.displayModel === undefined ? declared : entryOf(task.modality, task.displayModel);
  // A draft's final (a model of mode `final`) names the draft; its reference is read here, on each pickup, and goes to
  // the gateway as `draft`. No other model names a draft: the server refuses one that does, and nothing is read for it.
  if (declared.mode === "final") own.draft = await finalDraftRef(own.draft_of);
  delete own.draft_of;
  const [prompt, , validated] = takePromptAndValidate(own, task.model, (model, params) => validateModelParams(task.modality, model, params));
  const entry = declared as unknown as SendableModel;
  const route: Route = task.params.route === undefined ? { mode: "default" } : routeSchema.parse(task.params.route);
  const studioId = task.projectId === undefined ? null : await assetService.resolveOwnerStudioId(task.projectId);
  // Read before anything is sent: a media key row replaced or deleted since submit ends the run here. The language-model
  // row serves only the prompt rewrite, so one gone ends the run only when the rewrite asks for it.
  const media = task.keyId == null ? null : await keysById(task.keyId);
  const llm = task.llmKeyId == null ? null : await keysWhenAsked(task.llmKeyId);

  /**
   * The run as provider takes it.
   * @param legacy - What the task left behind.
   * @returns Its input.
   * @throws {StillRunning} While a picture or an audio of it is being made into one the model takes (inner#2134).
   */
  const input = async (legacy: LegacyRows): Promise<MediaInput> => {
    const laidOut = paramsToSend(entry, validated, prompt);
    // Before the rewrite, which is paid for and would be asked for again on the pickup that finds the copies made.
    const sent = generationSent(legacy) ? laidOut : {
      ...laidOut,
      params: await preparedFiles(laidOut.params, declared.params ?? {}, { taskId: task.taskId, deadlineAt: task.deadlineAt, waiter: { queue: "tasks", jobId: task.sync?.job.id ?? task.taskId } }),
    };
    if (!REWRITTEN_MODELS.has(entry.name) || generationSent(legacy)) return sent;
    const { llmKeyId } = task;
    const account = llm === null || llmKeyId == null ? undefined : { keys: llm.keys, record: (billed: RewriteBilled) => recordRewrite(task, llmKeyId, billed) };
    const rewrite = await rewrittenPrompt(prompt, validated, sent.prompt, task.deadlineAt, account);
    return { ...sent, prompt: rewrite.prompt };
  };

  const run: MediaRun = {
    taskId: task.taskId,
    ...(task.cell !== undefined && { idempotencyKey: `${task.taskId}:cell-${task.cell}` }),
    studioId,
    model: entry.name,
    displayName: named.display_name ?? named.name,
    input,
    route,
    deadlineAt: task.deadlineAt,
    outputCount: task.outputCount,
    ...(media !== null && { keys: media.keys }),
    // A clone lives on the upstream account the key belongs to, so the key row names it: a replaced key starts afresh.
    cloneOwner: task.keyId ?? "deployment",
  };
  const deps: MediaRunDeps = {
    runner: mediaRunner(),
    tickets: task.cell === undefined ? taskRepo : await cellTickets(task.taskId, task.cell),
    clones: upstreamCloneRepo,
    sourceOf,
    legacy: legacyRows,
    pollIntervalMs: getWorkerConfig().poll_interval,
    ...(task.sync !== undefined && {
      syncPlace: syncPlaceFor(task.sync, {
        taskId: run.taskId,
        // The fact names the model as the task does, the way the run made in place names it.
        model: task.model,
        displayName: run.displayName,
        deadlineAt: run.deadlineAt,
        outputCount: run.outputCount,
        feature: task.feature,
        studioId: run.studioId,
        cloneOwner: run.cloneOwner,
        keyId: task.keyId ?? null,
        llmKeyId: task.llmKeyId ?? null,
        // A cell's child reads and writes the cell's result step.
        ...(task.cell !== undefined && { cell: { index: task.cell, attempt: task.cellAttempts ?? 0 } }),
      }),
    }),
  };
  const done = await runMedia(run, deps);
  // Only a draft's reference is kept: a value the gateway answers for anything else (a cloned voice) is not the run's.
  if (task.params.draft === true || done.values === undefined) return done;
  const { values: _values, ...rest } = done;
  return rest;
}

/**
 * The gateway's reference to the draft a final names (inner#2410, inner#2425). The server checked it exists when it
 * admitted the final.
 * @param of - The final's `draft_of` param.
 * @returns The reference.
 * @throws {z.ZodError} When `draft_of` is not a draft's task and result.
 * @throws {Error} When the draft holds no reference for that result.
 */
async function finalDraftRef(of: unknown): Promise<string> {
  const { taskId, resultIndex } = draftOfSchema.parse(of);
  const ref = await draftRefOf(taskId, resultIndex);
  if (ref === undefined) throw new Error(`task ${taskId} holds no draft reference for result ${resultIndex}`);
  return ref;
}

/**
 * The asset behind one of our storage urls, whichever studio registered it (a node pasted from another studio keeps
 * the url): its sha256, its length and its size. A copy made for the model (inner#2134) answers as the file it was made of.
 * @param url - A source url.
 * @returns Its hash, length and size, or null for a url that is not ours or that no live asset is stored under.
 */
export async function sourceOf(url: string): Promise<SourceFacts | null> {
  const key = (await getStorageAdapter()).keyFromUrl(url);
  const asset = key === null ? null : await assetRepo.findLiveByStorageKey(copySourceKey(key));
  return asset === null ? null : { sha256: asset.contentHash, durationSeconds: asset.durationSeconds, width: asset.width, height: asset.height };
}

/**
 * The ticket store of a call made on a result step (inner#2037, inner#1696): that step, never the task row.
 * @param taskId - The task.
 * @param cell - The cell, its result step's position.
 * @returns The store.
 * @throws {Error} When the task has no result step at that position.
 */
export async function cellTickets(taskId: string, cell: number): Promise<MediaRunDeps["tickets"]> {
  const step = await cellStep(taskId, cell);
  if (step === undefined) throw new Error(`task ${taskId} has no result step ${cell}`);
  return stepTickets(taskId, step.id);
}

/**
 * The ticket store on one result step the caller has already read.
 * @param taskId - The task.
 * @param stepId - The result step.
 * @returns The store; each call fails once the task no longer owns the step.
 */
export function stepTickets(taskId: string, stepId: string): MediaRunDeps["tickets"] {
  /**
   * Fail a call on a step the task no longer owns.
   * @throws {Error} Always.
   */
  const gone = (): never => {
    throw new Error(`task ${taskId} no longer owns result step ${stepId}`);
  };
  return {
    getProviderTicket: async () => (await upstreamStepRepo.getStepTicket(taskId, stepId)) ?? gone(),
    storeTicket: async (_id, ticket) => (await upstreamStepRepo.storeStepTicket(taskId, stepId, ticket)) ?? gone(),
    // The mark goes into the output alone: a result step's status says how its cell ended.
    markSending: () => upstreamStepRepo.mergeStepOutput(taskId, stepId, { providerSendingAt: new Date().toISOString() }),
  };
}

/**
 * Record a prompt rewrite that ran on the payer's OpenRouter key (inner#1953): a usage row under that key row at 0
 * credits, written when the rewrite answers, since the run it opens may finish on a later pickup. A row that fails to
 * land is logged; the run goes on.
 * @param task - The task.
 * @param keyId - The language-model key row it ran on.
 * @param billed - The finished call and the answers it was billed for and could not finish.
 * @returns Nothing.
 */
async function recordRewrite(task: ModelTask, keyId: string, billed: RewriteBilled): Promise<void> {
  try {
    const usage = createUsageRecorder({
      operationKey: `task:${task.taskId}`,
      feature: task.feature,
      actorUserId: task.actorUserId,
      projectId: task.projectId ?? null,
      keyId,
      onMissingCost: (row) => logger.error({ row, taskId: task.taskId }, "agent_usage_cost_missing"),
    });
    const watch = watchModelCalls(usage, { model: REWRITE_MODEL, description: CHARGE_DESCRIPTIONS.promptRewrite, keyId }, billed.pending, provider().llm);
    if (billed.ended !== undefined) watch.callEnded(billed.ended);
    await watch.handOff();
    await usage.settle();
  } catch (err) {
    logger.error({ err, taskId: task.taskId }, "prompt_rewrite_usage_failed");
  }
}

/**
 * What a run that ends on a throw left on its ticket: what the ticket holds, a lookup for every step an upstream
 * accepted, and a missing cost for a send that went out and got no answer, its mark still on. A task holding no ticket
 * cost nothing here.
 * @param taskId - The task.
 * @param cell - The position of the result step that holds the ticket, in a run that goes by steps (inner#2037,
 *   inner#1696); the task row's ticket when absent.
 * @returns The costs.
 * @throws {Error} When the task has no result step for that cell.
 */
export async function abandonedCosts(taskId: string, cell?: number): Promise<Cost[]> {
  const tickets = cell === undefined ? taskRepo : await cellTickets(taskId, cell);
  const { ticket, sendingAt } = await tickets.getProviderTicket(taskId);
  return ticket === null ? [] : mediaRunner().abandon(ticket, sendingAt !== null).costs;
}

/**
 * The keys of an account key row, read now; a row replaced or deleted since submit gives a set whose every key read
 * fails as that row's `account_key_missing`, so only a step that asks for the key ends the run.
 * @param keyId - The row.
 * @returns The keys.
 * @throws {Error} Whatever reading the row throws other than `account_key_missing`.
 */
export async function keysWhenAsked(keyId: string): Promise<{ keys: KeySet }> {
  try {
    return (await keysById(keyId))!;
  } catch (err) {
    if (accountKeyFailureIn(err)?.kind !== "account_key_missing") throw err;
    return { keys: { owner: "account", keyOf: () => { throw err; } } };
  }
}
