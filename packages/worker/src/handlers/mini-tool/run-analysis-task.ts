// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { DelayedError, type Job } from "bullmq";
import { getStreamRedis, getWorkerConfig, logger } from "@breatic/core";
import { failureOutcome, miniToolAnalysisService, type MiniToolAnalysisJob } from "@breatic/domain";
import { DeadlinePassed, redactErrorText } from "@breatic/shared";
import type { MiniToolAnalysisResult } from "@breatic/shared/mini-tools";
import { isTerminalAttempt, verifyJobLockOwnership } from "@worker/handlers/dispatch.js";
import { taskDeadline } from "@worker/handlers/task-deadline.js";
import { settlesNow } from "@worker/handlers/understand-failure.js";
import { finishMiniToolAnalysisAndNotify } from "@worker/handlers/mini-tool/analysis-completion.js";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { passRunningGate } from "@worker/handlers/running-gate.js";

/** The original analysis computation is selected after loading its SQL identity. */
export type MiniToolAnalysisExecutor = (execution: miniToolAnalysisService.MiniToolAnalysisExecution, deadlineAt: number) => Promise<MiniToolAnalysisResult>;

/**
 * Execute one analysis pickup through the existing task lifecycle and completion owner.
 * @param job - The queue delivery of the original accepted analysis.
 * @param token - This pickup's existing BullMQ ownership token.
 * @param execute - The kind-specific executor consuming SQL-owned inputs.
 * @returns The current computation outcome or lost-ownership marker.
 * @throws {Error} When waiting, retry or infrastructure recovery belongs to the queue.
 */
export async function runMiniToolAnalysisTask(
  job: Job<MiniToolAnalysisJob>, token: string | undefined, execute: MiniToolAnalysisExecutor,
): Promise<Record<string, unknown>> {
  let ctx: Record<string, unknown> = { taskId: job.data.taskId, jobId: job.id, phase: "entry" };
  try {
    // An analysis first passes the running-task gate (inner#1968 design 3.9); one it finds ended is read as it stands.
    const gate = await passRunningGate(job, token, job.data.taskId);
    const execution = await miniToolAnalysisService.startMiniToolAnalysisExecution(job.data.taskId, job.id ?? job.data.taskId);
    const { record, context } = execution;
    ctx = { ...context, jobId: job.id, phase: "computation" };
    // A detection cancelled while it waited for a running slot ended there; its delayed job only finds it.
    if (record.status === "cancelled") return { analysisRunId: record.analysisRunId, status: record.status };
    let completion: miniToolAnalysisService.MiniToolAnalysisCompletion;
    let marker: Record<string, unknown> = { analysisRunId: record.analysisRunId, status: record.status };
    if (record.status === "completed" || record.status === "failed") {
      completion = record.result !== null
        ? { kind: "result", result: record.result }
        : { kind: "error", error: record.error };
    } else {
      // Its budget counts from the start the gate gave it, not from acceptance.
      const deadlineAt = await taskDeadline(context.taskId, gate.outcome === "started" ? gate.started : new Date(record.acceptedAt));
      try {
        completion = { kind: "result", result: await execute(execution, deadlineAt) };
        marker = { analysisRunId: record.analysisRunId, status: "completed" };
      } catch (thrown) {
        // A step still running once the reporting window has closed is never waited for again: the analysis ends with its timeout code.
        if (thrown instanceof StillRunning && Date.now() < planReportingEnd(deadlineAt)) {
          if (token === undefined) throw thrown;
          await job.moveToDelayed(thrown.resumeAt, token);
          throw new DelayedError();
        }
        const error = thrown instanceof DeadlinePassed || failureOutcome(deadlineAt) === "expired" ? new DeadlinePassed() : thrown;
        if (!isTerminalAttempt(job) && !settlesNow(error, false)) throw error;
        logger.error({ err: thrown, ctx }, "mini_tool_analysis_computation_failed");
        const code = error instanceof DeadlinePassed ? "expired" : "analysis_failed";
        // Redacted while it is still an error: a query's parameters cannot be found once it is text (inner#2244).
        completion = { kind: "error", error: { code, message: redactErrorText(error) } };
        marker = { failed: true, reason: code };
      }
    }
    ctx = { ...ctx, phase: "completion" };
    if (!await verifyJobLockOwnership(job, token, getWorkerConfig().lock_duration_ms)) {
      logger.warn({ ctx }, "mini_tool_analysis_lock_lost");
      return { discarded: true };
    }
    await finishMiniToolAnalysisAndNotify(context.taskId, completion, getStreamRedis());
    return marker;
  } catch (err) {
    if (!(err instanceof StillRunning) && !(err instanceof DelayedError)) logger.error({ err, ctx }, "mini_tool_analysis_pickup_failed");
    throw err;
  }
}
