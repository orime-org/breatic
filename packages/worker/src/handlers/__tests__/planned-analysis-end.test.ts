// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Ending a planned run or a video analysis nobody will pick up again (inner#2048 execution design §12.3, §12.4 "运行终态入口";
 * execution design §11.4 run end; worker rule "Failed-job cleanup runs across processes"):
 *
 * - every entry that writes the end abandons the model steps still unresolved first (`abandonUnresolvedModelSteps`):
 *   `recoverPlannedRun` before a planned run's failed commit, the failed-job cleanup and the sweep before an analysis's;
 * - an analysis the failed-job cleanup or the sweep ends records `{ code: "analysis_failed", message: "tool_failed" }`; the
 *   queue's failure reason only goes to the log;
 * - the planned run sweep ends analyses as it ends runs, for tracked_mask and scene_cuts alike: a running analysis whose job
 *   has ended or is gone, after its unresolved SAM3 tickets are closed; a pending one that never waited for a running slot and
 *   is past the grace window, through `runningSlotService.failTask`, which releases its held credits.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Queue } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolExecutionCompletion } from "@breatic/domain";
import { MINI_TOOL_ANALYSIS_JOB } from "@breatic/shared/mini-tools";

const h = vi.hoisted(() => ({ read: vi.fn(), finishRun: vi.fn(), finishAnalysis: vi.fn(), register: vi.fn(), failTask: vi.fn(), runs: vi.fn(),
  analyses: vi.fn(), abandon: vi.fn(), stream: { stream: true },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: h.logger as unknown as typeof actual.logger, getStreamRedis: () => h.stream };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual,
    runningSlotService: { ...actual.runningSlotService, failTask: h.failTask },
    miniToolExecutionService: { ...actual.miniToolExecutionService, readMiniToolExecution: h.read, plannedRunsToSweep: h.runs },
    miniToolAnalysisService: { ...actual.miniToolAnalysisService, analysesToSweep: h.analyses } };
});
vi.mock("@worker/handlers/mini-tool/execution-completion.js", () => ({ finishMiniToolExecutionAndNotify: h.finishRun }));
vi.mock("@worker/handlers/mini-tool/analysis-completion.js", () => ({ finishMiniToolAnalysisAndNotify: h.finishAnalysis }));
vi.mock("@worker/handlers/mini-tool/run-video-tool.js", async (original) => ({ ...await original<Record<string, unknown>>(), registerReportedOutputs: h.register }));
vi.mock("@worker/handlers/mini-tool/run-end.js", () => ({ abandonUnresolvedModelSteps: h.abandon }));

import { cleanupFailedJobNodes } from "@worker/handlers/failed-job-cleanup.js";
import { recoverPlannedRun } from "@worker/handlers/mini-tool/recover-planned-run.js";
import { sweepPlannedRuns } from "@worker/handlers/planned-run-sweep.js";

const TASK = "50000000-0000-4000-8000-000000000011";
const ANALYSIS_FAILED = { kind: "error", error: { code: "analysis_failed", message: "tool_failed" } };
const RUNNING = ["c1000000-0000-4000-8000-000000000001", "c1000000-0000-4000-8000-000000000002", "c1000000-0000-4000-8000-000000000003"];
const PENDING = ["d1000000-0000-4000-8000-000000000001", "d1000000-0000-4000-8000-000000000002"];

/**
 * A queue whose jobs are in the given states; an id without one has no job.
 * @param states - Each job id's state.
 * @returns The queue.
 */
function queue(states: Record<string, string>): Pick<Queue, "getJob"> {
  return { getJob: vi.fn(async (id: string) => states[id] === undefined ? undefined : { getState: async () => states[id] }) } as unknown as Pick<Queue, "getJob">;
}

/**
 * Whether the first call of one mock came before the first call of another.
 * @param first - The earlier mock.
 * @param then - The later mock.
 * @returns Whether it did.
 */
function before(first: ReturnType<typeof vi.fn>, then: ReturnType<typeof vi.fn>): boolean {
  return first.mock.invocationCallOrder[0]! < then.mock.invocationCallOrder[0]!;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.abandon.mockResolvedValue(undefined);
  h.finishRun.mockResolvedValue({ record: { status: "failed" } });
  h.finishAnalysis.mockResolvedValue(undefined);
  h.failTask.mockResolvedValue({ failed: true, publishFailures: [] });
  h.runs.mockResolvedValue({ running: [], pending: [] });
  h.analyses.mockResolvedValue({ running: [], pending: [] });
});

describe("the failed-job cleanup of an analysis (execution design §12.3, §12.4)", () => {
  it("AE01 abandons the analysis's unresolved model steps, then ends it analysis_failed with the tool_failed sentence", async () => {
    const job = { name: MINI_TOOL_ANALYSIS_JOB, finishedOn: 1, data: { taskId: TASK, hostNodeId: "h", source: "mini_tool" } };
    await cleanupFailedJobNodes(h.stream as never, job as never, "job stalled more than allowable limit");
    expect(h.abandon).toHaveBeenCalledExactlyOnceWith(TASK, "failed");
    expect(h.finishAnalysis).toHaveBeenCalledExactlyOnceWith(TASK, ANALYSIS_FAILED, h.stream);
    expect(before(h.abandon, h.finishAnalysis)).toBe(true);
  });

  it("AE02 the queue's failure reason goes to the log, never to the analysis record", async () => {
    const job = { name: MINI_TOOL_ANALYSIS_JOB, finishedOn: 1, data: { taskId: TASK, hostNodeId: "h", source: "mini_tool" } };
    await cleanupFailedJobNodes(h.stream as never, job as never, "job stalled more than allowable limit");
    expect(JSON.stringify(h.finishAnalysis.mock.calls)).not.toContain("stalled");
    const logged = [...h.logger.error.mock.calls, ...h.logger.warn.mock.calls, ...h.logger.info.mock.calls];
    expect(JSON.stringify(logged)).toContain("job stalled more than allowable limit");
  });
});

describe("recovering a planned run closes its open model tickets first (execution design §12.4 运行终态入口)", () => {
  it("AE03 a running run before its commit point abandons its unresolved model steps, then commits failed internal", async () => {
    h.read.mockResolvedValue({ task: { id: TASK, status: "running", userId: "u" },
      execution: { planFingerprint: "f".repeat(64), outputs: [{ outputIndex: 0, nodeId: "n0" }] },
      record: { status: "running", resultVersion: 0, outputs: [{ outputIndex: 0, nodeId: "n0", result: null }] } });
    expect(await recoverPlannedRun(TASK)).toBe(true);
    expect(h.abandon).toHaveBeenCalledExactlyOnceWith(TASK, "failed");
    expect(before(h.abandon, h.finishRun)).toBe(true);
    expect((h.finishRun.mock.calls[0]![1] as MiniToolExecutionCompletion).error).toEqual({ code: "internal" });
  });

  it("AE04 a pending run never sent anything: it is failed through failTask with nothing abandoned", async () => {
    h.read.mockResolvedValue({ task: { id: TASK, status: "pending", userId: "u" }, execution: {}, record: { status: "pending", resultVersion: 0, outputs: [] } });
    await recoverPlannedRun(TASK);
    expect(h.failTask).toHaveBeenCalledExactlyOnceWith(TASK, "internal");
    expect(h.abandon).not.toHaveBeenCalled();
  });
});

describe("the planned run sweep ends lost analyses (execution design §12.4 运行终态入口; tracked_mask and scene_cuts)", () => {
  it("AE05 a running analysis whose job has ended or is gone: unresolved tickets closed, then ended analysis_failed / tool_failed", async () => {
    h.analyses.mockResolvedValue({ running: RUNNING, pending: [] });
    await sweepPlannedRuns(queue({ [RUNNING[0]!]: "failed", [RUNNING[2]!]: "active" }));
    expect(h.abandon.mock.calls).toEqual([[RUNNING[0], "failed"], [RUNNING[1], "failed"]]);
    expect(h.finishAnalysis.mock.calls).toEqual([[RUNNING[0], ANALYSIS_FAILED, h.stream], [RUNNING[1], ANALYSIS_FAILED, h.stream]]);
    expect(h.abandon.mock.invocationCallOrder[0]).toBeLessThan(h.finishAnalysis.mock.invocationCallOrder[0]!);
    expect(h.abandon.mock.invocationCallOrder[1]).toBeLessThan(h.finishAnalysis.mock.invocationCallOrder[1]!);
    expect(h.failTask).not.toHaveBeenCalled();
  });

  it("AE06 a pending analysis that never waited and whose job is gone is failed through failTask, releasing its held credits", async () => {
    h.analyses.mockResolvedValue({ running: [], pending: PENDING });
    await sweepPlannedRuns(queue({ [PENDING[1]!]: "delayed" }));
    expect(h.failTask.mock.calls).toEqual([[PENDING[0], "internal"]]);
    expect(h.finishAnalysis).not.toHaveBeenCalled(); expect(h.abandon).not.toHaveBeenCalled();
  });

  it("AE07 lists analyses with the configured batch size and grace window, beside the runs", async () => {
    await sweepPlannedRuns(queue({}));
    const { getWorkerConfig } = await import("@breatic/core");
    const config = getWorkerConfig() as unknown as Record<string, number>;
    expect(h.analyses).toHaveBeenCalledExactlyOnceWith(config.planned_run_sweep_batch_size, config.planned_run_sweep_grace_ms);
    expect(h.runs).toHaveBeenCalledExactlyOnceWith(config.planned_run_sweep_batch_size, config.planned_run_sweep_grace_ms);
  });

  it("AE08 one analysis that fails to end is logged and the rest are still swept", async () => {
    h.analyses.mockResolvedValue({ running: RUNNING.slice(0, 2), pending: [] });
    h.finishAnalysis.mockRejectedValueOnce(new Error("refused"));
    await sweepPlannedRuns(queue({}));
    expect(h.finishAnalysis).toHaveBeenCalledTimes(2);
    expect(h.logger.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: RUNNING[0] }), expect.any(String));
  });

  it("AE09 a pending analysis's failTask publish failure is logged", async () => {
    const err = new Error("stream unavailable");
    h.analyses.mockResolvedValue({ running: [], pending: PENDING.slice(0, 1) });
    h.failTask.mockResolvedValue({ failed: true, publishFailures: [err] });
    await sweepPlannedRuns(queue({}));
    expect(h.logger.error).toHaveBeenCalledWith(expect.objectContaining({ err, taskId: PENDING[0] }), "running_slot_publish_failed");
  });
});
