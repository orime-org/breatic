// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Admitting a generation whose task row and node row already exist (inner#2193 design 4.5.1, 4.5.3): a proposal card's
 * run step, either one that waits on nothing when the run is asked for, or one released once every step it waits on
 * has a result. The gates a single run passes (`POST /canvas/tasks`) are passed in the same order: editor access, the
 * model's source, prompt, reference-count, servability, text-length and input gates, the credit hold, the storage
 * gate, then the job is queued. A refusal does not answer anybody: the page that ran the card may be closed by then,
 * so it ends the step on its node with the cause a user reads in their own language.
 */

import {
  accountActivityRepo,
  currentConsent,
  db,
  defaultJobOpts,
  getNodeTaskConfig,
  getStreamRedis,
  lockActorAccess,
  projectAuthService,
  readAccountAccess,
} from "@breatic/core";
import type { Route } from "@breatic/provider";
import {
  ROLE_RANK,
  canvasSpaceDocName,
  ceilToCreditCent,
  encodeTaskFailure,
  extractPromptText,
  parseCreditDecimal,
  quantizeQuotedCredits,
  type TaskEntity,
  type TaskFailureDetail,
  type TaskFailureReason,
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
import { resolveKeys, runCallsLlm, runDescribesInput } from "@domain/provider/provider-keys.js";
import { accountKeys, runRoute, taskKeyRows, type RunKeys } from "@domain/provider/run-keys.js";
import { judgeBalanceAdmission, reserveCredits, type ReserveOutcome } from "@domain/credit/creditHold.service.js";
import { SMALLEST_CREDIT } from "@domain/credit/credit-math.js";
import { storageFullFor } from "@domain/asset/storage-full.js";
import * as taskRepo from "@domain/task/task.repo.js";
import * as nodeTaskRepo from "@domain/node-task/node-task.repo.js";
import { failTask } from "@domain/task/running-slot.service.js";
import { emitNodeTaskCounts } from "@domain/canvas-node/node-state-events.js";
import { tasksQueue } from "@domain/task/tasks-queue.js";

/** Why a step was not admitted: the cause its node shows, what the sentence names, and what was thrown, if anything. */
export interface AdmissionRefusal {
  reason: TaskFailureReason;
  detail?: TaskFailureDetail;
  /** The error behind an `internal` refusal, for the caller's log. */
  cause?: unknown;
}

/** What admitting a step came to. */
export type AdmissionOutcome =
  /** Its credits are held and its job is queued. */
  | { outcome: "admitted"; failures?: unknown[] }
  /** It ended on its node with the refusal's cause. */
  | { outcome: "refused"; refusal: AdmissionRefusal; failures?: unknown[] }
  /** It was admitted or ended before, or is not a step this admission takes. */
  | { outcome: "nothing"; failures?: unknown[] };

/** What the gates let through: what the step runs with, on which keys, and what it holds. */
interface Admitted {
  runParams: Record<string, unknown>;
  keys: RunKeys | null;
  credits: number | null;
}

/**
 * The keys a media run of a Project goes out on (inner#1953), as `POST /canvas/tasks` settles them.
 * @param projectId - The Project; its Studio's payer supplies the keys.
 * @param model - The catalog model.
 * @param params - The run's params.
 * @returns The media's keys and the language-model step's, if the run has one.
 * @throws {ProviderKeySealBroken} When the payer's sealed key cannot be opened here.
 */
async function mediaRunKeys(projectId: string, model: string, params: Readonly<Record<string, unknown>>): Promise<RunKeys> {
  const media = await resolveKeys({ projectId }, { kind: "media", model });
  const llm = runCallsLlm(model, params) ? await resolveKeys({ projectId }, { kind: "llm" }) : null;
  return { media, llm, llmCharged: runDescribesInput(model, params) };
}

/**
 * The cause a refused hold is told as, chosen as the refusal sentence of a single run chooses it: a Studio that owes
 * has no credits; one whose running work holds what the step needs has its credits held; otherwise there are none.
 * @param outcome - The refused hold.
 * @param required - The step's settled estimate.
 * @returns The cause.
 */
function holdRefusal(outcome: Exclude<ReserveOutcome, { ok: true }>, required: number): TaskFailureReason {
  if (outcome.cap !== undefined) return "spend_cap_reached";
  if (parseCreditDecimal(outcome.spendable) < 0n) return "no_credits";
  if (parseCreditDecimal(outcome.held) > 0n && parseCreditDecimal(outcome.spendable) >= quantizeQuotedCredits(required)) return "credits_held";
  return "no_credits";
}

/**
 * Pass a step through the gates of a single run, up to its hold.
 * @param task - The step's task.
 * @param params - What it runs with, its placeholders filled in; the route it asked for under `route`.
 * @returns What the gates let through, or why not.
 * @throws {Error} When a read the gates need fails.
 */
async function judge(task: TaskEntity, params: Record<string, unknown>): Promise<Admitted | AdmissionRefusal> {
  const { userId } = task;
  const projectId = task.projectId as string;
  const role = await projectAuthService.loadProjectRole(userId, projectId);
  if (role === null || ROLE_RANK[role] < ROLE_RANK.editor) return { reason: "no_access" };
  const { route: asked, ...rest } = params;
  const model = task.model ?? undefined;
  if (violatesSourceRequirementForModel(model, rest)) return { reason: "missing_source" };
  if (sendsUntakenPrompt(model, rest)) return { reason: "prompt_not_taken" };
  if (violatesReferenceCountForModel(model, rest)) return { reason: "too_many_inputs" };
  const entry = model === undefined ? undefined : catalogEntryOf(getModelCatalog(), model);
  const keys = entry === undefined ? null : await mediaRunKeys(projectId, entry.name, rest);
  const route = keys === null ? (asked as Route | undefined) : runRoute(keys, asked as Route | undefined);
  const onAccount = keys === null ? undefined : accountKeys(keys.media);
  if (entry !== undefined) {
    const served = servability(entry.name, route, onAccount);
    if (!served.servable && served.reason === "unbound") return { reason: "input_refused", detail: { model: entry.display_name } };
    if (!served.servable) return { reason: "model_not_configured", detail: { model: entry.display_name, envVars: served.envVars } };
  }
  if (violatesTextLengthForModel(model, rest)) return { reason: "param_too_short" };
  const estimateInput = { params: rest, prompt: extractPromptText(rest.prompt ?? rest.text) };
  if (entry !== undefined) {
    const refused = await inputRefusalFor(entry.name, estimateInput, route, onAccount);
    if (refused !== null) {
      const limit = "limit" in refused ? refused.limit : undefined;
      return { reason: "input_refused", detail: { model: entry.display_name, ...(limit === undefined ? {} : { limit }) } };
    }
  }
  let credits: number | null = null;
  if (keys === null || keys.media.keyId === null) {
    credits = await estimateTaskCredits(model, estimateInput, route);
  } else if (keys.llmCharged && keys.llm?.keyId === null) {
    // The payer's key pays for the media; a charged description on our keys needs a balance above zero.
    const refusal = await judgeBalanceAdmission(projectId, userId, SMALLEST_CREDIT);
    if (refusal !== null) return { reason: refusal.reason === "spend_cap" ? "spend_cap_reached" : "no_credits" };
  }
  if (await storageFullFor(projectId) !== null) return { reason: "storage_full" };
  return { runParams: route === undefined ? rest : { ...rest, route }, keys, credits };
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
 * Whether a step stands where this admission takes it: pending, not yet queued, and waiting on upstream steps exactly
 * when it was released.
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
async function refused(taskId: string, refusal: AdmissionRefusal, failures: unknown[]): Promise<AdmissionOutcome> {
  // The task is failed already; this releases anything held and ends its node rows with the cause it stores.
  const ended = await failTask(taskId, encodeTaskFailure(refusal.reason, refusal.detail));
  const all = [...failures, ...ended.publishFailures];
  return all.length === 0 ? { outcome: "refused", refusal } : { outcome: "refused", refusal, failures: all };
}

/**
 * Admit a proposal card's run step whose task row and node row exist: pass the gates, then, in one transaction under
 * the user's lock and the task row's lock, hold its estimate, write what it runs with, clear what it waits on and
 * start its node rows' budget from now; then queue its job. A refusal is decided in that same transaction, which fails
 * the task, so a step two admissions take at once is either admitted or refused, once. A step another admission took
 * first, or one that ended, comes to nothing.
 * @param input - The step.
 * @param input.taskId - Its task.
 * @param input.params - What it runs with, its placeholders filled in; its stored params when absent.
 * @param input.released - True for a step released after waiting on upstream steps, false for one that never waited.
 * @returns What it came to; `failures` holds what did not go out (node counts, the job id), for the caller to log.
 * @throws {Error} When reading the step or ending it fails.
 */
export async function admitGenerationRun(input: { taskId: string; params?: Record<string, unknown>; released: boolean }): Promise<AdmissionOutcome> {
  const { taskId, released } = input;
  const step = await taskRepo.findRunStep(taskId);
  if (step === null || !admissible(step.task, step.waitsOn, released)) return { outcome: "nothing" };
  const task = step.task;
  const projectId = task.projectId as string;
  let judged: Admitted | AdmissionRefusal;
  try {
    judged = await judge(task, input.params ?? task.params);
  } catch (err) {
    judged = { reason: "internal", cause: err };
  }
  const decided = await db.transaction(async (tx): Promise<"admitted" | "nothing" | AdmissionRefusal> => {
    await lockActorAccess(task.userId, tx);
    const locked = await taskRepo.lockRunStep(taskId, tx);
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
    if (access.status !== "active" || access.accessVersion !== locked.admittedAccessVersion) return fail({ reason: "account_inactive" });
    if (judged.credits !== null) {
      const amount = ceilToCreditCent(judged.credits);
      const held = await reserveCredits({ projectId, actorUserId: task.userId, referenceId: taskId, amount, ttlMs: getNodeTaskConfig().default_budget_ms }, tx);
      if (!held.ok) return fail({ reason: holdRefusal(held, amount) });
    }
    const keyRows = judged.keys === null ? { keyId: null, llmKeyId: null } : taskKeyRows(judged.keys);
    await taskRepo.admitRunStep(taskId, { params: judged.runParams, ...keyRows }, tx);
    await accountActivityRepo.recordActivity({ userId: task.userId, projectId, kind: "generation_started" }, tx);
    await nodeTaskRepo.startWaiting(taskId, tx);
    return "admitted";
  });
  if (decided === "nothing") return { outcome: "nothing" };
  if (decided !== "admitted") return refused(taskId, decided, []);
  const admitted = judged as Admitted;
  const failures: unknown[] = [];
  const places = await nodeTaskRepo.listPlacesForTask(taskId);
  const nodeIds = places.flatMap((place) => (place.nodeId === null ? [] : [place.nodeId]));
  let jobId: string | undefined;
  try {
    const job = await tasksQueue().add(
      "execute-task",
      {
        taskId,
        userId: task.userId,
        // The pressing browser's choice on the request that ran the card; outside it, none (inner#1442 §4.4.5).
        analyticsConsent: currentConsent(),
        projectId,
        spaceId: task.spaceId,
        taskType: task.taskType,
        model: task.model ?? undefined,
        params: admitted.runParams,
        source: task.source,
        targetNodeIds: nodeIds,
        mode: task.mode,
      },
      defaultJobOpts(),
    );
    jobId = job.id;
  } catch (err) {
    // Queueing failed after the hold: the step ends as a single run that could not be queued ends.
    return refused(taskId, { reason: "internal", cause: err }, failures);
  }
  try {
    await taskRepo.setJobId(taskId, jobId ?? "");
  } catch (err) {
    // The job runs whether or not its id is kept, which only helps whoever looks for it by hand.
    failures.push(err);
  }
  for (const place of places) {
    if (place.nodeId === null) continue;
    try {
      const counts = await nodeTaskRepo.countsFor(place.projectId, place.nodeId);
      await emitNodeTaskCounts(getStreamRedis(), canvasSpaceDocName(place.projectId, place.spaceId), place.nodeId, counts, undefined);
    } catch (err) {
      failures.push(err);
    }
  }
  return failures.length === 0 ? { outcome: "admitted" } : { outcome: "admitted", failures };
}
