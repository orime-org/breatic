// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tracked mask analysis from a real admission to its end (inner#2048, execution design §10.2, §10.3, §12.3, §12.4,
 * §12.7 后端集成): the worker's analysis entry (`runMiniToolAnalysisTask` with `runMiniToolContainerAnalysis`, which
 * dispatches tracked_mask to its executor) is driven pickup by pickup.
 * - each SAM3 clip's RLE is pulled into the derived key `stepObjectKey(stepKey, stepId)` and pinned on the analysis;
 * - the first failure opens no new work: a forward clip SAM3 refused sends no reverse clip;
 * - an analysis that ends while a preparation job still runs registers that job's work object for reclaim and voids
 *   every container output grant nothing consumed;
 * - a pull that fails retires its object; an analysis ended while a pull is in flight registers it for reclaim;
 * - the record's `error` is `{code, message, step?}`, `message` a task row code (§12.3 code table), and the host node's
 *   task row carries the same code under the label of the tool that asked for it (`video.erase`).
 *
 * The analysis tracks [0, 5) s of the 200 fps source (frames [0, 1000)) from the anchor at 2.5 s (frame 500): a forward
 * clip [500, 1000) and a reverse clip [0, 500] (§10.2).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import type * as SharedModule from "@breatic/shared";
import { readTaskFailure } from "@breatic/shared";
import { miniToolAnalysisService } from "@breatic/domain";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { cleanupFailedJobNodes } from "@worker/handlers/failed-job-cleanup.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import type { FakeUpstream, Reply } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  ANALYSIS_JOB, REFUSED, configureCore, deployProvider, fetchStub, grantsOf, jobLike, modelSteps, nodeRows, pinnedKeys, post, queuedJob,
  reclaimQueued, recipeOf, resetOutside, seedSource, startWaveSpeed, submitsTo, taskStatus, trackedRequest, untilEnded,
  type IngestJobs, type Outside, type SourceFixture, type TrackedRequest,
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
  configureCore(); core.loadLocales(); core.initLogger("tracked-mask-analysis-run");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "tracked-mask-analysis-run", max: 6 });
  upstream = await startWaveSpeed();
  app = (await import("@server/app.js")).createApp();
});
beforeEach(async () => {
  configureCore();
  await upstream.close();
  upstream = await startWaveSpeed();
  deployProvider(upstream);
  resetOutside(outside as unknown as Outside);
  jobs = { submitted: [], answer: () => "done" };
  vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await upstream.close(); await pg.end(); core.initCore(process.env); });

/**
 * Restart the WaveSpeed fake with a SAM3 script.
 * @param sam3 - How each SAM3 submit is answered, by its 1-based count.
 */
async function scriptSam3(sam3: (n: number) => Reply | undefined): Promise<void> {
  await upstream.close();
  upstream = await startWaveSpeed({ "/wavespeed-ai/sam3-video-rle": (n) => sam3(n) });
  deployProvider(upstream);
  vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
}

/**
 * Admit the two-clip tracking analysis through the real app.
 * @param fx - Who.
 * @returns The request.
 */
async function admitTracking(fx: SourceFixture): Promise<TrackedRequest> {
  const request = trackedRequest(fx, { start: 0, end: 1000 }, 500);
  const response = await post(app, fx, "/mini-tools/analyses", request);
  expect(response.status, await response.clone().text()).toBe(201);
  return request;
}

/**
 * One pickup of the analysis, as the worker's dispatch hands it.
 * @param request - The analysis.
 * @returns The pickup's marker.
 */
async function pickUp(request: TrackedRequest): Promise<Record<string, unknown>> {
  const { name, data } = await queuedJob(request.analysisRunId);
  expect(name).toBe(ANALYSIS_JOB);
  return runMiniToolAnalysisTask(jobLike(name, data) as Parameters<typeof runMiniToolAnalysisTask>[0], undefined, runMiniToolContainerAnalysis);
}

/**
 * The analysis record as its project read answers it.
 * @param fx - Who.
 * @param request - The analysis.
 * @returns The record.
 */
async function recordOf(fx: SourceFixture, request: TrackedRequest): Promise<Awaited<ReturnType<typeof miniToolAnalysisService.get>>> {
  return miniToolAnalysisService.get(request.analysisRunId, fx.userId);
}

/**
 * The host node's one task row of an analysis.
 * @param request - The analysis.
 * @returns Its status, label and stored cause.
 */
async function hostRow(request: TrackedRequest): Promise<{ status: string; label: string | null; reason: string | null }> {
  const rows = await nodeRows(pg, request.analysisRunId);
  expect(rows.map((row) => row.node_id)).toEqual([request.hostNodeId]);
  return { status: rows[0]!.status, label: rows[0]!.label, reason: readTaskFailure(rows[0]!.error_message).reason };
}

describe("the tracked mask executor's intermediates (§10.3, §11.2, §12.4 中间对象 key)", () => {
  it("TA01 pulls each clip's RLE into the derived key on its step's id, pins it on the analysis and releases it at the end", async () => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const request = await admitTracking(fx);
    // The join keeps running, so both RLE objects are observed pinned while the analysis runs.
    let joining = true;
    jobs.answer = (job) => (recipeOf(job) === "rle_join" && joining ? "running" : "done");
    for (let pickup = 0; pickup < 20 && outside.derived.mock.calls.length < 2; pickup += 1) {
      try { await pickUp(request); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    }
    const steps = await modelSteps(pg, request.analysisRunId);
    expect(steps.map((step) => [step.endpoint, step.outcome])).toEqual([["sam3-video-rle", "done"], ["sam3-video-rle", "done"]]);
    const pulls = outside.derived.mock.calls.map((call) => (call as [string, { storageKey: string; contentType: string }])[1]);
    expect(pulls.map((target) => target.contentType)).toEqual(["text/plain", "text/plain"]);
    expect(pulls.map((target) => steps.some((step) => target.storageKey.endsWith(`:${step.id}`)))).toEqual([true, true]);
    expect(outside.derived.mock.calls.map((call) => call[0]).sort()).toEqual(["https://upstream.example.test/sam3/1.json", "https://upstream.example.test/sam3/2.json"]);
    const pinned = await pinnedKeys(pg, "analysis", request.analysisRunId);
    expect(pulls.every((target) => pinned.includes(target.storageKey))).toBe(true);
    joining = false;
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("completed");
    expect(await pinnedKeys(pg, "analysis", request.analysisRunId)).toEqual([]);
    expect(await hostRow(request)).toEqual({ status: "done", label: "video.erase", reason: null });
  });
});

describe("the first failure of a tracked mask analysis (§12.3, §12.4 首个失败之后)", () => {
  it("TA02 a forward clip SAM3 refuses ends the analysis as tracking_rejected, sends no reverse clip and reclaims the running preparation's work object", async () => {
    await scriptSam3(() => REFUSED);
    // The reverse clip's preparation is still running when the forward clip's SAM3 refuses.
    jobs.answer = (job) => (job.jobId.includes("prepare:rev") ? "running" : "done");
    const fx = await seedSource(pg, outside as unknown as Outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    expect(submitsTo(upstream, "sam3")).toHaveLength(1);
    const record = await recordOf(fx, request);
    expect(record.error).toEqual({ code: "model_rejected", message: "tracking_rejected", step: "track" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.erase", reason: "tracking_rejected" });
    const reverse = jobs.submitted.filter((job) => job.jobId.includes("prepare:rev"));
    expect(reverse.length).toBeGreaterThan(0);
    const workKeys = reverse.flatMap((job) => job.outputs.map((output) => output.storageKey));
    expect(await reclaimQueued(pg, workKeys)).toEqual([...new Set(workKeys)].sort());
    // No container output grant is left open once the analysis has ended.
    expect((await grantsOf(pg, request.analysisRunId)).filter((grant) => !grant.consumed && !grant.voided)).toEqual([]);
  });

  it("TA03 a join with no foreground ends the analysis as tracking_empty at join", async () => {
    jobs.answer = (job) => (recipeOf(job) === "rle_join" ? { failed: "empty_foreground" } : "done");
    const fx = await seedSource(pg, outside as unknown as Outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    expect((await recordOf(fx, request)).error).toEqual({ code: "empty_foreground", message: "tracking_empty", step: "join" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.erase", reason: "tracking_empty" });
    expect(await pinnedKeys(pg, "analysis", request.analysisRunId)).toEqual([]);
  });

  it("TA04 a join reporting tracking_output_mismatch ends the analysis with the tool_failed row", async () => {
    jobs.answer = (job) => (recipeOf(job) === "rle_join" ? { failed: "tracking_output_mismatch" } : "done");
    const fx = await seedSource(pg, outside as unknown as Outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    expect((await recordOf(fx, request)).error).toEqual({ code: "tracking_output_mismatch", message: "tool_failed", step: "join" });
    expect((await hostRow(request)).reason).toBe("tool_failed");
  });
});

describe("pulling a tracked clip's RLE (§11.2 输出, §12.4 中间对象 key)", () => {
  it("TA05 a pull that fails ends the step failed, retires its object and sends nothing to SAM3 again for that clip", async () => {
    outside.derived.mockRejectedValue(new Error("fixture ingest pull failed"));
    const fx = await seedSource(pg, outside as unknown as Outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    const failed = (await modelSteps(pg, request.analysisRunId)).filter((step) => step.outcome === "failed");
    expect(failed.length).toBeGreaterThan(0);
    const keys = outside.derived.mock.calls.map((call) => (call as [string, { storageKey: string }])[1].storageKey);
    expect(await reclaimQueued(pg, keys)).toEqual([...new Set(keys)].sort());
    expect((await recordOf(fx, request)).error).toEqual({ code: "failed", message: "tool_failed", step: "track" });
    expect(submitsTo(upstream, "sam3").length).toBe(keys.length);
  });

  it("TA06 an analysis the failed-job cleanup ends while an RLE is being pulled registers that object for reclaim and shows tool_failed", async () => {
    const fx = await seedSource(pg, outside as unknown as Outside);
    const request = await admitTracking(fx);
    let release: () => void = () => undefined;
    let pulling: (key: string) => void = () => undefined;
    const pulled = new Promise<string>((resolve) => { pulling = resolve; });
    outside.derived.mockImplementation(async (_link: string, target: { storageKey: string; contentType: string }) => {
      pulling(target.storageKey);
      await new Promise<void>((resolve) => { release = resolve; });
      return { storageKey: target.storageKey, sha256: "c".repeat(64), size: 2048, contentType: target.contentType };
    });
    const pickup = untilEnded(pg, request.analysisRunId, () => pickUp(request)).catch((error: unknown) => error);
    const key = await pulled;
    const { name, data } = await queuedJob(request.analysisRunId);
    await cleanupFailedJobNodes(core.getStreamRedis(), { name, data, finishedOn: Date.now() } as Parameters<typeof cleanupFailedJobNodes>[1], "job stalled more than allowable limit");
    release();
    await pickup;
    expect(await taskStatus(pg, request.analysisRunId)).toBe("failed");
    expect(await reclaimQueued(pg, [key])).toEqual([key]);
    expect(await pinnedKeys(pg, "analysis", request.analysisRunId)).toEqual([]);
    // BullMQ's reason goes to the log only; the record and the host row carry the tool_failed code (§12.3).
    expect((await recordOf(fx, request)).error).toEqual({ code: "analysis_failed", message: "tool_failed" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.erase", reason: "tool_failed" });
  });
});
