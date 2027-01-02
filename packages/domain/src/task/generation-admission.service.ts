// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one admission of a canvas generation (inner#2193 design 4.5.1): `POST /canvas/tasks` admits a request through
 * {@link admitGenerationRequest}, and a proposal card's run step whose rows already exist is admitted through
 * {@link admitGenerationRun}, by the route that ran the card or by the worker that released the step. Both pass the
 * same gates in the same order ({@link judge}): editor access, relaxed moderation, the model's source, prompt and reference-count gates,
 * servability, the text-length gate, the input gate, the estimate; then the credit hold, then the storage gate, then
 * the job is queued.
 *
 * Every refusal carries both answers: the error a request is refused with, and the cause a run step's node shows in
 * its user's language, since the page that ran the card may be closed by the time its step is admitted (4.5.3).
 * Nothing here logs: refusals and what did not go out are handed back for the application to log.
 */

import { randomUUID } from "node:crypto";
import {
  generationAdmissionRepo,
  ForbiddenError,
  HoldRefused,
  accountActivityRepo,
  NotFoundError,
  SpendCapReachedError,
  ValidationError,
  currentConsent,
  requestInMainlandChina,
  db,
  defaultJobOpts,
  hasActiveAgreement,
  lockActorAccess,
  projectAuthService,
  projectsRepo,
  readAccountAccess,
  withActorAdmission,
} from "@breatic/core";
import type { Route } from "@breatic/provider";
import {
  ConsentSnapshotSchema,
  canEditContent,
  RELAXED_MODERATION,
  encodeTaskFailure,
  extractPromptText,
  outputCountsFor,
  refusalFacts,
  t,
  type ConsentSnapshot,
  type TaskCreateInput,
  type TaskEntity,
} from "@breatic/shared";
import { catalogEntryOf } from "@breatic/shared/mini-tools";
import {
  estimateTaskCredits,
  getModelCatalog,
  inputRefusalFor,
  sendsUntakenPrompt,
  servability,
  violatesReferenceCountForModel,
  violatesSourceRequirementForModel,
  violatesTextLengthForModel,
} from "@domain/model-catalog/model-catalog.js";
import { inputRefusalError, unservableError } from "@domain/model-catalog/run-refusals.js";
import { accountKeys, runRoute, taskKeyRows, type RunKeys } from "@domain/provider/run-keys.js";
import { creditsToHold, mediaRunKeys } from "@domain/provider/media-run-keys.js";
import { holdRefusalCause, holdRun } from "@domain/credit/run-hold.service.js";
import { storageFullFor, storageFullError } from "@domain/asset/storage-full.js";
import * as taskRepo from "@domain/task/task.repo.js";
import * as taskService from "@domain/task/task.service.js";
import * as nodeTaskRepo from "@domain/node-task/node-task.repo.js";
import { failTask, publishPlaces } from "@domain/task/running-slot.service.js";
import { admitGeneration } from "@domain/task/admit-generation.js";
import { failOpenedRows, openGenerationRows, RowOpenFailed, settleUnqueuedRun, type OpenedTaskRow } from "@domain/task/generation-rows.js";
import { tasksQueue } from "@domain/task/tasks-queue.js";
import type { AdmissionRefusal } from "@domain/task/admission-refusal.js";
import { admitDraftParams } from "@domain/task/draft.js";
import { failureLines, type LogLine } from "@domain/log-line.js";

/** The line for node counts that did not reach the canvas. */
const COUNTS_NOT_PUBLISHED = "node_task_counts_publish_failed";

/** The line for a request's run that could not be ended in full (its hold, its task or its rows). */
const RUN_NOT_SETTLED = "canvas_task_run_settle_failed";

/** The line for a canvas job whose id could not be kept on its task. */
const JOB_ID_NOT_RECORDED = "canvas_task_job_id_not_recorded";

/** What admitting a run step came to. */
export type AdmissionOutcome =
  /** Its credits are held and its job is queued. */
  | { outcome: "admitted"; failures: LogLine[] }
  /** It ended on its node with the refusal's cause. */
  | { outcome: "refused"; refusal: AdmissionRefusal; failures: LogLine[] }
  /** It was admitted or ended before, or is not a step this admission takes. */
  | { outcome: "nothing"; failures: LogLine[] };

/** What admitting a request came to; `failures` holds what did not go out, for the caller to log. */
export type RequestAdmission =
  /** Its task row and node rows are written and its job is queued. */
  | { outcome: "admitted"; taskId: string; failures: LogLine[] }
  /** It was refused before anything was left behind. */
  | { outcome: "refused"; refusal: AdmissionRefusal; failures: LogLine[] }
  /** Something on our side broke after its hold; what it left is settled. */
  | { outcome: "failed"; error: unknown; failures: LogLine[] };

/** The run as the gates judge it. */
interface Judged {
  userId: string;
  projectId: string;
  model: string | undefined;
  /** Its params, without the route. */
  params: Record<string, unknown>;
  /** The route it asked for. */
  asked: Route | undefined;
  /** How many results it asks for (inner#2037); one when absent. */
  outputCount: number | undefined;
  /** Whether whoever pressed it was in mainland China at the press (inner#2429). */
  inMainland: boolean;
}

/** What the gates let through: what the run runs with, on which keys, and what it holds. */
interface Admitted {
  runParams: Record<string, unknown>;
  keys: RunKeys | null;
  credits: number | null;
}

/**
 * Pass a run through the gates, up to its hold.
 * @param run - The run.
 * @returns What the gates let through, or why not.
 * @throws {Error} When a read the gates need fails.
 */
async function judge(run: Judged): Promise<Admitted | AdmissionRefusal> {
  const { userId, projectId, model, asked, outputCount } = run;
  const role = await projectAuthService.loadProjectRole(userId, projectId);
  if (role === null) return { reason: "no_access", error: new NotFoundError(t("server.error.not_found")) };
  if (!canEditContent(role)) return { reason: "no_access", error: new ForbiddenError(t("server.error.forbidden")) };
  // inner#2410: a draft's final runs only from a draft its user may finish, estimated with the draft's own fields.
  const final = await admitDraftParams(model, userId, run.params);
  if ("refusal" in final) return final.refusal;
  const { params } = final;
  // inner#2376: only a Studio whose payer has an enterprise agreement in force loosens a model's moderation, and
  // inner#2429: never for a run pressed from mainland China; a draft's final is judged by its draft's.
  if (params[RELAXED_MODERATION] === true || final.relaxed === true) {
    const studioId = await projectsRepo.findOwnerStudioId(projectId);
    const reason = studioId === undefined || !(await hasActiveAgreement(studioId))
      ? "relaxed_moderation_not_allowed"
      : run.inMainland ? "relaxed_moderation_region" : undefined;
    if (reason !== undefined) return { reason, error: new ForbiddenError(t(`canvas.task.failure.${reason}`)), log: { reason } };
  }
  // #1675: a model whose modes all need a source input, submitted without one, would only fail at the vendor.
  if (violatesSourceRequirementForModel(model, params)) {
    return { reason: "missing_source", error: new ValidationError(t("server.canvas.model_requires_source")), log: { reason: "missing_source" } };
  }
  // A prompt the model takes none of with these settings (Mureka V9.5 Song composing from a melody).
  if (sendsUntakenPrompt(model, params)) {
    return { reason: "prompt_not_taken", error: new ValidationError(t("server.canvas.prompt_not_taken")), log: { reason: "prompt_not_taken" } };
  }
  // #1735: more references than the model takes are refused, not silently truncated by the worker.
  const count = violatesReferenceCountForModel(model, params);
  if (count) {
    return {
      reason: "too_many_inputs",
      error: new ValidationError(t("server.canvas.too_many_inputs", { limit: count.limit, actual: count.actual })),
      log: { reason: "too_many_references", field: count.field, limit: count.limit, actual: count.actual },
    };
  }
  // A model no upstream here can serve, or a route through one it is not offered on.
  const entry = model === undefined ? undefined : catalogEntryOf(getModelCatalog(), model);
  // A model whose one request makes several results takes only multiples of them, from one request's worth (inner#2370).
  const offered = outputCountsFor(entry?.outputs_per_run);
  if (entry !== undefined && outputCount !== undefined && !(offered.counts as readonly number[]).includes(outputCount)) {
    return {
      reason: "input_refused",
      detail: { model: entry.display_name },
      error: new ValidationError(t("server.canvas.output_count_not_offered", { model: entry.display_name, counts: offered.counts.join(", ") })),
      log: { reason: "output_count_not_offered", outputCount, offered: offered.counts },
    };
  }
  const counts = outputCount ?? offered.initial;
  // inner#1953: the keys of whoever pays for the Studio, settled once here; the task records their rows.
  const keys = entry === undefined ? null : await mediaRunKeys(projectId, entry.name);
  const route = keys === null ? asked : runRoute(keys, asked);
  const onAccount = keys === null ? undefined : accountKeys(keys.media);
  if (entry !== undefined) {
    const served = servability(entry.name, route, onAccount);
    if (!served.servable) {
      const detail = served.reason === "unconfigured" ? { model: entry.display_name, envVars: served.envVars } : { model: entry.display_name };
      return { reason: served.reason === "unconfigured" ? "model_not_configured" : "input_refused", detail, error: unservableError(served, entry.display_name) };
    }
  }
  // inner#1825: a setting the model needs written, emptied.
  const short = violatesTextLengthForModel(model, params);
  if (short) {
    return {
      reason: "param_too_short",
      error: new ValidationError(t("server.canvas.param_too_short", { name: t(`canvas.generatePanel.param.${short.param}`) })),
      log: { reason: "param_too_short", field: short.param },
    };
  }
  // #1521: a run no upstream here takes (too long a text, too many lines) is refused naming the limit.
  const estimateInput = { params, prompt: extractPromptText(params.prompt ?? params.text), outputCount: counts };
  if (entry !== undefined) {
    const refused = await inputRefusalFor(entry.name, estimateInput, route, onAccount);
    if (refused !== null) {
      return {
        reason: "input_refused",
        detail: { model: entry.display_name, ...refusalFacts(refused) },
        error: inputRefusalError(refused, entry.display_name),
        log: { reason: "input_refused", refusal: refused },
      };
    }
  }
  let credits: number | null;
  try {
    credits = await creditsToHold(keys, () => estimateTaskCredits(model, estimateInput, route));
  } catch (err) {
    const refusal = holdRefusal(err);
    if (refusal === null) throw err;
    return refusal;
  }
  // The run is held, priced and served on one route: the task row and the job both carry the one the estimate used.
  // The count rides to the worker, which sends one request per result, or per `outputs_per_run` results on a model
  // that makes several a request (inner#2037, inner#2370).
  const counted = outputCount === undefined && counts === 1 ? params : { ...params, output_count: counts };
  return { runParams: route === undefined ? counted : { ...counted, route }, keys, credits };
}

/**
 * Whether a value is a refusal rather than what the gates let through.
 * @param judged - What judging came to.
 * @returns Whether it is a refusal.
 */
function isRefusal(judged: Admitted | AdmissionRefusal): judged is AdmissionRefusal {
  return "reason" in judged;
}

/**
 * The refusal a failed hold is told as: a spend limit, or the studio's cause as a single run's refusal sentence
 * chooses it (`holdRefusalCause`): credits held by running work, otherwise none.
 * @param err - What holding threw.
 * @returns The refusal, or null when it was no refusal.
 */
function holdRefusal(err: unknown): AdmissionRefusal | null {
  if (err instanceof SpendCapReachedError) return { reason: "spend_cap_reached", error: err };
  if (err instanceof HoldRefused) return { reason: holdRefusalCause(err.figures, err.required) === "held" ? "credits_held" : "no_credits", error: err };
  return null;
}

/**
 * Hold a run's estimate inside the admission's transaction.
 * @param input - The run.
 * @param input.projectId - Its Project; its Studio pays.
 * @param input.userId - Who runs it.
 * @param input.taskId - The id the hold is released or charged by.
 * @param input.credits - Its estimate.
 * @returns Null when held, or the refusal.
 * @throws {Error} When the hold cannot be written.
 */
async function hold(input: { projectId: string; userId: string; taskId: string; credits: number }): Promise<AdmissionRefusal | null> {
  try {
    await holdRun({ projectId: input.projectId, userId: input.userId, referenceId: input.taskId, required: input.credits });
    return null;
  } catch (err) {
    const refusal = holdRefusal(err);
    if (refusal === null) throw err;
    return refusal;
  }
}

/**
 * The storage gate's refusal, once the run is held: a request that would be refused for credits anyway sends nobody
 * mail about storage.
 * @param projectId - The Project the result would land in.
 * @param userId - Who runs it.
 * @returns The refusal and who is full, or null when there is room.
 * @throws {Error} When the storage cannot be read.
 */
async function storageRefusal(projectId: string, userId: string): Promise<AdmissionRefusal | null> {
  const full = await storageFullFor(projectId);
  return full === null ? null : { reason: "storage_full", error: storageFullError(full, "generate", userId), full };
}

/** What the worker runs for a generation, as `TaskJobData` reads it. */
interface GenerationJob {
  taskId: string;
  userId: string;
  projectId: string;
  spaceId: string;
  taskType: string;
  model: string | undefined;
  params: Record<string, unknown>;
  source: string;
  /** The nodes whose rows the run settles. */
  targetNodeIds: string[];
  mode: "append" | "overwrite";
}

/**
 * Queue a generation's job.
 * @param job - What the worker runs.
 * @param consent - The analytics consent of the press it runs for; the request's own when it is queued in one.
 * @returns The job's id.
 * @throws {Error} When the queue cannot be reached.
 */
async function enqueue(job: GenerationJob, consent: ConsentSnapshot = currentConsent()): Promise<string | undefined> {
  // The requesting browser's choice; the worker has no cookie, and outside a request there is none (inner#1442 §4.4.5).
  const added = await tasksQueue().add("execute-task", { ...job, analyticsConsent: consent }, defaultJobOpts());
  return added.id;
}

/**
 * Keep a queued job's id on its task. Queueing is the point of no return: the job runs whether or not its id is kept,
 * which only helps whoever has to find it by hand, so a failure is only handed back.
 * @param taskId - The run.
 * @param jobId - The queue's id for its job.
 * @param event - The event a failure is logged under, named by the lane that queued the job.
 * @returns The line for a failure, none when the id is kept.
 * @throws {never} A failure is handed back.
 */
export async function recordJobId(taskId: string, jobId: string | undefined, event: string): Promise<LogLine[]> {
  try {
    await taskService.setJobId(taskId, jobId ?? "");
    return [];
  } catch (err) {
    return failureLines(event, [err]);
  }
}

/**
 * Admit a generation request (`POST /canvas/tasks`): pass the gates, hold the estimate under the id its task row will
 * carry before that row exists (inner#1611), pass the storage gate, then write the task row and its activity, open a
 * row on the node it writes over (#186) and queue its job. A refusal leaves nothing behind; a failure after the hold
 * releases it and settles whatever was written.
 * @param input - The request.
 * @param input.userId - Who asks.
 * @param input.accessVersion - The access epoch of the request.
 * @param input.request - The request as validated.
 * @returns What it came to.
 * @throws {AccountAccessError} When the account is frozen or the session ended.
 */
export async function admitGenerationRequest(input: {
  userId: string;
  accessVersion: number;
  request: TaskCreateInput;
}): Promise<RequestAdmission> {
  const { userId, request } = input;
  const projectId = request.project_id;
  const spaceId = request.space_id;
  const failures: LogLine[] = [];
  const judged = await judge({ userId, projectId, model: request.model, params: request.params, asked: request.route, outputCount: request.output_count, inMainland: requestInMainlandChina() });
  if (isRefusal(judged)) return { outcome: "refused", refusal: judged, failures };
  const taskId = randomUUID();
  // A paused request holds nothing; one held before the pause is refused at its row below and its hold released.
  const refused = await withActorAdmission(userId, async (tx) => {
    await generationAdmissionRepo.assertOpen(tx);
    return judged.credits === null ? null : hold({ projectId, userId, taskId, credits: judged.credits });
  }, input.accessVersion);
  if (refused !== null) return { outcome: "refused", refusal: refused, failures };
  let rows: OpenedTaskRow[] = [];
  try {
    const full = await storageRefusal(projectId, userId);
    if (full !== null) {
      failures.push(...failureLines(RUN_NOT_SETTLED, await settleUnqueuedRun(taskId, "internal", async () => {})));
      return { outcome: "refused", refusal: full, failures };
    }
    const task = await admitGeneration(
      userId, projectId, spaceId, request.task_type, request.mode, judged.runParams, request.model, request.source, taskId,
      judged.keys === null ? undefined : taskKeyRows(judged.keys), input.accessVersion,
    );
    // A node carries several tasks at once (#186): an overwrite claims nothing, and its row is what the user keeps
    // or drops on the node's task list. An append-mode run names no node: its result lands on one the browser creates.
    const opened = await openGenerationRows({
      projectId, spaceId, nodeIds: request.target_node_id === undefined ? [] : [request.target_node_id], startedByUserId: userId,
      taskId: task.id, action: "generate", label: request.model ?? request.task_type,
    });
    rows = opened.rows;
    failures.push(...failureLines(COUNTS_NOT_PUBLISHED, opened.publishFailures));
    const jobId = await enqueue({
      taskId: task.id, userId, projectId, spaceId, taskType: request.task_type, model: request.model, params: judged.runParams,
      source: request.source, targetNodeIds: request.target_node_id === undefined ? [] : [request.target_node_id], mode: request.mode,
    });
    failures.push(...await recordJobId(task.id, jobId, JOB_ID_NOT_RECORDED));
    return { outcome: "admitted", taskId: task.id, failures };
  } catch (err) {
    if (err instanceof RowOpenFailed) failures.push({ level: "error", event: "node_task_open_failed", fields: { err: err.cause, nodeId: err.nodeId } });
    // The hold, the task row and any node row opened end here together (inner#1968, design 3.10 L5).
    /**
     * Fail the rows this request opened; counts that do not reach the canvas are logged as such.
     * @throws {Error} When a row cannot be settled.
     */
    const settleRows = async (): Promise<void> => {
      failures.push(...failureLines(COUNTS_NOT_PUBLISHED, await failOpenedRows(projectId, spaceId, rows, "internal")));
    };
    failures.push(...failureLines(RUN_NOT_SETTLED, await settleUnqueuedRun(taskId, "internal", settleRows)));
    return { outcome: "failed", error: err, failures };
  }
}

/**
 * Whether a run step stands where this admission takes it: pending, not yet queued, and waiting on upstream steps
 * exactly when it was released.
 * @param task - The step's task.
 * @param waitsOn - What it waits on.
 * @param released - Whether it was released after waiting.
 * @returns Whether it is.
 */
function admissible(task: TaskEntity, waitsOn: readonly string[], released: boolean): boolean {
  return task.status === "pending" && task.projectId !== null && task.arqJobId === null && (released ? waitsOn.length > 0 : waitsOn.length === 0);
}

/**
 * Settle the node rows of a step whose task this admission failed, and answer the refusal.
 * @param taskId - The step's task, already failed with the refusal's cause.
 * @param refusal - Why.
 * @param failures - What did not go out so far, for the caller to log.
 * @returns The refusal.
 * @throws {Error} When settling fails.
 */
async function refused(taskId: string, refusal: AdmissionRefusal, failures: LogLine[]): Promise<AdmissionOutcome> {
  // The task is failed already; this releases anything held and ends its node rows with the cause it stores.
  const ended = await failTask(taskId, encodeTaskFailure(refusal.reason, refusal.detail));
  const all = [...failures, ...failureLines(COUNTS_NOT_PUBLISHED, ended.publishFailures)];
  return { outcome: "refused", refusal, failures: all };
}

/**
 * End a run step on our own failure, once its admission is this caller's to finish: it fails with `internal` on its
 * node and holds nothing.
 * @param taskId - The step.
 * @param err - What failed.
 * @returns The refusal, carrying the error for the caller to log.
 * @throws {Error} When ending the step fails.
 */
export function refusedAfterError(taskId: string, err: unknown): Promise<AdmissionOutcome> {
  return refused(taskId, { reason: "internal", error: err instanceof Error ? err : new Error(String(err)), cause: err }, []);
}

/**
 * Admit a proposal card's run step whose task row and node row exist: pass the gates, then, in one transaction under
 * the user's lock and the task row's lock, hold its estimate, pass the storage gate, write what it runs with, clear
 * what it waits on and start its node rows' budget from now; then queue its job. A refusal is decided in that same
 * transaction, which fails the task, so a step two admissions take at once is admitted or refused once. A step another
 * admission took first, or one that ended, comes to nothing.
 * @param input - The step.
 * @param input.taskId - Its task.
 * @param input.params - What it runs with, its placeholders filled in; its stored params when absent.
 * @param input.released - True for a step released after waiting on upstream steps, false for one that never waited.
 * @returns What it came to; `failures` holds what did not go out (node counts, the job id), for the caller to log.
 * @throws {Error} When reading the step or ending it fails.
 */
export async function admitGenerationRun(input: { taskId: string; params?: Record<string, unknown>; released: boolean }): Promise<AdmissionOutcome> {
  const { taskId, released } = input;
  const step = await taskRepo.readRunStep(taskId);
  if (step === null || !admissible(step.task, step.waitsOn, released)) return { outcome: "nothing", failures: [] };
  const task = step.task;
  const projectId = task.projectId as string;
  // The route, the result count and the press's consent and region ride in the params until admission settles them
  // (`startRun`); a step written before the region rode along counts as outside mainland China.
  const { route: asked, output_count: outputCount, analyticsConsent, pressedInMainland, ...params } = input.params ?? task.params;
  const consent = ConsentSnapshotSchema.safeParse(analyticsConsent);
  let judged: Admitted | AdmissionRefusal;
  try {
    judged = await judge({ userId: task.userId, projectId, model: task.model ?? undefined, params, asked: asked as Route | undefined, outputCount: typeof outputCount === "number" ? outputCount : undefined, inMainland: pressedInMainland === true });
  } catch (err) {
    judged = { reason: "internal", error: err instanceof Error ? err : new Error(String(err)), cause: err };
  }
  const decided = await db.transaction(async (tx): Promise<"admitted" | "nothing" | AdmissionRefusal> => {
    await lockActorAccess(task.userId, tx);
    const locked = await taskRepo.readRunStep(taskId, tx);
    if (locked === null || !admissible(locked.task, locked.waitsOn, released)) return "nothing";
    /**
     * Fail the task with a refusal inside this transaction.
     * @param refusal - Why.
     * @returns The refusal.
     */
    const fail = async (refusal: AdmissionRefusal): Promise<AdmissionRefusal> => {
      await taskRepo.failOpen(taskId, encodeTaskFailure(refusal.reason, refusal.detail), tx);
      return refusal;
    };
    if (isRefusal(judged)) return fail(judged);
    const access = await readAccountAccess(task.userId, tx);
    if (access.status !== "active" || access.accessVersion !== locked.admittedAccessVersion) {
      return fail({ reason: "account_inactive", error: new ForbiddenError(t("server.error.forbidden")) });
    }
    if (judged.credits !== null) {
      const refusedHold = await hold({ projectId, userId: task.userId, taskId, credits: judged.credits });
      if (refusedHold !== null) return fail(refusedHold);
    }
    const full = await storageRefusal(projectId, task.userId);
    if (full !== null) return fail(full);
    const keyRows = judged.keys === null ? { keyId: null, llmKeyId: null } : taskKeyRows(judged.keys);
    await taskRepo.admitRunStep(taskId, { params: judged.runParams, ...keyRows }, tx);
    await accountActivityRepo.recordActivity({ userId: task.userId, projectId, kind: "generation_started" }, tx);
    await nodeTaskRepo.startWaiting(taskId, tx);
    return "admitted";
  });
  if (decided === "nothing") return { outcome: "nothing", failures: [] };
  if (decided !== "admitted") return refused(taskId, decided, []);
  const admitted = judged as Admitted;
  const failures: LogLine[] = [];
  let places: Awaited<ReturnType<typeof nodeTaskRepo.listPlacesForTask>>;
  let jobId: string | undefined;
  try {
    places = await nodeTaskRepo.listPlacesForTask(taskId);
    const nodeIds = places.flatMap((place) => (place.nodeId === null ? [] : [place.nodeId]));
    jobId = await enqueue({
      taskId, userId: task.userId, projectId, spaceId: task.spaceId, taskType: task.taskType, model: task.model ?? undefined,
      params: admitted.runParams, source: task.source, targetNodeIds: nodeIds, mode: task.mode,
    }, consent.success ? consent.data : undefined);
  } catch (err) {
    // Admitted and committed, but not queued: the step ends as a request that could not be queued ends.
    return refusedAfterError(taskId, err);
  }
  failures.push(...await recordJobId(taskId, jobId, JOB_ID_NOT_RECORDED));
  failures.push(...failureLines(COUNTS_NOT_PUBLISHED, await publishPlaces(places)));
  return { outcome: "admitted", failures };
}
