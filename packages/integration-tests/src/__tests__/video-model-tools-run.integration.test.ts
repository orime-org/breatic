// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The remove-background, erase, expand and segment retake (inner#2262) runs from a real admission to their end (inner#2048, execution design §12.3,
 * §12.4, §12.7 后端集成; frames-split §7.19 a run is one whole):
 * - every output is only staged while the run runs and is registered at the commit point: remove-background's model link
 *   is handed to an ft_ that pulls it into the output its grant opened (a `.webm` key, `assetSource: ai`, derived,
 *   `stepOutput.kind` staged), the Worker's report staged on the `generate` step by the pull loop and registered by
 *   `registerReportedOutputs` as `video/webm` with its presentation queued; erase and expand register their `stitch` report;
 * - a pulled result `ingestReportRefusal` refuses fails the run with its reason (`over_cap`, `empty`) and voids the grant;
 * - the erase `generate` result and every expand window's VACE result are handed to an ft_ that pulls them into the derived
 *   key `stepObjectKey(stepKey, stepId)` (`stepOutput.kind` derived), pinned on the execution by the pull loop;
 *   remove-background never lands there (inner#2048 ingest completion design 4.15);
 * - the first failure opens no new work: no later window, no later container job;
 * - each failure writes the task row code of §12.3's mapping;
 * - a pull that fails retires its derived object; a run ended before its ft_ wrote its message registers that object for
 *   reclaim, and the late message pins nothing.
 *
 * Fixtures and external boundaries: `video-model-tools-fixtures.ts`.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import type * as SharedModule from "@breatic/shared";
import { readTaskFailure } from "@breatic/shared";
import { miniToolExecutionService } from "@breatic/domain";
import { runMiniToolExecutionTask } from "@worker/handlers/mini-tool/run-execution-task.js";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { recoverPlannedRun } from "@worker/handlers/mini-tool/recover-planned-run.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import type { FakeUpstream } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  ANALYSIS_JOB, REFUSED, SUBMIT_PATH, configureCore, deliverFetches, deployProvider, failedAsync, fetchStub, fetchesOf, grantsOf, jobLike, modelSteps, nodeRows, pinnedKeys, plannedBody, post,
  queuedJob, reclaimQueued, recipeOf, resetOutside, seedSource, startWaveSpeed, submitsTo, taskStatus, trackedRequest, untilEnded,
  type IngestJobs, type PlannedBody, type SourceFixture,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({
  ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[],
  commitPoint: vi.fn(), realCommitPoint: undefined as unknown as (taskId: string) => Promise<unknown>,
}));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest }));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof DomainModule>();
  outside.realCommitPoint = actual.miniToolExecutionService.markMiniToolExecutionCommitPoint;
  return {
    ...actual,
    miniToolExecutionService: { ...actual.miniToolExecutionService, markMiniToolExecutionCommitPoint: outside.commitPoint },
  };
});

const realFetch = globalThis.fetch;
let pg: ReturnType<typeof core.createPgClient>;
let app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
let upstream: FakeUpstream;
let jobs: IngestJobs;

beforeAll(async () => {
  configureCore(); core.loadLocales(); core.initLogger("video-model-tools-run");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "video-model-tools-run", max: 6 });
  upstream = await startWaveSpeed();
  deployProvider(upstream);
  app = (await import("@server/app.js")).createApp();
});
beforeEach(async () => {
  configureCore();
  await upstream.close();
  upstream = await startWaveSpeed();
  deployProvider(upstream);
  resetOutside(outside);
  outside.commitPoint.mockReset().mockImplementation((taskId: string) => outside.realCommitPoint(taskId));
  jobs = { submitted: [], answer: () => "done" };
  vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await upstream.close(); await pg.end(); core.initCore(process.env); });

/**
 * Admit a planned body through the real app.
 * @param fx - Who.
 * @param body - The request.
 * @returns The run id.
 */
async function admit(fx: SourceFixture, body: PlannedBody): Promise<string> {
  const response = await post(app, fx, "/mini-tools", body);
  expect(response.status, await response.clone().text()).toBe(201);
  return body.run_id;
}

/**
 * One pickup of a planned run, as the worker's dispatch hands it.
 * @param runId - The run.
 * @returns The pickup's marker.
 */
async function pickUpRun(runId: string): Promise<Record<string, unknown>> {
  const { name, data } = await queuedJob(runId);
  return runMiniToolExecutionTask(jobLike(name, data));
}

/**
 * Admit a tracked mask analysis of [1, 4) s anchored on its first frame and run it to completion, then build the erase
 * request that follows it on the same draft and host node.
 * @param fx - Who.
 * @returns The erase request.
 */
async function eraseAfterTracking(fx: SourceFixture): Promise<PlannedBody> {
  const tracked = trackedRequest(fx, { start: 200, end: 800 }, 200);
  const response = await post(app, fx, "/mini-tools/analyses", tracked);
  expect(response.status, await response.clone().text()).toBe(201);
  const record = ((await response.json()) as { data: { analysisRunId: string; inputFingerprint: string } }).data;
  const { name, data } = await queuedJob(tracked.analysisRunId);
  expect(name).toBe(ANALYSIS_JOB);
  const status = await untilEnded(pg, tracked.analysisRunId, () => runMiniToolAnalysisTask(jobLike(name, data), undefined, runMiniToolContainerAnalysis));
  expect(status).toBe("completed");
  const body = plannedBody(fx, "video.erase", tracked.params, "erase", { nodeId: tracked.hostNodeId, spaceId: tracked.spaceId, draftId: tracked.draftId });
  body.analysis_refs = [{ version: 1, draftId: tracked.draftId, analysisRunId: record.analysisRunId, inputFingerprint: record.inputFingerprint, toolId: "video.erase", kind: "tracked_mask" }];
  // The analysis's own jobs and calls are not this run's.
  jobs.submitted.length = 0; upstream.seen.length = 0; (jobs.fetches ??= []).length = 0;
  return body;
}

/** The retake span of every case: grid frames [100, 910) of the 200 fps source, 4.05 s. */
const RETAKE_SPAN = { start: 100, end: 910 };
/** The expand frame of every case: the whole source widened by half its width. */
const WIDER = { x: -0.25, y: 0, width: 1.5, height: 1 };

/**
 * The request of one tool over a seeded source.
 * @param tool - The tool.
 * @param fx - Who.
 * @returns The request.
 */
async function requestFor(tool: "video.remove-bg" | "video.erase" | "video.expand" | "video.retake", fx: SourceFixture): Promise<PlannedBody> {
  if (tool === "video.remove-bg") return plannedBody(fx, tool, {}, "remove-bg");
  if (tool === "video.expand") return plannedBody(fx, tool, { frame: WIDER, ratio: "free", prompt: "" }, "expand");
  if (tool === "video.retake") return plannedBody(fx, tool, { range: RETAKE_SPAN, prompt: "<p>He waves.</p>" }, "retake");
  return eraseAfterTracking(fx);
}

/**
 * The stored task row code of a failed run's output node.
 * @param runId - The run.
 * @returns The cause `readTaskFailure` reads back.
 */
async function rowFailure(runId: string): Promise<ReturnType<typeof readTaskFailure>> {
  const rows = await nodeRows(pg, runId);
  expect(rows.map((row) => row.status)).toEqual(["failed"]);
  return readTaskFailure(rows[0]!.error_message);
}

/**
 * The studio asset rows registered under a key.
 * @param keys - The keys.
 * @returns Their keys and types.
 */
async function assetsAt(keys: readonly string[]): Promise<{ storage_key: string; mime_type: string; source: string }[]> {
  return [...await pg<{ storage_key: string; mime_type: string; source: string }[]>`
    SELECT storage_key, mime_type, source FROM studio_assets WHERE storage_key=ANY(${[...keys]}) AND deleted_at IS NULL ORDER BY storage_key`];
}

describe("every output is staged while the run runs and registered at its commit point (§12.4 暂存后统一登记)", () => {
  it.each(["video.remove-bg", "video.erase", "video.expand", "video.retake"] as const)("ST01 %s: no asset exists until the commit point; the next pickup registers it", async (tool) => {
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor(tool, fx));
    // The worker dies at its commit point once: every output is reported, none registered.
    outside.commitPoint.mockRejectedValueOnce(new Error("fixture worker died at the commit point"));
    await expect(pickUpLoopUntilCommit(runId)).rejects.toThrow("fixture worker died at the commit point");
    const grants = await grantsOf(pg, runId);
    const outputs = grants.filter((grant) => !grant.voided);
    expect(outputs.length).toBeGreaterThan(0);
    expect(await assetsAt(outputs.map((grant) => grant.storage_key))).toEqual([]);
    expect(await taskStatus(pg, runId)).toBe("running");
    // The next pickup passes the commit point and registers what was staged.
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const { record } = await miniToolExecutionService.readMiniToolExecution(runId);
    const registered = record.outputs.map((output) => output.result);
    expect(registered.map((result) => result?.status)).toEqual(["registered"]);
  });

  it("ST02 remove-background opens its output's grant before generate: a .webm key generated by this run, derived, staged by its ft_ and registered at the commit", async () => {
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.remove-bg", fx));
    // The grants the run holds when the model's submit arrives.
    let atSubmit: ReturnType<typeof grantsOf> | undefined;
    await upstream.close();
    upstream = await startWaveSpeed({ "/bria/fibo/video-background-remover": () => { atSubmit = grantsOf(pg, runId); return undefined; } });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    // The ft_ keeps running, so the grant and the step are observed before its message arrives.
    jobs.fetchAnswer = () => "hold";
    await pickUpUntil(runId, () => fetchesOf(jobs, runId).length > 0);
    const opened = (await grantsOf(pg, runId)).filter((grant) => grant.asset_source === "ai");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ derived: true, consumed: false, voided: false });
    expect(opened[0]!.storage_key.endsWith(".webm")).toBe(true);
    // The grant was opened before the generate step was sent.
    const submitted = upstream.seen.filter((seen) => seen.method === "POST" && seen.path === "/bria/fibo/video-background-remover");
    expect(submitted).toHaveLength(1);
    expect(await atSubmit).toEqual(opened);
    // Handed to one ft_ under the grant (the "only a URL" lane), staged on the generate step, never into a derived key.
    const [generate] = await modelSteps(pg, runId);
    expect(fetchesOf(jobs, runId).map((request) => ({ key: request.storageKey, type: request.contentType, url: request.url, stepOutput: request.body.stepOutput, waiter: request.body.waiter })))
      .toEqual([{ key: opened[0]!.storage_key, type: "video/webm", url: "https://upstream.example.test/remover/1.webm",
        stepOutput: { kind: "staged", taskId: runId, stepId: generate!.id }, waiter: { queue: "tasks", jobId: runId } }]);
    expect(await assetsAt([opened[0]!.storage_key])).toEqual([]);
    jobs.fetchAnswer = undefined;
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    expect(fetchesOf(jobs, runId)).toHaveLength(1);
    const [asset] = await assetsAt([opened[0]!.storage_key]);
    expect(asset).toEqual({ storage_key: opened[0]!.storage_key, mime_type: "video/webm", source: "ai" });
    // Registering the WebM queues its presentation (ensureVideoPresentation); the fixture refuses it, which registration tolerates.
    expect(outside.accepted).toContain(opened[0]!.storage_key);
    expect((await grantsOf(pg, runId)).find((grant) => grant.storage_key === opened[0]!.storage_key)).toMatchObject({ consumed: true, voided: false });
  });

  it.each([
    { reason: "empty", sizeBytes: (): number => 0 },
    { reason: "over_cap", sizeBytes: (): number => core.getStorageConfig().upload.max_upload_bytes + 1 },
  ])("ST03 remove-background whose pulled result ingestReportRefusal refuses as $reason fails the run with it and voids the grant", async ({ reason, sizeBytes }) => {
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.remove-bg", fx));
    jobs.fetchAnswer = () => ({ sizeBytes: sizeBytes() });
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe(reason);
    // Refused once, never pulled again (§12.4: not staged, not retried).
    expect(fetchesOf(jobs, runId)).toHaveLength(1);
    expect(submitsTo(upstream, "removeBg")).toHaveLength(1);
    const grants = await grantsOf(pg, runId);
    expect(grants.filter((grant) => grant.asset_source === "ai").map((grant) => ({ consumed: grant.consumed, voided: grant.voided }))).toEqual([{ consumed: false, voided: true }]);
    expect(await assetsAt(grants.map((grant) => grant.storage_key))).toEqual([]);
  });

  it("ST04 a remove-background WaveSpeed refuses fails as media_refused and voids its output grant", async () => {
    await upstream.close();
    upstream = await startWaveSpeed({ "/bria/fibo/video-background-remover": () => REFUSED });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.remove-bg", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("media_refused");
    expect(fetchesOf(jobs, runId)).toEqual([]);
    expect((await grantsOf(pg, runId)).filter((grant) => grant.asset_source === "ai").map((grant) => grant.voided)).toEqual([true]);
  });

  it.each([
    { container: "internal", code: "internal" },
    { container: "tool_failed", code: "tool_failed" },
  ])("ST05 a remove-background whose model-input preparation fails as $container fails as $code without asking the model", async ({ container, code }) => {
    jobs.answer = () => ({ failed: container });
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.remove-bg", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe(code);
    expect(submitsTo(upstream, "removeBg")).toEqual([]);
  });
});

/**
 * Pick up, delivering the ft_ messages before each pickup, until a condition holds.
 * @param runId - The run.
 * @param until - The condition.
 * @param limit - The most pickups.
 * @throws {Error} When a pickup throws anything but a wait, or the condition never holds.
 */
async function pickUpUntil(runId: string, until: () => boolean, limit = 30): Promise<void> {
  for (let pickup = 0; pickup < limit && !until(); pickup += 1) {
    await deliverFetches(jobs);
    try { await pickUpRun(runId); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
  }
  if (!until()) throw new Error(`Run ${runId}: the condition did not hold within ${limit} pickups`);
}

/**
 * Pick up until the commit point is reached and throws, or the run ends.
 * @param runId - The run.
 * @returns Never normally: the fixture's commit point throws.
 */
async function pickUpLoopUntilCommit(runId: string): Promise<void> {
  await untilEnded(pg, runId, () => pickUpRun(runId));
}

describe("the erase chain (§10.4, §12.3, §12.4)", () => {
  it("EC01 pulls Bria's result into the derived key stepObjectKey(stepKey, stepId), pins it on the execution and releases the pin at the end", async () => {
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.erase", fx));
    outside.commitPoint.mockRejectedValueOnce(new Error("fixture stop before the commit"));
    await expect(pickUpLoopUntilCommit(runId)).rejects.toThrow("fixture stop before the commit");
    const [generate] = await modelSteps(pg, runId);
    expect(generate).toMatchObject({ endpoint: "bria-video-eraser-mask", outcome: "done", sending: false });
    const handed = fetchesOf(jobs, runId);
    expect(handed).toHaveLength(1);
    const target = handed[0]!;
    expect(target.url).toBe("https://upstream.example.test/eraser/1.mp4");
    expect(target.contentType).toBe("video/mp4");
    expect(target.storageKey.endsWith(`:${generate!.id}`)).toBe(true);
    expect(target.body).toMatchObject({ stepOutput: { kind: "derived", taskId: runId, stepId: generate!.id }, waiter: { queue: "tasks", jobId: runId } });
    expect(await pinnedKeys(pg, "execution", runId)).toContain(target.storageKey);
    // No registration of the intermediate: no asset, no grant.
    expect(await assetsAt([target.storageKey])).toEqual([]);
    expect((await grantsOf(pg, runId)).map((grant) => grant.storage_key)).not.toContain(target.storageKey);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    expect(await pinnedKeys(pg, "execution", runId)).toEqual([]);
  });

  it.each([
    { label: "a 400 at submit", answer: () => REFUSED },
    { label: "the asynchronous code 1401", answer: () => failedAsync(1401) },
  ])("EC02 Bria refusing the range with $label fails the run as erase_rejected and opens no composite", async ({ answer }) => {
    await upstream.close();
    upstream = await startWaveSpeed({ "/bria/video-eraser/mask": answer });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.erase", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("erase_rejected");
    expect(jobs.submitted.filter((job) => recipeOf(job) === "model_composite")).toEqual([]);
    const { record } = await miniToolExecutionService.readMiniToolExecution(runId);
    expect(record.error).toEqual({ code: "mini_tool_failed", message: "erase_rejected", step: "generate" });
    expect(record.outputs.map((output) => (output.result as { error?: unknown } | null)?.error)).toEqual([{ code: "mini_tool_failed", message: "erase_rejected", step: "generate" }]);
  });

  it("EC03 a composite job reporting model_output_mismatch fails the run as erase_mismatch and opens no stitch", async () => {
    jobs.answer = (job) => (recipeOf(job) === "model_composite" ? { failed: "model_output_mismatch" } : "done");
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.erase", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("erase_mismatch");
    expect(jobs.submitted.filter((job) => recipeOf(job) === "stitch" || job.jobId.includes(":stitch"))).toEqual([]);
  });

  it.each(["tracking_output_mismatch", "empty_foreground"])("EC04 a mask job reporting %s fails the run as internal and never asks Bria", async (reason) => {
    jobs.answer = (job) => (recipeOf(job) === "bria_mask" ? { failed: reason } : "done");
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.erase", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("internal");
    expect(submitsTo(upstream, "eraser")).toEqual([]);
  });

  it("EC05 a pull of Bria's result that fails ends the step failed, retires its object and fails the run as tool_failed", async () => {
    const fx = await seedSource(pg, outside);
    // The tracking before the erase hands its RLE over the same way, so only this run's pull fails.
    const body = await requestFor("video.erase", fx);
    jobs.fetchAnswer = (request) => (request.body.stepOutput?.taskId === body.run_id ? { failed: "fetch_failed" } : "done");
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("tool_failed");
    const [generate] = await modelSteps(pg, runId);
    expect(generate!.outcome).toBe("failed");
    const key = fetchesOf(jobs, runId)[0]!.storageKey;
    expect(await reclaimQueued(pg, [key])).toEqual([key]);
    // Nothing is sent to Bria again after the pull failed.
    expect(submitsTo(upstream, "eraser")).toHaveLength(1);
  });

  it("EC06 a run ended before its ft_ wrote Bria's result registers that object for reclaim, and the late message pins nothing", async () => {
    const fx = await seedSource(pg, outside);
    const body = await requestFor("video.erase", fx);
    jobs.fetchAnswer = (request) => (request.body.stepOutput?.taskId === body.run_id ? "hold" : "done");
    const runId = await admit(fx, body);
    await pickUpUntil(runId, () => fetchesOf(jobs, runId).length > 0);
    const [pulling] = fetchesOf(jobs, runId);
    const key = pulling!.storageKey;
    // The step has returned and its ft_ still runs; the planned run recovery ends the run.
    expect(await recoverPlannedRun(runId)).toBe(true);
    expect(await reclaimQueued(pg, [key])).toEqual([key]);
    jobs.fetchAnswer = undefined;
    await deliverFetches(jobs);
    expect(pulling!.delivered).toBe(true);
    expect(await taskStatus(pg, runId)).toBe("failed");
    const [generate] = await modelSteps(pg, runId);
    expect(generate!.outcome).toBeNull();
    expect(await reclaimQueued(pg, [key])).toEqual([key]);
    expect(await pinnedKeys(pg, "execution", runId)).toEqual([]);
    expect(await assetsAt([key])).toEqual([]);
  });
});

describe("the expand chain (§10.5, §12.3, §12.4)", () => {
  /**
   * Seed a 12 s source, which expand plans as two windows (planModelWindows: 10 s windows overlapping 0.625 s).
   * @returns The fixture.
   */
  async function seedLong(): Promise<SourceFixture> {
    const fx = await seedSource(pg, outside);
    const { presentedSource } = await import("@server/__tests__/integration/presentation-fixtures.js");
    const storage = await core.getStorageAdapter();
    const presented = await presentedSource(fx.sourceHash, fx.sourceKey, (key) => storage.publicUrl(key), { duration: 12, display: { frameCount: 2400, realFrameCount: 2400 } });
    outside.snapshots.set(fx.sourceKey, presented.snapshot);
    await pg`UPDATE studio_assets SET duration_seconds=12 WHERE id=${fx.sourceId}`;
    return { ...fx, presented };
  }

  it("XC01 pulls each window's VACE result into its derived key on the generate step's id and pins it on the execution", async () => {
    const fx = await seedLong();
    const body = plannedBody(fx, "video.expand", { frame: WIDER, ratio: "free", prompt: "" }, "expand");
    body.draft.source.mediaInfo.duration = 12;
    const runId = await admit(fx, body);
    outside.commitPoint.mockRejectedValueOnce(new Error("fixture stop before the commit"));
    await expect(pickUpLoopUntilCommit(runId)).rejects.toThrow("fixture stop before the commit");
    const steps = await modelSteps(pg, runId);
    expect(steps.map((step) => [step.endpoint, step.outcome])).toEqual([["wan-2.1-14b-vace", "done"], ["wan-2.1-14b-vace", "done"]]);
    const keys = fetchesOf(jobs, runId, "derived").map((request) => request.storageKey);
    expect(keys.map((key, at) => key.endsWith(`:${steps[at]!.id}`))).toEqual([true, true]);
    const pinned = await pinnedKeys(pg, "execution", runId);
    expect(keys.every((key) => pinned.includes(key))).toBe(true);
    // The later window is conditioned on the earlier window's result (frame_at).
    expect(jobs.submitted.filter((job) => recipeOf(job) === "frame_at")).toHaveLength(1);
  });

  it("MX03 a later expand window conditions VACE on a .png frame and its window and mask on .mp4", async () => {
    const fx = await seedLong();
    const body = plannedBody(fx, "video.expand", { frame: WIDER, ratio: "free", prompt: "" }, "expand");
    body.draft.source.mediaInfo.duration = 12;
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const submits = submitsTo(upstream, "vace");
    expect(submits).toHaveLength(2);
    expect(submits[1]!.body).toMatchObject({ video: expect.stringMatching(/\.mp4$/), mask_video: expect.stringMatching(/\.mp4$/), image: expect.stringMatching(/\.png$/) });
  });

  it("XC02 a window VACE refuses fails the run as expand_rejected and sends no later window", async () => {
    await upstream.close();
    upstream = await startWaveSpeed({ "/wavespeed-ai/wan-2.1-14b-vace": () => REFUSED });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedLong();
    const body = plannedBody(fx, "video.expand", { frame: WIDER, ratio: "free", prompt: "" }, "expand");
    body.draft.source.mediaInfo.duration = 12;
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("expand_rejected");
    expect(submitsTo(upstream, "vace")).toHaveLength(1);
    expect(jobs.submitted.filter((job) => recipeOf(job) === "frame_at")).toEqual([]);
    expect(jobs.submitted.filter((job) => recipeOf(job) === "model_composite")).toEqual([]);
    const { record } = await miniToolExecutionService.readMiniToolExecution(runId);
    expect(record.error).toEqual({ code: "mini_tool_failed", message: "expand_rejected", step: "generate" });
  });

  it("XC03 a window job failing for good opens no later window's work", async () => {
    jobs.answer = (job) => (recipeOf(job) === "model_window_mask" ? { failed: "tool_failed" } : "done");
    const fx = await seedLong();
    const body = plannedBody(fx, "video.expand", { frame: WIDER, ratio: "free", prompt: "" }, "expand");
    body.draft.source.mediaInfo.duration = 12;
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("tool_failed");
    expect(submitsTo(upstream, "vace")).toEqual([]);
    // The first window's mask job is retried up to its frozen retries; no later window's mask job opens.
    const masks = jobs.submitted.filter((job) => recipeOf(job) === "model_window_mask").map((job) => job.jobId);
    expect(masks.length).toBeGreaterThan(0);
    expect(masks.every((id) => id.startsWith(`${runId}:window_mask:0:a`))).toBe(true);
  });
});

/**
 * Every link-valued field a model was sent.
 * @param body - One submit's body.
 * @returns The field names and their links.
 */
function linksOf(body: Record<string, unknown>): [string, string][] {
  return Object.entries(body).flatMap(([field, value]) => (typeof value === "string" && value.startsWith("http") ? [[field, value] as [string, string]] : []));
}

// WaveSpeed's VACE reads an input's type from the end of its link and fails a work key ending ":a1" as "The job failed
// unexpectedly", while the same bytes under the key with ".mp4" appended run (inner#2048 §12.4 中间对象 key, real requests
// of 2026-11-08 and 2026-11-28). Every work object a model reads therefore ends in its file extension.
describe("the segment retake chain (inner#2262 design §4)", () => {
  it("RR01 makes the two stills beside the span, sends them with the plain prompt and whole seconds, composites the result back and stitches", async () => {
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.retake", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const stills = jobs.submitted.filter((job) => recipeOf(job) === "frame");
    expect(stills.map((job) => (job.outputs[0]!.recipe as { frameIndex: number }).frameIndex).sort((a, b) => a - b)).toEqual([99, 910]);
    for (const job of stills) expect(job.outputs[0]!.recipe).toMatchObject({ target: { width: 960, height: 540, pngBitDepth: 8, alpha: "none" } });
    const [submit] = submitsTo(upstream, "seedance");
    expect(submit!.body).toMatchObject({ prompt: "He waves.", duration: 4, resolution: "720p", generate_audio: false });
    expect(String(submit!.body.image)).toMatch(/\.png$/);
    expect(String(submit!.body.last_image)).toMatch(/\.png$/);
    const composites = jobs.submitted.filter((job) => recipeOf(job) === "model_composite");
    expect(composites.length).toBeGreaterThan(0);
    expect(composites[0]!.outputs[0]!.recipe).toMatchObject({ mode: "retake", range: { startFrame: 100, frameCount: 810 }, head: { frameIndex: 99 }, tail: { frameIndex: 910 } });
    expect(jobs.submitted.some((job) => recipeOf(job) === "stitch")).toBe(true);
  });

  it("RR02 a span that closes the video makes one still and sends no last image", async () => {
    const fx = await seedSource(pg, outside);
    const body = await requestFor("video.retake", fx);
    body.draft.params = { range: { start: 100, end: 1011 }, prompt: "He walks off." };
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    expect(jobs.submitted.filter((job) => recipeOf(job) === "frame")).toHaveLength(1);
    expect(submitsTo(upstream, "seedance")[0]!.body).not.toHaveProperty("last_image");
  });

  it("RR03 Seedance refusing the request fails the run as retake_rejected and opens no composite", async () => {
    await upstream.close();
    upstream = await startWaveSpeed({ [SUBMIT_PATH.seedance]: () => REFUSED });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.retake", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("retake_rejected");
    expect(jobs.submitted.filter((job) => recipeOf(job) === "model_composite")).toEqual([]);
  });

  it("RR04 a composite reporting model_output_mismatch fails the run as retake_model_failed and opens no stitch", async () => {
    jobs.answer = (job) => (recipeOf(job) === "model_composite" ? { failed: "model_output_mismatch" } : "done");
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor("video.retake", fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    // A result too short to place is the model not finishing, told as such (design §4.2).
    expect((await rowFailure(runId)).reason).toBe("retake_model_failed");
    expect(jobs.submitted.filter((job) => recipeOf(job) === "stitch")).toEqual([]);
  });
});

describe("every work object a model reads ends in its file extension (§12.4 中间对象 key)", () => {
  it.each([
    { tool: "video.remove-bg" as const, model: "removeBg" as const },
    { tool: "video.erase" as const, model: "eraser" as const },
    { tool: "video.expand" as const, model: "vace" as const },
    { tool: "video.retake" as const, model: "seedance" as const },
  ])("MX01 $tool sends $model only links ending in .mp4 or .png", async ({ tool, model }) => {
    const fx = await seedSource(pg, outside);
    const runId = await admit(fx, await requestFor(tool, fx));
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const submits = submitsTo(upstream, model);
    expect(submits.length).toBeGreaterThan(0);
    for (const { body } of submits) {
      const links = linksOf(body);
      expect(links.length).toBeGreaterThan(0);
      for (const [field, link] of links) expect(link, field).toMatch(/\.(mp4|png)$/);
    }
  });

  it("MX02 a tracked mask analysis sends SAM3 only links ending in .mp4", async () => {
    const fx = await seedSource(pg, outside);
    const tracked = trackedRequest(fx, { start: 200, end: 800 }, 200);
    const response = await post(app, fx, "/mini-tools/analyses", tracked);
    expect(response.status, await response.clone().text()).toBe(201);
    const { name, data } = await queuedJob(tracked.analysisRunId);
    expect(await untilEnded(pg, tracked.analysisRunId, () => runMiniToolAnalysisTask(jobLike(name, data), undefined, runMiniToolContainerAnalysis))).toBe("completed");
    const submits = submitsTo(upstream, "sam3");
    expect(submits.length).toBeGreaterThan(0);
    for (const { body } of submits) {
      const links = linksOf(body);
      expect(links.length).toBeGreaterThan(0);
      for (const [field, link] of links) expect(link, field).toMatch(/\.mp4$/);
    }
  });

});
