// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's run (inner#2193, design 4.5 to 4.7): every generation step of the placed group, asked for at once.
 * A step whose request takes another step's result (`{ $fromNode }`) waits on that step's task (`tasks.waits_on`),
 * holds nothing and has no job; its node row waits (`waiting_since`). Whether a step it waits on has ended is read only
 * from that step's node row: `done` with its result, or `failed` / `expired` as no result. A row only moves from
 * `running` to an end, so once every upstream row has ended it stays so, and the step is released by adding a job with
 * a fixed id: the first add counts and every later one is the same release. Taken, the step is decided again under its
 * row's lock: failed with `upstream_failed`, or filled in and admitted as a single run is (Airflow's trigger rules on
 * upstream states, Argo's and Luigi's run-when-dependencies-complete).
 */

import { randomUUID } from "node:crypto";
import {
  generationAdmissionRepo,
  ForbiddenError,
  currentConsent,
  requestInMainlandChina,
  NotFoundError,
  getNodeTaskConfig,
  getWorkerConfig,
  projectAuthService,
  withActorAdmission,
} from "@breatic/core";
import {
  canEditContent,
  canvasSpaceDocName,
  fromNodeIdsOf,
  isFromNode,
  mapParamValues,
  t,
  type CanvasRunCreateInput,
} from "@breatic/shared";
import * as taskRepo from "@domain/task/task.repo.js";
import * as nodeTaskRepo from "@domain/node-task/node-task.repo.js";
import * as nodeTaskService from "@domain/node-task/node-task.service.js";
import { failTask } from "@domain/task/running-slot.service.js";
import { publishCountsKeepingFailures } from "@domain/task/generation-rows.js";
import { admitGenerationRun, refusedAfterError } from "@domain/task/generation-admission.service.js";
import type { AdmissionRefusal } from "@domain/task/admission-refusal.js";
import { failureLines, type LogLine } from "@domain/log-line.js";
import { RUN_STEP_JOB, runStepJobId, tasksQueue } from "@domain/task/tasks-queue.js";
import type { NodeTaskCounts, UpstreamEnd } from "@domain/node-task/node-task.repo.js";

/** What asking for a run came to. */
export interface StartedRun {
  /** Each step's node and the task it runs as, in the order asked. */
  steps: Array<{ node_id: string; task_id: string }>;
  /** The steps with no upstream that were refused, each ended on its node, for the caller to log. */
  refused: Array<{ taskId: string; refusal: AdmissionRefusal }>;
  /** A line for each thing that did not go out (node counts, job ids, releases), for the caller to log. */
  failures: LogLine[];
}

/**
 * Start a proposal card's run: every step's task row (pending; what it waits on; its params with placeholders kept)
 * and node row (running; waiting when the step waits) in one transaction, then each step that waits on nothing is
 * admitted as a single run is. A refused step ends on its node and the run goes on; the steps waiting on it end with
 * `upstream_failed` once released.
 * @param input - The run.
 * @param input.userId - Who runs it.
 * @param input.accessVersion - The access epoch of the request.
 * @param input.run - The run as the browser sent it, already checked by `canvasRunCreateSchema`.
 * @returns Each step's task, the refusals and what did not go out.
 * @throws {NotFoundError} When the user has no role on the Project.
 * @throws {ForbiddenError} When the user may not edit it.
 * @throws {AccountAccessError} When the account is frozen or the session ended.
 */
export async function startRun(input: { userId: string; accessVersion: number; run: CanvasRunCreateInput }): Promise<StartedRun> {
  const { userId, run } = input;
  const role = await projectAuthService.loadProjectRole(userId, run.project_id);
  if (role === null) throw new NotFoundError(t("server.error.not_found"));
  if (!canEditContent(role)) throw new ForbiddenError(t("server.error.forbidden"));
  const taskOf = new Map(run.steps.map((step) => [step.node_id, randomUUID()] as const));
  const budgetMs = getNodeTaskConfig().default_budget_ms;
  const opened = await withActorAdmission(userId, async (tx, identity) => {
    await generationAdmissionRepo.assertOpen(tx);
    const rows: Array<{ nodeId: string; counts: NodeTaskCounts }> = [];
    for (const step of run.steps) {
      const { request } = step;
      const taskId = taskOf.get(step.node_id) as string;
      const waitsOn = fromNodeIdsOf(request.params).map((nodeId) => taskOf.get(nodeId) as string);
      await taskRepo.createTask({
        id: taskId,
        userId,
        admittedAccessVersion: identity.accessVersion,
        projectId: run.project_id,
        spaceId: run.space_id,
        taskType: request.task_type,
        mode: request.mode,
        // The route asked for, the result count and the press's analytics consent and region ride in the params until
        // admission settles them: a step released later is admitted in the worker, outside this request.
        params: {
          ...request.params,
          ...(request.route === undefined ? {} : { route: request.route }),
          ...(request.output_count === undefined ? {} : { output_count: request.output_count }),
          analyticsConsent: currentConsent(),
          pressedInMainland: requestInMainlandChina(),
        },
        model: request.model,
        source: request.source,
        waitsOn,
      }, tx);
      const row = await nodeTaskService.open({
        projectId: run.project_id, spaceId: run.space_id, nodeId: step.node_id, kind: "generation", action: "generate",
        startedByUserId: userId, budgetMs, label: request.model ?? request.task_type, taskId,
      }, tx);
      if (waitsOn.length > 0) await nodeTaskRepo.markWaiting(taskId, tx);
      rows.push({ nodeId: step.node_id, counts: waitsOn.length > 0 ? await nodeTaskRepo.countsFor(run.project_id, step.node_id, tx) : row.counts });
    }
    return rows;
  }, input.accessVersion);
  const unpublished: unknown[] = [];
  for (const row of opened) await publishCountsKeepingFailures(canvasSpaceDocName(run.project_id, run.space_id), row.nodeId, row.counts, unpublished);
  const failures = failureLines("node_task_counts_publish_failed", unpublished);
  const refused: StartedRun["refused"] = [];
  for (const step of run.steps) {
    if (fromNodeIdsOf(step.request.params).length > 0) continue;
    const taskId = taskOf.get(step.node_id) as string;
    // Only this run admits a step that waits on nothing, so a failure here is this run's to end.
    const admitted = await admitGenerationRun({ taskId, released: false }).catch((err: unknown) => refusedAfterError(taskId, err));
    failures.push(...admitted.failures);
    if (admitted.outcome === "refused") {
      refused.push({ taskId, refusal: admitted.refusal });
      failures.push(...await releaseAfterEnd(taskId));
    }
  }
  return { steps: run.steps.map((step) => ({ node_id: step.node_id, task_id: taskOf.get(step.node_id) as string })), refused, failures };
}

/**
 * Whether every upstream step has ended on its node: a row for each, none running.
 * @param waitsOn - The upstream steps' tasks.
 * @param ends - Their node rows.
 * @returns Whether all have ended.
 */
function allEnded(waitsOn: readonly string[], ends: readonly UpstreamEnd[]): boolean {
  return waitsOn.every((id) => ends.some((end) => end.taskId === id)) && ends.every((end) => end.status !== "running");
}

/**
 * Release a step: add its job under its fixed id. A job that id already names is left as it is.
 * @param taskId - The step's task.
 * @throws {Error} When the queue cannot be reached.
 */
async function release(taskId: string): Promise<void> {
  await tasksQueue().add(RUN_STEP_JOB, { taskId }, {
    jobId: runStepJobId(taskId),
    attempts: getWorkerConfig().job_attempts,
    backoff: { type: "jitter" },
    // Gone once done or dead, so the sweep can release a step again whose take failed for good.
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/**
 * Release the steps waiting on a step this run's own code just ended (a refusal, upstream_failed): no worker settle
 * follows such an end, and the sweep would leave each later step of the chain a minute behind.
 * @param taskId - The step that ended.
 * @returns What did not go out, for the caller to log; the sweep releases those steps instead.
 * @throws {never} Never.
 */
export async function releaseAfterEnd(taskId: string): Promise<LogLine[]> {
  try {
    await releaseDependentsOf(taskId);
    return [];
  } catch (error) {
    return failureLines("run_step_release_failed", [error]);
  }
}

/**
 * Release the steps waiting on a task whose every upstream step has now ended: the fast path, run once that task's
 * node rows ended, settled by the worker or ended by this run's own code.
 * @param taskId - The task that just ended.
 * @returns How many steps it released.
 * @throws {Error} When reading the steps or releasing one fails.
 */
export async function releaseDependentsOf(taskId: string): Promise<number> {
  let released = 0;
  for (const waiting of await taskRepo.listWaitingOn(taskId)) {
    if (!allEnded(waiting.waitsOn, await nodeTaskRepo.upstreamEnds(waiting.waitsOn))) continue;
    await release(waiting.id);
    released += 1;
  }
  return released;
}

/**
 * Release every waiting step whose upstream steps have all ended, however they ended: the sweep that catches the ends
 * the worker does not settle (a cancel, the expiry harvest, a cleanup, a freeze) and two upstream steps ending at once.
 * @returns How many steps it released.
 * @throws {Error} When reading the steps or releasing one fails.
 */
export async function sweepRunSteps(): Promise<number> {
  const ids = await taskRepo.listReleasableRunSteps(getNodeTaskConfig().run_step_sweep_batch_size);
  for (const id of ids) await release(id);
  return ids.length;
}

/**
 * Replace each placeholder in a step's params with the result of the step it names.
 * @param params - The step's params.
 * @param results - Each upstream node's result.
 * @returns The params filled in, or null when a placeholder names a node with no result.
 */
function fill(params: Record<string, unknown>, results: ReadonlyMap<string, string>): Record<string, unknown> | null {
  let missing = false;
  /**
   * One value, filled in.
   * @param value - A param's value or an item of a list param.
   * @returns It, its placeholder replaced.
   */
  const one = (value: unknown): unknown => {
    if (!isFromNode(value)) return value;
    const result = results.get(value.$fromNode);
    if (result === undefined) missing = true;
    return result;
  };
  const filled = mapParamValues(params, one);
  return missing ? null : filled;
}

/**
 * What taking a released step came to; `failures` holds what did not go out, for the caller to log, and `refusal` why
 * its admission refused it, for the caller to log and, for full storage, to tell that Studio's admin.
 */
export type TakenRunStep = { outcome: "admitted" | "failed" | "nothing"; failures: LogLine[]; refusal?: AdmissionRefusal };

/**
 * Take a released step: nothing when it was admitted or ended already, or still has an upstream step running;
 * `upstream_failed` when an upstream step ended without a result; otherwise its placeholders are filled with the
 * upstream results and it is admitted as a single run is, or ends with the cause that refused it.
 * @param taskId - The step's task.
 * @returns What it came to.
 * @throws {Error} When reading or ending it fails.
 */
export async function takeRunStep(taskId: string): Promise<TakenRunStep> {
  const step = await taskRepo.readRunStep(taskId);
  if (step === null || step.task.status !== "pending" || step.waitsOn.length === 0) return { outcome: "nothing", failures: [] };
  const ends = await nodeTaskRepo.upstreamEnds(step.waitsOn);
  if (!allEnded(step.waitsOn, ends)) return { outcome: "nothing", failures: [] };
  const results = new Map(ends.flatMap((end) => (end.status === "done" && end.content !== null && end.nodeId !== null ? [[end.nodeId, end.content] as const] : [])));
  const filled = ends.every((end) => end.status === "done") ? fill(step.task.params, results) : null;
  if (filled === null) {
    // An upstream step that ended without a result decides it, and keeps deciding it: no row moves back to running.
    const ended = await failTask(taskId, "upstream_failed");
    return taken(taskId, ended.failed ? "failed" : "nothing", failureLines("node_task_counts_publish_failed", ended.publishFailures));
  }
  const admitted = await admitGenerationRun({ taskId, params: filled, released: true });
  const outcome = admitted.outcome === "admitted" ? "admitted" : admitted.outcome === "refused" ? "failed" : "nothing";
  const result = await taken(taskId, outcome, admitted.failures);
  return admitted.outcome === "refused" ? { ...result, refusal: admitted.refusal } : result;
}

/**
 * What taking a step came to, after releasing the steps waiting on it when taking it ended it.
 * @param taskId - The step.
 * @param outcome - What taking it came to.
 * @param failures - What did not go out so far.
 * @returns The outcome, with every failure.
 * @throws {never} Never.
 */
async function taken(taskId: string, outcome: TakenRunStep["outcome"], failures: LogLine[]): Promise<TakenRunStep> {
  const all = outcome === "failed" ? [...failures, ...await releaseAfterEnd(taskId)] : failures;
  return { outcome, failures: all };
}
