// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { DelayedError, type Job } from "bullmq";
import { getStreamRedis, getWorkerConfig, logger } from "@breatic/core";
import { failureOutcome, gradeFailure, keyOwnerOf, miniToolAnalysisService, type MiniToolAnalysisJob } from "@breatic/domain";
import { accountKeyFailureIn } from "@breatic/provider";
import { DeadlinePassed } from "@breatic/shared";
import type { MiniToolAnalysisResult } from "@breatic/shared/mini-tools";
import { isTerminalAttempt, verifyJobLockOwnership } from "@worker/handlers/dispatch.js";
import { taskDeadline } from "@worker/handlers/task-deadline.js";
import { settlesNow } from "@worker/handlers/understand-failure.js";
import { finishMiniToolAnalysisAndNotify } from "@worker/handlers/mini-tool/analysis-completion.js";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { passRunningGate } from "@worker/handlers/running-gate.js";
import { TrackedMaskFailed, trackedMaskFailure } from "@worker/handlers/mini-tool/model-steps.js";
import { abandonUnresolvedModelSteps } from "@worker/handlers/mini-tool/run-end.js";

/** The original analysis computation is selected after loading its SQL identity. */
export type MiniToolAnalysisExecutor = (execution: miniToolAnalysisService.MiniToolAnalysisExecution, deadlineAt: number) => Promise<MiniToolAnalysisResult>;

/**
 * What an analysis that failed outside its steps stores (execution design §12.3): no step; a key failure keysById threw at
 * pickup keeps its code with the key's stored text, a passed deadline is `expired`, anything else `analysis_failed` with the
 * `tool_failed` task row code.
 * @param error - What the computation threw.
 * @param keyId - The analysis's key row, whose owner a key failure names.
 * @returns The stored error.
 * @throws {Error} When the key row's owner cannot be read.
 */
async function entryFailure(error: unknown, keyId: string | null): Promise<{ code: string; message: string }> {
  if (error instanceof DeadlinePassed) return { code: "expired", message: "expired" };
  if (accountKeyFailureIn(error) === undefined) return { code: "analysis_failed", message: "tool_failed" };
  const { code, message } = trackedMaskFailure("track", error, await keyOwnerOf(keyId));
  return { code, message };
}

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
    // Why the analysis ends, for the model steps it abandons: its deadline, or anything else; null when this pickup ends
    // nothing (a replay of an ended analysis).
    let endReason: "deadline" | "failed" | null = null;
    if (record.status === "completed" || record.status === "failed") {
      completion = record.result !== null
        ? { kind: "result", result: record.result }
        : { kind: "error", error: record.error };
    } else {
      // Its budget counts from the start the gate gave it, not from acceptance.
      const deadlineAt = await taskDeadline(context.taskId, gate.outcome === "started" ? gate.started : new Date(record.acceptedAt));
      endReason = "failed";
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
        // A tracking step that failed for good is stored with its code, task row code and step, with no other attempt (§12.3).
        const error = thrown instanceof TrackedMaskFailed ? thrown
          : thrown instanceof DeadlinePassed || failureOutcome(deadlineAt) === "expired" ? new DeadlinePassed() : thrown;
        if (!(error instanceof TrackedMaskFailed) && !isTerminalAttempt(job) && !settlesNow(error, false)) throw error;
        const { level, ...why } = gradeFailure(error);
        logger[level]({ err: thrown, ...why, ctx }, "mini_tool_analysis_computation_failed");
        if (error instanceof DeadlinePassed) endReason = "deadline";
        // Every writer of analysis_failed stores the tool_failed task row code; the thrown text only goes to the log.
        const stored = error instanceof TrackedMaskFailed ? { ...error.failure } : await entryFailure(error, context.keyId ?? null);
        completion = { kind: "error", error: stored };
        marker = { failed: true, reason: stored.code };
      }
    }
    ctx = { ...ctx, phase: "completion" };
    if (!await verifyJobLockOwnership(job, token, getWorkerConfig().lock_duration_ms)) {
      logger.warn({ ctx }, "mini_tool_analysis_lock_lost");
      return { discarded: true };
    }
    // The analysis ends here: every model step still unresolved is abandoned before its final state is written (§11.4), and
    // only by the pickup that still holds the job.
    if (endReason !== null) await abandonUnresolvedModelSteps(context.taskId, endReason);
    await finishMiniToolAnalysisAndNotify(context.taskId, completion, getStreamRedis());
    return marker;
  } catch (err) {
    if (!(err instanceof StillRunning) && !(err instanceof DelayedError)) {
      const { level, ...why } = gradeFailure(err);
      logger[level]({ err, ...why, ctx }, "mini_tool_analysis_pickup_failed");
    }
    throw err;
  }
}
