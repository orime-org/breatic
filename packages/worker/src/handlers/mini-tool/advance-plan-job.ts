// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { env, getWorkerConfig, logger, reportGraceMs } from "@breatic/core";
import {
  assertBeforeDeadline, DeadlinePassed, DEFAULT_TIMEOUT_MS, untilDeadline,
  miniToolPlanJobRequestSchema, readMiniToolPlanJob, submitMiniToolPlanJob,
  type MiniToolPlanJobReport, type MiniToolPlanJobRequest,
} from "@breatic/shared";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";

/** A terminal report retains the successful indexed subset even when computation failed. */
export type EndedMiniToolPlanJob = Extract<MiniToolPlanJobReport, { state: "done" | "failed" }>;
/** A job, attempt or step that is left for the pass of a pickup that may open new work (frames-split §7.19). */
export interface Unopened { unopened: true }
/** The one value of `Unopened`. */
export const UNOPENED: Unopened = Object.freeze({ unopened: true });

/**
 * Who a planned job's completion message wakes, and how long ingest keeps it.
 * @param queue - The waiting job's queue: `tasks` for a run or an analysis, the video-presentation queue for a preparation.
 * @param jobId - The waiting job's id: the run's or analysis's task id, or the preparation's jobId.
 * @returns The request's waiter and retention.
 * @throws {never} Never.
 */
export function planCompletion(queue: string, jobId: string): Pick<MiniToolPlanJobRequest, "waiter" | "retentionMs"> {
  return { waiter: { queue, jobId }, retentionMs: getWorkerConfig().completion_retention_ms };
}

/**
 * The end of a planned job's reporting window: its deadline plus `report_grace_ms`, the last instant a job ingest still
 * holds can be read; a job it does not hold by then was never submitted.
 * @param deadlineAt - The job's deadline.
 * @returns The window's end, in epoch ms.
 * @throws {never} Never.
 */
export function planReportingEnd(deadlineAt: number): number {
  return deadlineAt + reportGraceMs();
}

/**
 * The bound of a read of what already exists (a job's report, a registered result): the reporting
 * window or the transport's own bound, whichever ends later. Reading what is stored starts no new work, so a read started
 * just before the window ends is never cut at it; whether a job still running then has expired is the caller's check after
 * the read.
 * @param deadlineAt - The task deadline.
 * @param now - The clock now, in epoch ms.
 * @returns The read's absolute deadline, in epoch ms.
 * @throws {never} Never.
 */
export function planReadUntil(deadlineAt: number, now: number = Date.now()): number {
  return Math.max(planReportingEnd(deadlineAt), now + DEFAULT_TIMEOUT_MS);
}

/**
 * Log a read or submission that still failed after the transport's three sends, or was refused, and fail the job.
 * @param error - The original transport or contract failure.
 * @param request - The persisted identity used by that call.
 * @param phase - Whether this was a read or a new submission.
 * @throws {DeadlinePassed} When the call was cut at the job's deadline.
 * @throws {ContainerJobFailed} Otherwise, as an internal failure the task settles at once.
 */
function failPlanCall(error: unknown, request: MiniToolPlanJobRequest, phase: "read" | "submit"): never {
  logger.error({ err: error, ctx: { jobId: request.jobId, containerClass: request.containerClass, phase } }, "mini_tool_plan_request_failed");
  // A call cut at the job's own deadline is the job running out of time.
  if (error instanceof DeadlinePassed) throw error;
  throw new ContainerJobFailed("internal");
}

/**
 * Advance one already persisted media job without changing its original identity.
 * @param request - The complete request frozen together with its expense before external IO.
 * @returns The validated terminal report, including actual usage and any failed output subset.
 * @throws {StillRunning} When the original job is still running, until its final check.
 * @throws {DeadlinePassed} When no new submission or further wait fits its original budget.
 * @throws {ContainerJobFailed} When a read or submission failed after the transport's three sends or was refused.
 * @throws {Error} When the request is invalid.
 */
export async function advanceMiniToolPlanJob(request: MiniToolPlanJobRequest): Promise<EndedMiniToolPlanJob>;
/**
 * Advance one already persisted media job; a job ingest holds no record of is submitted only when opening is allowed.
 * @param request - The complete request frozen together with its expense before external IO.
 * @param open - Whether a job ingest holds no record of may be submitted now.
 * @returns The validated terminal report, or `UNOPENED` when the job is not at ingest and may not be submitted.
 * @throws {StillRunning} When the original job is still running, until its final check.
 * @throws {DeadlinePassed} When no new submission or further wait fits its original budget.
 * @throws {ContainerJobFailed} When a read or submission failed after the transport's three sends or was refused.
 * @throws {Error} When the request is invalid.
 */
export async function advanceMiniToolPlanJob(request: MiniToolPlanJobRequest, open: boolean): Promise<EndedMiniToolPlanJob | Unopened>;
/**
 * The implementation of both forms.
 * @param request - The complete request frozen together with its expense before external IO.
 * @param open - Whether a job ingest holds no record of may be submitted now.
 * @returns The validated terminal report, or `UNOPENED`.
 * @throws {StillRunning} When the original job is still running, until its final check.
 * @throws {DeadlinePassed} When no new submission or further wait fits its original budget.
 * @throws {ContainerJobFailed} When a read or submission failed after the transport's three sends or was refused.
 * @throws {Error} When the request is invalid.
 */
export async function advanceMiniToolPlanJob(request: MiniToolPlanJobRequest, open = true): Promise<EndedMiniToolPlanJob | Unopened> {
  const job = miniToolPlanJobRequestSchema.parse(request);
  const reportingEnd = planReportingEnd(job.deadlineAt);
  let report: MiniToolPlanJobReport | null;
  try {
    report = await readMiniToolPlanJob(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, job, untilDeadline(planReadUntil(job.deadlineAt)));
  } catch (error) {
    failPlanCall(error, job, "read");
  }
  if (report === null) {
    if (!open) return UNOPENED;
    // An absent answer can arrive after the GET's start time; the report window
    // never authorizes starting work after its original computation deadline.
    const submissionBound = untilDeadline(job.deadlineAt);
    try {
      report = await submitMiniToolPlanJob(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, job, submissionBound);
    } catch (error) {
      failPlanCall(error, job, "submit");
    }
  }
  if (report.state === "done" || report.state === "failed") return report;
  // The job's completion message promotes this pickup; without one it comes back at the final check, then rechecks
  // until the reporting window ends.
  assertBeforeDeadline(reportingEnd);
  throw new StillRunning(resumeAtFor(reportingEnd, Date.now()));
}
