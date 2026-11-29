// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tracked mask analysis from a real admission to its end (inner#2048, execution design §10.2, §10.3, §12.3, §12.4,
 * §12.7 后端集成): the worker's analysis entry (`runMiniToolAnalysisTask` with `runMiniToolContainerAnalysis`, which
 * dispatches tracked_mask to its executor) is driven pickup by pickup.
 * - each SAM3 clip's RLE is handed to an ft_ that pulls it into the derived key `stepObjectKey(stepKey, stepId)`
 *   (`stepOutput.kind` derived, the analysis's job its waiter); its message, through the pull loop, pins it on the analysis
 *   (inner#2048 ingest completion design 4.15);
 * - the first failure opens no new work: a forward clip SAM3 refused sends no reverse clip;
 * - an analysis that ends while a preparation job still runs registers that job's work object for reclaim and voids
 *   every container output grant nothing consumed;
 * - a pull that fails retires its object; an analysis ended before its ft_ wrote its message registers the object for
 *   reclaim, and the message arriving after the end writes and pins nothing;
 * - the record's `error` is `{code, message, step?}`, `message` a task row code (§12.3 code table), and the host node's
 *   task row carries the same code under the label of the tool that asked for it (`video.erase`).
 *
 * The analysis tracks [0, 5) s of the 200 fps source (frames [0, 1000)) from the anchor at 2.5 s (frame 500): a forward
 * clip [500, 1000) and a reverse clip [0, 500] (§10.2).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import { readTaskFailure } from "@breatic/shared";
import { miniToolAnalysisService } from "@breatic/domain";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { cleanupFailedJobNodes } from "@worker/handlers/failed-job-cleanup.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import type { FakeUpstream, Reply } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  ANALYSIS_JOB, REFUSED, acceptedRunning, configureCore, deployProvider, fetchStub, grantsOf, jobLike, modelSteps, nodeRows, pinnedKeys, post, queuedJob,
  deliverFetches, fetchesOf, reclaimQueued, recipeOf, resetOutside, seedSource, startWaveSpeed, submitsTo, taskStatus, trackedRequest, untilEnded,
  type IngestJobs, type SourceFixture, type TrackedRequest,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({ ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[] }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest }));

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
  resetOutside(outside);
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
  return runMiniToolAnalysisTask(jobLike(name, data), undefined, runMiniToolContainerAnalysis);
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
    const fx = await seedSource(pg, outside);
    const request = await admitTracking(fx);
    // The join keeps running, so both RLE objects are observed pinned while the analysis runs.
    let joining = true;
    jobs.answer = (job) => (recipeOf(job) === "rle_join" && joining ? "running" : "done");
    for (let pickup = 0; pickup < 20; pickup += 1) {
      await deliverFetches(jobs);
      if ((await modelSteps(pg, request.analysisRunId)).filter((step) => step.outcome === "done").length >= 2) break;
      try { await pickUp(request); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    }
    const steps = await modelSteps(pg, request.analysisRunId);
    expect(steps.map((step) => [step.endpoint, step.outcome])).toEqual([["sam3-video-rle", "done"], ["sam3-video-rle", "done"]]);
    const pulls = fetchesOf(jobs, request.analysisRunId, "derived");
    expect(pulls.map((target) => target.contentType)).toEqual(["text/plain", "text/plain"]);
    expect(pulls.map((target) => steps.some((step) => target.storageKey.endsWith(`:${step.id}`) && target.body.stepOutput?.stepId === step.id))).toEqual([true, true]);
    expect(pulls.map((target) => target.body.waiter)).toEqual([{ queue: "tasks", jobId: request.analysisRunId }, { queue: "tasks", jobId: request.analysisRunId }]);
    expect(pulls.map((target) => target.url).sort()).toEqual(["https://upstream.example.test/sam3/1.json", "https://upstream.example.test/sam3/2.json"]);
    const pinned = await pinnedKeys(pg, "analysis", request.analysisRunId);
    expect(pulls.every((target) => pinned.includes(target.storageKey))).toBe(true);
    // No registration of an intermediate: no grant under its key.
    expect((await grantsOf(pg, request.analysisRunId)).map((grant) => grant.storage_key).filter((key) => pulls.some((target) => target.storageKey === key))).toEqual([]);
    joining = false;
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("completed");
    expect(await pinnedKeys(pg, "analysis", request.analysisRunId)).toEqual([]);
    expect(await hostRow(request)).toEqual({ status: "done", label: "video.erase", reason: null });
  });
});

describe("the first failure of a tracked mask analysis (§12.3, §12.4 首个失败之后)", () => {
  it("TA02 a forward clip SAM3 refuses ends the analysis as tracking_rejected, after both preparations ended, and opens no join", async () => {
    // No SAM3 call opens while either side's preparation runs (ingest completion design 4.15; execution design §12.4 等待):
    // both preparations end, both tracks open in one pass, the forward one is refused and the reverse one still runs.
    await scriptSam3((n) => (n === 1 ? REFUSED : acceptedRunning()));
    const fx = await seedSource(pg, outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    expect(jobs.submitted.some((job) => job.jobId.includes("prepare:fwd"))).toBe(true);
    expect(jobs.submitted.some((job) => job.jobId.includes("prepare:rev"))).toBe(true);
    expect(submitsTo(upstream, "sam3")).toHaveLength(2);
    const record = await recordOf(fx, request);
    expect(record.error).toEqual({ code: "model_rejected", message: "tracking_rejected", step: "track" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.erase", reason: "tracking_rejected" });
    // The first failure opens no new work: no join.
    expect(jobs.submitted.filter((job) => recipeOf(job) === "rle_join")).toEqual([]);
    // The reverse track still running at the upstream is closed at the end: no model step is left sending.
    expect((await modelSteps(pg, request.analysisRunId)).filter((step) => step.sending)).toEqual([]);
    // No container output grant is left open once the analysis has ended.
    expect((await grantsOf(pg, request.analysisRunId)).filter((grant) => !grant.consumed && !grant.voided)).toEqual([]);
  });

  it("TA03 a join with no foreground ends the analysis as tracking_empty at join", async () => {
    jobs.answer = (job) => (recipeOf(job) === "rle_join" ? { failed: "empty_foreground" } : "done");
    const fx = await seedSource(pg, outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    expect((await recordOf(fx, request)).error).toEqual({ code: "empty_foreground", message: "tracking_empty", step: "join" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.erase", reason: "tracking_empty" });
    expect(await pinnedKeys(pg, "analysis", request.analysisRunId)).toEqual([]);
  });

  it("TA04 a join reporting tracking_output_mismatch ends the analysis with the tool_failed row", async () => {
    jobs.answer = (job) => (recipeOf(job) === "rle_join" ? { failed: "tracking_output_mismatch" } : "done");
    const fx = await seedSource(pg, outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    expect((await recordOf(fx, request)).error).toEqual({ code: "tracking_output_mismatch", message: "tool_failed", step: "join" });
    expect((await hostRow(request)).reason).toBe("tool_failed");
  });
});

describe("pulling a tracked clip's RLE (§11.2 输出, §12.4 中间对象 key)", () => {
  it("TA05 a pull that fails ends the step failed, retires its object and sends nothing to SAM3 again for that clip", async () => {
    jobs.fetchAnswer = () => ({ failed: "fetch_failed" });
    const fx = await seedSource(pg, outside);
    const request = await admitTracking(fx);
    expect(await untilEnded(pg, request.analysisRunId, () => pickUp(request))).toBe("failed");
    const failed = (await modelSteps(pg, request.analysisRunId)).filter((step) => step.outcome === "failed");
    expect(failed.length).toBeGreaterThan(0);
    const keys = fetchesOf(jobs, request.analysisRunId, "derived").map((target) => target.storageKey);
    expect(await reclaimQueued(pg, keys)).toEqual([...new Set(keys)].sort());
    expect((await recordOf(fx, request)).error).toEqual({ code: "failed", message: "tool_failed", step: "track" });
    expect(submitsTo(upstream, "sam3").length).toBe(keys.length);
  });

  it("TA06 an analysis the failed-job cleanup ends before an RLE's ft_ wrote its message registers that object for reclaim, and the late message pins nothing", async () => {
    const fx = await seedSource(pg, outside);
    const request = await admitTracking(fx);
    // The ft_ keeps running: its message is not written until the analysis has ended.
    jobs.fetchAnswer = () => "hold";
    for (let pickup = 0; pickup < 20 && fetchesOf(jobs, request.analysisRunId, "derived").length === 0; pickup += 1) {
      try { await pickUp(request); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    }
    const [pulling] = fetchesOf(jobs, request.analysisRunId, "derived");
    expect(pulling, "a SAM3 step handed its RLE to an ft_").toBeDefined();
    const key = pulling!.storageKey;
    const { name, data } = await queuedJob(request.analysisRunId);
    await cleanupFailedJobNodes(core.getStreamRedis(), { name, data, finishedOn: Date.now() } as Parameters<typeof cleanupFailedJobNodes>[1], "job stalled more than allowable limit");
    expect(await reclaimQueued(pg, [key])).toEqual([key]);
    // The message arrives once the analysis has ended: nothing is written or pinned.
    jobs.fetchAnswer = undefined;
    await deliverFetches(jobs);
    expect(pulling!.delivered).toBe(true);
    expect(await taskStatus(pg, request.analysisRunId)).toBe("failed");
    expect((await modelSteps(pg, request.analysisRunId)).find((step) => step.id === pulling!.body.stepOutput?.stepId)?.outcome).toBeNull();
    expect(await reclaimQueued(pg, [key])).toEqual([key]);
    expect(await pinnedKeys(pg, "analysis", request.analysisRunId)).toEqual([]);
    // BullMQ's reason goes to the log only; the record and the host row carry the tool_failed code (§12.3).
    expect((await recordOf(fx, request)).error).toEqual({ code: "analysis_failed", message: "tool_failed" });
    expect(await hostRow(request)).toEqual({ status: "failed", label: "video.erase", reason: "tool_failed" });
  });
});
