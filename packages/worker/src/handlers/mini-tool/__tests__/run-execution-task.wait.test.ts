// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A planned run waiting on a running sub-job sleeps until its final check and is promoted by the sub-job's completion
 * message (inner#2072 design 4.14); a read or submission of a sub-job that fails settles the run failed at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolExecutionJob } from "@breatic/domain";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { runMiniToolExecutionTask } from "../run-execution-task.js";

const h = vi.hoisted(() => ({ gate: vi.fn(), start: vi.fn(), deadline: vi.fn(), delay: vi.fn(), finish: vi.fn(), run: vi.fn(), resumeAtFor: vi.fn(), abandon: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: h.logger as unknown as typeof actual.logger, getStreamRedis: () => ({}) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, runningSlotService: { ...actual.runningSlotService, startWithinLimit: h.gate },
    miniToolExecutionService: { ...actual.miniToolExecutionService, startMiniToolExecution: h.start } };
});
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.deadline }));
vi.mock("@worker/handlers/final-check.js", () => ({ resumeAtFor: h.resumeAtFor }));
vi.mock("@worker/handlers/mini-tool/run-video-tool.js", async (original) => ({ ...await original<Record<string, unknown>>(), runMiniToolVideoTool: h.run }));
vi.mock("@worker/handlers/mini-tool/run-end.js", () => ({ abandonUnresolvedModelSteps: h.abandon }));
vi.mock("@worker/handlers/mini-tool/execution-completion.js", () => ({ finishMiniToolExecutionAndNotify: h.finish }));
vi.mock("@worker/handlers/dispatch.js", () => ({ isTerminalAttempt: () => false, verifyJobLockOwnership: async () => true }));

const TASK = "50000000-0000-4000-8000-000000000001";
const STARTED = new Date("2026-11-22T01:00:00.000Z");
const FINAL_CHECK = 1_900_000_000_000;

/**
 * A queue delivery of the accepted run.
 * @returns The job.
 */
function job(): Job<MiniToolExecutionJob> {
  return { id: "queue-job", data: { taskId: TASK, source: "mini_tool", executionKind: "planned" }, attemptsMade: 0, stalledCounter: 0,
    moveToDelayed: h.delay } as unknown as Job<MiniToolExecutionJob>;
}

let deadlineAt = 0;
beforeEach(() => {
  vi.resetAllMocks();
  deadlineAt = Date.now() + 3_600_000;
  const outputs = [{ outputIndex: 0, nodeId: "40000000-0000-4000-8000-000000000001", result: null }];
  h.gate.mockResolvedValue({ outcome: "started", started: STARTED, publishFailures: [] });
  h.start.mockResolvedValue({ task: { userId: "u", createdAt: STARTED, startedAt: STARTED },
    execution: { projectId: "p", spaceId: "s", planFingerprint: "f".repeat(64), outputs },
    record: { status: "running", resultVersion: 0, outputs } });
  h.deadline.mockResolvedValue(deadlineAt);
  h.resumeAtFor.mockReturnValue(FINAL_CHECK);
  h.finish.mockImplementation(async (_id: string, completion: { error: unknown }) => ({ record: { status: completion.error === null ? "completed" : "failed" } }));
});
afterEach(() => vi.restoreAllMocks());

describe("a planned run waits for its sub-jobs' completion messages", () => {
  it("sleeps to the final check before the reporting window ends while a sub-job runs", async () => {
    h.run.mockResolvedValue({ results: new Map(), waiting: true });
    await expect(runMiniToolExecutionTask(job(), "token")).rejects.toBeInstanceOf(DelayedError);
    expect(h.resumeAtFor).toHaveBeenCalledWith(planReportingEnd(deadlineAt), expect.any(Number));
    expect(h.delay).toHaveBeenCalledExactlyOnceWith(FINAL_CHECK, "token");
  });

  // inner#2048 (ingest completion design 4.15 "一次取件睡到哪"): a model step still running at the upstream asks again
  // after `poll_interval` (or when the upstream said); the pickup carries that time and the run sleeps only until then.
  it("sleeps only until a model step's upstream wait when the pickup carries one, never on to the final check", async () => {
    const askAgainAt = Date.now() + 3000;
    h.run.mockResolvedValue({ results: new Map(), waiting: true, resumeAt: askAgainAt });
    await expect(runMiniToolExecutionTask(job(), "token")).rejects.toBeInstanceOf(DelayedError);
    expect(h.delay).toHaveBeenCalledExactlyOnceWith(askAgainAt, "token");
  });

  it("settles the run failed at once when a sub-job's read or submission fails, without a queue retry", async () => {
    h.run.mockRejectedValue(new ContainerJobFailed("internal"));
    expect(await runMiniToolExecutionTask(job(), "token")).toEqual({ runId: TASK, status: "failed" });
    expect(h.finish).toHaveBeenCalledWith(TASK, expect.objectContaining({ error: { code: "internal" } }), expect.anything());
    // Every model step still unresolved is abandoned as failed before the run's final state is written (§11.4).
    expect(h.abandon).toHaveBeenCalledExactlyOnceWith(TASK, "failed");
    expect(h.delay).not.toHaveBeenCalled();
  });
});
