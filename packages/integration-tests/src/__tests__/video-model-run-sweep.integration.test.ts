// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Runs and analyses whose job will not pick them up again (inner#2048, execution design §11.4 运行结束, §12.3, §12.4
 * 运行终态入口, §12.7 后端集成):
 * - `recoverPlannedRun` and `planned-run-sweep` end a planned run whose model step holds an undecided ticket: the ticket is
 *   abandoned and the step written its end before the terminal commit, so no model step is left unresolved;
 * - `planned-run-sweep` ends a running tracked mask or scene cuts analysis whose job is gone (no queue event reached the
 *   cleanup), closing its undecided SAM3 ticket, with `{code: "analysis_failed", message: "tool_failed"}`;
 * - `planned-run-sweep` ends a pending analysis admitted but never queued (older than `planned_run_sweep_grace_ms`, never
 *   waiting for a running slot) through the running-slot ending: its hold is released and its record reads `internal`;
 * - the failed-job cleanup and the sweep both leave the host node's task row with the tool_failed code under the label
 *   of the tool that asked for the analysis (`video.erase` for tracked_mask, `video.split` for scene_cuts).
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import type * as SharedModule from "@breatic/shared";
import { readTaskFailure } from "@breatic/shared";
import { listUnresolvedMiniToolModelSteps, miniToolAnalysisService } from "@breatic/domain";
import { runMiniToolExecutionTask } from "@worker/handlers/mini-tool/run-execution-task.js";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { recoverPlannedRun } from "@worker/handlers/mini-tool/recover-planned-run.js";
import { sweepPlannedRuns } from "@worker/handlers/planned-run-sweep.js";
import { cleanupFailedJobNodes } from "@worker/handlers/failed-job-cleanup.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import type { FakeUpstream } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  acceptedRunning, configureCore, deployProvider, fetchStub, holdsOf, jobLike, modelSteps, nodeRows, plannedBody, post, queuedJob,
  resetOutside, seedSource, startWaveSpeed, taskStatus, trackedRequest, untilEnded,
  type IngestJobs, type Outside, type SourceFixture,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({ ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[], fetchUrl: vi.fn(), derived: vi.fn() }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest, fetchUrlToIngest: outside.fetchUrl }));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof DomainModule>();
  return { ...actual, backendUploadService: { ...actual.backendUploadService, transferUrlToDerived: outside.derived } };
});

const realFetch = globalThis.fetch;
let pg: ReturnType<typeof core.createPgClient>;
let app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
let upstream: FakeUpstream;
let jobs: IngestJobs;

beforeAll(async () => {
  configureCore(); core.loadLocales(); core.initLogger("video-model-run-sweep");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "video-model-run-sweep", max: 6 });
  upstream = await startWaveSpeed();
  app = (await import("@server/app.js")).createApp();
});
beforeEach(async () => {
  configureCore();
  await upstream.close();
  // Every model call is accepted and then never ends: its ticket stays undecided.
  upstream = await startWaveSpeed({
    "/bria/fibo/video-background-remover": () => acceptedRunning(),
    "/wavespeed-ai/sam3-video-rle": () => acceptedRunning(),
  });
  deployProvider(upstream);
  resetOutside(outside as unknown as Outside);
  jobs = { submitted: [], answer: () => "done" };
  vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await upstream.close(); await pg.end(); core.initCore(process.env); });

/**
 * Pick a task up until one of its model steps holds a ticket and is waiting on the upstream.
 * @param taskId - The run or analysis.
 * @param pickUp - One pickup.
 * @throws {Error} When no model step was sent within the pickups allowed.
 */
async function untilTicketHeld(taskId: string, pickUp: () => Promise<unknown>): Promise<void> {
  for (let pickup = 0; pickup < 20; pickup += 1) {
    try { await pickUp(); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    if ((await modelSteps(pg, taskId)).some((step) => step.ticket && step.outcome === null)) return;
  }
  throw new Error(`No model step of ${taskId} holds a ticket`);
}

/**
 * Remove a task's queued job, as a job lost without a queue event leaves it.
 * @param taskId - Its id, which is its job id.
 */
async function loseJob(taskId: string): Promise<void> {
  const job = await core.createQueue("tasks").getJob(taskId);
  await job?.remove();
}

/**
 * Admit a remove-background run and pick it up until its generate step's ticket is undecided.
 * @param fx - Who.
 * @returns The run id.
 */
async function runWaitingOnModel(fx: SourceFixture): Promise<string> {
  const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
  const response = await post(app, fx, "/mini-tools", body);
  expect(response.status, await response.clone().text()).toBe(201);
  await untilTicketHeld(body.run_id, async () => {
    const { name, data } = await queuedJob(body.run_id);
    return runMiniToolExecutionTask(jobLike(name, data) as Parameters<typeof runMiniToolExecutionTask>[0]);
  });
  return body.run_id;
}

/**
 * Admit an analysis through the real app.
 * @param fx - Who.
 * @param kind - The analysis kind.
 * @returns Its id and host node.
 */
async function admitAnalysis(fx: SourceFixture, kind: "tracked_mask" | "scene_cuts"): Promise<{ analysisRunId: string; hostNodeId: string }> {
  const tracked = trackedRequest(fx, { start: 0, end: 1000 }, 500);
  const request = kind === "tracked_mask" ? tracked : { ...tracked, kind: "scene_cuts", params: { range: { start: 0, end: 1000 } } };
  const response = await post(app, fx, "/mini-tools/analyses", request);
  expect(response.status, await response.clone().text()).toBe(201);
  return { analysisRunId: tracked.analysisRunId, hostNodeId: tracked.hostNodeId };
}

/**
 * The host node's task row of an analysis.
 * @param analysisRunId - The analysis.
 * @returns Its status, label and stored cause.
 */
async function hostRow(analysisRunId: string): Promise<{ status: string; label: string | null; reason: string | null }> {
  const [row] = await nodeRows(pg, analysisRunId);
  return { status: row!.status, label: row!.label, reason: readTaskFailure(row!.error_message).reason };
}

/** The label each analysis kind's host task row carries: the tool that asked for it (§12.3). */
const TOOL_OF = { tracked_mask: "video.erase", scene_cuts: "video.split" } as const;

describe("ending a planned run closes its undecided model tickets (§11.4 运行结束, §12.4 运行终态入口)", () => {
  it("SW01 recoverPlannedRun abandons the undecided generate ticket and writes its end before the run's terminal commit", async () => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const runId = await runWaitingOnModel(fx);
    expect(await listUnresolvedMiniToolModelSteps(runId)).toHaveLength(1);
    expect(await recoverPlannedRun(runId)).toBe(true);
    expect(await taskStatus(pg, runId)).toBe("failed");
    expect((await modelSteps(pg, runId)).map((step) => ({ outcome: step.outcome, sending: step.sending }))).toEqual([{ outcome: "failed", sending: false }]);
    expect(await listUnresolvedMiniToolModelSteps(runId)).toEqual([]);
  });

  it("SW02 the planned run sweep ends a running run whose job is gone the same way", async () => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const runId = await runWaitingOnModel(fx);
    await loseJob(runId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, runId)).toBe("failed");
    expect((await modelSteps(pg, runId)).map((step) => step.outcome)).toEqual(["failed"]);
    expect(await listUnresolvedMiniToolModelSteps(runId)).toEqual([]);
  });
});

describe("the planned run sweep ends analyses nobody will pick up again (§12.3, §12.4 运行终态入口)", () => {
  it("SW03 a running tracked mask analysis whose job was lost without a queue event: its SAM3 ticket is closed and it shows tool_failed", async () => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const { analysisRunId } = await admitAnalysis(fx, "tracked_mask");
    await untilTicketHeld(analysisRunId, async () => {
      const { name, data } = await queuedJob(analysisRunId);
      return runMiniToolAnalysisTask(jobLike(name, data) as Parameters<typeof runMiniToolAnalysisTask>[0], undefined, runMiniToolContainerAnalysis);
    });
    await loseJob(analysisRunId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, analysisRunId)).toBe("failed");
    const record = await miniToolAnalysisService.get(analysisRunId, fx.userId);
    expect(record.error).toEqual({ code: "analysis_failed", message: "tool_failed" });
    expect((await modelSteps(pg, analysisRunId)).every((step) => step.outcome !== null && !step.sending)).toBe(true);
    expect(await listUnresolvedMiniToolModelSteps(analysisRunId)).toEqual([]);
    expect(await hostRow(analysisRunId)).toEqual({ status: "failed", label: "video.erase", reason: "tool_failed" });
  });

  it("SW04 a running scene cuts analysis whose job is gone ends with the same tool_failed row", async () => {
    jobs.answer = () => "running";
    const fx = await seedSource(pg, outside as unknown as Outside);
    const { analysisRunId } = await admitAnalysis(fx, "scene_cuts");
    const { name, data } = await queuedJob(analysisRunId);
    try {
      await runMiniToolAnalysisTask(jobLike(name, data) as Parameters<typeof runMiniToolAnalysisTask>[0], undefined, runMiniToolContainerAnalysis);
    } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    expect(await taskStatus(pg, analysisRunId)).toBe("running");
    await loseJob(analysisRunId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, analysisRunId)).toBe("failed");
    expect((await miniToolAnalysisService.get(analysisRunId, fx.userId)).error).toEqual({ code: "analysis_failed", message: "tool_failed" });
    expect(await hostRow(analysisRunId)).toEqual({ status: "failed", label: "video.split", reason: "tool_failed" });
  });

  it.each(["tracked_mask", "scene_cuts"] as const)("SW05 a pending %s analysis admitted but never queued is ended past the grace window, its hold released and its record internal", async (kind) => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const { analysisRunId } = await admitAnalysis(fx, kind);
    expect((await holdsOf(pg, analysisRunId)).map((hold) => hold.status)).toEqual(["held"]);
    // The admission committed and the process died before its job was queued.
    await loseJob(analysisRunId);
    const grace = core.getWorkerConfig().planned_run_sweep_grace_ms;
    await pg`UPDATE tasks SET created_at = now() - make_interval(secs => ${(grace + 1000) / 1000}) WHERE id=${analysisRunId}`;
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, analysisRunId)).toBe("failed");
    expect((await holdsOf(pg, analysisRunId)).map((hold) => hold.status)).toEqual(["released"]);
    expect((await miniToolAnalysisService.get(analysisRunId, fx.userId)).error).toEqual({ code: "internal" });
    expect(await hostRow(analysisRunId)).toEqual({ status: "failed", label: TOOL_OF[kind], reason: "internal" });
  });

  it("SW06 leaves a pending analysis inside the grace window and one whose job still waits", async () => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const young = await admitAnalysis(fx, "tracked_mask");
    await loseJob(young.analysisRunId);
    const queued = await admitAnalysis(fx, "tracked_mask");
    const grace = core.getWorkerConfig().planned_run_sweep_grace_ms;
    await pg`UPDATE tasks SET created_at = now() - make_interval(secs => ${(grace + 1000) / 1000}) WHERE id=${queued.analysisRunId}`;
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, young.analysisRunId)).toBe("pending");
    expect(await taskStatus(pg, queued.analysisRunId)).toBe("pending");
  });
});

describe("the failed-job cleanup ends an analysis with the tool_failed row (§12.3)", () => {
  it.each(["tracked_mask", "scene_cuts"] as const)("FC01 a %s analysis whose job failed for good shows tool_failed, the queue's reason kept out of the row", async (kind) => {
    jobs.answer = () => "running";
    const fx = await seedSource(pg, outside as unknown as Outside);
    const { analysisRunId } = await admitAnalysis(fx, kind);
    const { name, data } = await queuedJob(analysisRunId);
    await cleanupFailedJobNodes(core.getStreamRedis(), { name, data, finishedOn: Date.now() } as Parameters<typeof cleanupFailedJobNodes>[1], `job stalled ${randomUUID()}`);
    expect(await taskStatus(pg, analysisRunId)).toBe("failed");
    expect((await miniToolAnalysisService.get(analysisRunId, fx.userId)).error).toEqual({ code: "analysis_failed", message: "tool_failed" });
    expect(await hostRow(analysisRunId)).toEqual({ status: "failed", label: TOOL_OF[kind], reason: "tool_failed" });
  });
});

describe("a run that reaches its end normally leaves no unresolved model step (§11.2 未决判定)", () => {
  it("SW07 a remove-background whose model answered is ended with every model step resolved", async () => {
    await upstream.close();
    upstream = await startWaveSpeed();
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside as unknown as Outside);
    const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
    expect((await post(app, fx, "/mini-tools", body)).status).toBe(201);
    const status = await untilEnded(pg, body.run_id, async () => {
      const { name, data } = await queuedJob(body.run_id);
      return runMiniToolExecutionTask(jobLike(name, data) as Parameters<typeof runMiniToolExecutionTask>[0]);
    });
    expect(status).toBe("completed");
    expect(await listUnresolvedMiniToolModelSteps(body.run_id)).toEqual([]);
  });
});
