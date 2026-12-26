// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The provider-sync job (inner#2160): one synchronous upstream call of a media run (an OpenRouter image,
 * speech or Lyria), made while its tasks job waits holding no place. It sends the ticket the tasks job stored, with the
 * sending mark written first; a delivery that finds the mark already set recovers the send its predecessor cut. When
 * the vendor answers the run done, this job runs the vendor-returned step itself, as the tasks job does when it sends
 * in place: the fact written, the outputs handed to the ingest Worker naming the tasks job as their waiter, since bytes
 * the vendor answered inline exist only in this process. Anything else goes back to the tasks job as a serializable
 * outcome. A generation asking for several results (inner#2037) or making a second call (inner#1696) sends each call
 * the same way on its own result step, its fact and outputs that step's alone.
 */

import type { Job } from "bullmq";
import { getStreamRedis, logger } from "@breatic/core";
import { gradeFailure, keysById, taskRepo, taskService, upstreamCloneRepo } from "@breatic/domain";
import { accountKeyFailureIn, costsOf, DeadlinePassed as ProviderDeadlinePassed, SendNotAccepted, type FailureCause, type KeySet } from "@breatic/provider";

import {
  endOnOutputMismatch,
  handOverCell,
  handOverReturned,
  miniToolRunOf,
  pendingRunOf,
  produced,
  runContextOf,
  runDoneOf,
  settledAtOf,
  settleCellPending,
  settlePendingRun,
  type PendingRun,
  type TaskJobData,
} from "@worker/handlers/dispatch.js";
import { absorb, doneOf, MediaRunFailed, sendSyncStep, type SyncDeps, type SyncRun } from "@worker/handlers/media-run.js";
import { mediaRunner, stepTickets } from "@worker/handlers/model-task.js";
import { cellAnswered, cellStep } from "@worker/handlers/result-step.js";
import type { ProviderSyncJobData, SyncOutcome } from "@worker/handlers/provider-sync-wait.js";

/** What the job reads and writes. */
export interface ProviderSyncDeps extends SyncDeps {
  /**
   * The keys of an account key row, undefined for our keys.
   * @param keyId - The row, or null for our keys.
   */
  keysOf(keyId: string | null): Promise<KeySet | undefined>;
  /**
   * The ticket store on one cell's result step.
   * @param taskId - The task.
   * @param stepId - The cell's result step.
   */
  stepTickets(taskId: string, stepId: string): SyncDeps["tickets"];
}

/**
 * This process's dependencies.
 * @returns They.
 */
function liveDeps(): ProviderSyncDeps {
  return {
    runner: mediaRunner(),
    tickets: taskRepo,
    clones: upstreamCloneRepo,
    keysOf: async (keyId) => (keyId === null ? undefined : (await keysById(keyId))?.keys),
    stepTickets,
  };
}

/**
 * The outcome of a send that threw.
 * @param error - What it threw.
 * @param cause - Why it failed, as it is logged here.
 * @returns The outcome.
 */
function thrownOutcome(error: unknown, cause: FailureCause | undefined): SyncOutcome {
  if (error instanceof SendNotAccepted) return { state: "not_accepted", upstream: error.upstream };
  if (error instanceof ProviderDeadlinePassed) return { state: "deadline", costs: costsOf(error) };
  const keyFailure = accountKeyFailureIn(error);
  return {
    state: "unanswered",
    message: error instanceof Error ? error.message : String(error),
    costs: costsOf(error),
    ...(cause !== undefined && { cause }),
    ...(keyFailure !== undefined && { keyFailure }),
  };
}

/**
 * Make one synchronous send of a media run.
 * @param job - The provider-sync job.
 * @param deps - What it reads and writes; this process's by default.
 * @returns What the tasks job reads back.
 * @throws {Error} When the task row, the cell's result step, the ticket store or storage cannot be reached before the
 *   vendor answered; the job fails and its tasks job reads it as a send with no answer.
 */
export async function runProviderSync(job: Job<ProviderSyncJobData>, deps: ProviderSyncDeps = liveDeps()): Promise<SyncOutcome> {
  const data = job.data;
  const { taskId, cell } = data;
  // A delivery after the vendor answered, or after the task was settled, has nothing left to send.
  const row = await taskService.getByIdInternal(taskId);
  if (row !== null && settledAtOf(row.result)) return { state: "answered" };
  const step = cell === undefined ? undefined : await cellStep(taskId, cell.index);
  if (cell !== undefined && step === undefined) throw new Error(`task ${taskId} has no result step ${cell.index}`);
  const answered = step === undefined ? row !== null && runDoneOf(row.result) !== null : cellAnswered(step);
  if (answered) return { state: "answered" };
  // A handover an earlier delivery left (inner#2287): settled, it is answered; dropped, the send below goes again.
  const cellPending = step === undefined ? undefined : (step.output as { pendingRun?: PendingRun }).pendingRun;
  if (step !== undefined && cellPending !== undefined) {
    const task = data.task as unknown as TaskJobData;
    const settled = await settleCellPending({
      runEnd: runContextOf(task, getStreamRedis()),
      taskType: task.taskType,
      deadlineAt: data.deadlineAt,
      waiter: { queue: "tasks", jobId: data.parentJobId },
      step,
      pending: cellPending,
      countSyncResend: false,
    });
    if (settled !== "resend") return { state: "answered" };
  }
  const pending = step !== undefined || row === null ? null : pendingRunOf(row.result);
  if (pending !== null) {
    const task = data.task as unknown as TaskJobData;
    const settled = await settlePendingRun({
      runEnd: runContextOf(task, getStreamRedis()),
      taskType: task.taskType,
      deadlineAt: data.deadlineAt,
      waiter: { queue: "tasks", jobId: data.parentJobId },
      pending,
      countSyncResend: false,
    });
    if (settled !== "resend") return { state: "answered" };
  }
  const tickets = step === undefined ? deps.tickets : deps.stepTickets(taskId, step.id);
  const sending: ProviderSyncDeps = { ...deps, tickets };
  const held = await tickets.getProviderTicket(taskId);
  const ticket = held.ticket;
  if (ticket === null || (ticket as { version: number }).version !== data.version) {
    return { state: "unanswered", message: `the task holds no ticket of version ${data.version} to send`, costs: [] };
  }
  const run: SyncRun = {
    taskId,
    studioId: data.studioId,
    cloneOwner: data.cloneOwner,
    deadlineAt: data.deadlineAt,
    lastAttempt: data.lastAttempt,
    outputCount: data.outputCount,
  };
  let answer;
  try {
    const keys = await deps.keysOf(data.keyId);
    if (keys !== undefined) run.keys = keys;
    answer = await sendSyncStep(run, sending, ticket);
  } catch (error) {
    const { level, ...why } = gradeFailure(error);
    const outcome = thrownOutcome(error, why.cause);
    // The tasks job reads back only the outcome's state and upstream; why the send ended is told here.
    if (outcome.state !== "deadline") logger[level]({ err: error, ...why, taskId, model: data.model }, `provider_sync_send_${outcome.state}`);
    return outcome;
  }
  if (answer.state === "send" || answer.state === "running") return { state: "answer", answer };
  await absorb(run, deps, answer);
  if (answer.state === "failed") {
    // As a run that fails in place: the mark comes off before the failure is told.
    await tickets.clearSending(taskId);
    const failed = new MediaRunFailed(answer.reason, answer.costs, data.displayName);
    // The tasks job reads back only the message; provider's reason (each upstream's refusal) is told here.
    const { level, ...why } = gradeFailure(answer.reason);
    logger[level]({ err: answer.reason, ...why, taskId, model: data.model }, "provider_sync_run_failed");
    const keyFailure = accountKeyFailureIn(answer.reason);
    return { state: "failed", message: failed.message, costs: answer.costs, ...(why.cause !== undefined && { cause: why.cause }), ...(keyFailure !== undefined && { keyFailure }) };
  }
  const task = data.task as unknown as TaskJobData;
  const runEnd = runContextOf(task, getStreamRedis());
  const tool = miniToolRunOf(runEnd.toolId, runEnd.params)?.outputs;
  const outputCount = tool?.length ?? data.outputCount ?? 1;
  const produce = produced(taskId, data.model, doneOf(run, answer), { keyId: data.keyId, llmKeyId: data.llmKeyId, ...(step !== undefined && { cell: step.position }) }, data.feature, outputCount, tool);
  const waiter = { queue: "tasks" as const, jobId: data.parentJobId };
  if (step !== undefined) {
    await handOverCell({ runEnd, taskType: task.taskType, deadlineAt: data.deadlineAt, step, fact: produce.fact!, waiter });
    return { state: "answered" };
  }
  // A settled failure is on the row either way; the tasks job's re-entry replays its closing effects.
  if ((await endOnOutputMismatch(runEnd, produce.result)) !== null) return { state: "answered" };
  await handOverReturned({
    runEnd,
    taskType: task.taskType,
    deadlineAt: data.deadlineAt,
    fact: produce.fact!,
    waiter,
  });
  return { state: "answered" };
}
