// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Planned video runs and tracked mask analyses on the payer's own WaveSpeed key (inner#1953, inner#2048, execution
 * design §12.4 账号自己的 key, §12.3 row 1, §12.7 后端集成):
 * - acceptance records the key row on the task (`key_id`) and holds only what we pay for (the container work); the quote
 *   is that hold;
 * - the worker reads the key by that row only when it sends or recovers a model ticket, so each model submit carries the
 *   payer's key, and a deployment with no WaveSpeed key of its own still runs;
 * - a key deleted after acceptance and before the pickup fails the run and the analysis as `account_key_missing`
 *   without sending; a key WaveSpeed refuses fails it as `account_key_failed`, and a later pickup reads the same stored
 *   code back;
 * - a key deleted after the last model step does not touch the run: it completes and only the container part is charged;
 * - a key deleted before the cost lookup records the model's consumption as `KEY_GONE` (missing, 0 credits under the key
 *   row) and the container part is charged as usual.
 *
 * Fixtures and external boundaries: `video-model-tools-fixtures.ts`.
 */

import { DelayedError } from "bullmq";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import type * as SharedModule from "@breatic/shared";
import { ceilToCreditCent, readTaskFailure, untilDeadline } from "@breatic/shared";
import { miniToolAnalysisService, runMiniToolSettlement, taskRepo } from "@breatic/domain";
import { runMiniToolExecutionTask } from "@worker/handlers/mini-tool/run-execution-task.js";
import { runMiniToolAnalysisTask } from "@worker/handlers/mini-tool/run-analysis-task.js";
import { runMiniToolContainerAnalysis } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { lookupMiniToolConsumption } from "@worker/handlers/mini-tool/lookup-consumption.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import type { FakeUpstream } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  KEY_REFUSED, MODEL, PAYER_KEY, configureCore, deletePayerKey, deployProvider, fetchStub, givePayerKey, holdsOf, jobLike, nodeRows,
  plannedBody, post, queuedJob, recipeOf, resetOutside, seedSource, startWaveSpeed, submitsTo, taskStatus, trackedRequest, untilEnded,
  type IngestJobs, type PlannedBody, type SourceFixture,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({ ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[], fetchUrl: vi.fn(), derived: vi.fn() }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest, fetchUrlToIngest: outside.fetchUrl }));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof DomainModule>();
  return { ...actual, backendUploadService: { ...actual.backendUploadService, transferUrlToDerived: outside.derived } };
});
// The cost lookups wait a millisecond rather than half a minute, so a suite drives the whole wait.
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof core>();
  return { ...actual, getNodeTaskConfig: () => ({ ...actual.getNodeTaskConfig(), cost_wait_delay_ms: 1 }) };
});

const realFetch = globalThis.fetch;
let pg: ReturnType<typeof core.createPgClient>;
let app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
let upstream: FakeUpstream;
let jobs: IngestJobs;

beforeAll(async () => {
  configureCore(); core.loadLocales(); core.initLogger("video-model-run-account-key");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "video-model-run-account-key", max: 6 });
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
 * Quote and admit a planned body through the real app.
 * @param fx - Who.
 * @param body - The request.
 * @returns The quote's answer.
 */
async function quoteThenAdmit(fx: SourceFixture, body: PlannedBody): Promise<{ credits: number; ownKey: boolean }> {
  const quoted = await post(app, fx, "/mini-tools/quote", body);
  expect(quoted.status, await quoted.clone().text()).toBe(200);
  const quote = ((await quoted.json()) as { data: { credits: number; ownKey: boolean } }).data;
  const admitted = await post(app, fx, "/mini-tools", body);
  expect(admitted.status, await admitted.clone().text()).toBe(201);
  return quote;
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
 * Drive a run's settlement as the settlement worker does, with its own consumption lookup, until nothing waits.
 * @param taskId - The run.
 * @throws {Error} When a round fails or the settlement never ends.
 */
async function settle(taskId: string): Promise<void> {
  for (let round = 0; round < 400; round += 1) {
    const wake = await taskRepo.waitingMiniToolSettlement(taskId);
    if (wake === null) return;
    const result = await runMiniToolSettlement({ taskId, settlementVersion: wake.settlementVersion }, (input) => lookupMiniToolConsumption(input, untilDeadline(Date.now() + 10_000)));
    if ("failure" in result && result.failure !== undefined) throw result.failure;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`The settlement of ${taskId} did not end`);
}

/** One usage row of a run's consumption. */
interface UsageRow { source: string; credits: number; key_id: string | null; cost_source: string | null }

/**
 * The usage rows the run's consumptions recorded.
 * @param taskId - The run.
 * @returns Them.
 */
async function usageOf(taskId: string): Promise<UsageRow[]> {
  return [...await pg<UsageRow[]>`SELECT u.source, u.credits::float8 AS credits, u.key_id, u.cost_source FROM agent_usage_records u
    JOIN task_upstream_steps s ON u.operation_key = s.output#>>'{miniToolConsumption,consumptionKey}'
    WHERE s.task_id=${taskId} ORDER BY u.source, u.created_at`];
}

/**
 * What the run was charged.
 * @param taskId - The run.
 * @returns Its billed credits.
 */
async function billed(taskId: string): Promise<number> {
  const [row] = await pg<{ billed: number | null }[]>`SELECT billed_credits::float8 AS billed FROM tasks WHERE id=${taskId}`;
  return row!.billed ?? 0;
}

/**
 * The key rows a task was accepted on.
 * @param taskId - The task.
 * @returns Its media key row.
 */
async function keyIdOf(taskId: string): Promise<string | null> {
  const [row] = await pg<{ key_id: string | null }[]>`SELECT key_id FROM tasks WHERE id=${taskId}`;
  return row!.key_id;
}

/**
 * The stored cause of a run's failed output node.
 * @param taskId - The run or analysis.
 * @returns The cause read back.
 */
async function rowFailure(taskId: string): Promise<ReturnType<typeof readTaskFailure>> {
  const rows = await nodeRows(pg, taskId);
  expect(rows.map((row) => row.status)).toEqual(["failed"]);
  return readTaskFailure(rows[0]!.error_message);
}

const WIDER = { x: -0.25, y: 0, width: 1.5, height: 1 };

describe("a run on the payer's key (§12.4 账号自己的 key)", () => {
  it("AK01 holds exactly its quote, sends each model call with the payer's key, records the model at 0 credits under the key row and charges only the container work", async () => {
    const fx = await seedSource(pg, outside);
    const keyId = await givePayerKey(fx.userId, [MODEL.removeBg]);
    const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
    const quote = await quoteThenAdmit(fx, body);
    expect(quote.ownKey).toBe(true);
    expect((await holdsOf(pg, body.run_id)).map((hold) => hold.amount)).toEqual([quote.credits]);
    expect(await keyIdOf(body.run_id)).toBe(keyId);
    expect(await untilEnded(pg, body.run_id, () => pickUpRun(body.run_id))).toBe("completed");
    expect(submitsTo(upstream, "removeBg").map((submit) => submit.authorization)).toEqual([`Bearer ${PAYER_KEY}`]);
    await settle(body.run_id);
    const usage = await usageOf(body.run_id);
    const model = usage.filter((row) => row.source === "model");
    expect(model.map((row) => ({ credits: row.credits, key_id: row.key_id }))).toEqual([{ credits: 0, key_id: keyId }]);
    const container = usage.filter((row) => row.source === "container");
    expect(container.length).toBeGreaterThan(0);
    expect(container.every((row) => row.key_id === null)).toBe(true);
    expect(await billed(body.run_id)).toBe(ceilToCreditCent(container.reduce((sum, row) => sum + row.credits, 0)));
    // No stored row holds the key itself.
    const [task] = await pg<{ text: string }[]>`SELECT row_to_json(t)::text AS text FROM tasks t WHERE id=${body.run_id}`;
    expect(task!.text).not.toContain(PAYER_KEY);
  });

  it("AK02 runs on the payer's key on a deployment with no WaveSpeed key of its own", async () => {
    deployProvider(upstream, false);
    const fx = await seedSource(pg, outside);
    await givePayerKey(fx.userId, [MODEL.removeBg]);
    const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
    await quoteThenAdmit(fx, body);
    expect(await untilEnded(pg, body.run_id, () => pickUpRun(body.run_id))).toBe("completed");
    expect(submitsTo(upstream, "removeBg").map((submit) => submit.authorization)).toEqual([`Bearer ${PAYER_KEY}`]);
  });

  it("AK03 fails as account_key_missing without sending when the key is deleted after acceptance and before the pickup", async () => {
    const fx = await seedSource(pg, outside);
    await givePayerKey(fx.userId, [MODEL.removeBg]);
    const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
    await quoteThenAdmit(fx, body);
    await deletePayerKey(pg, fx.userId);
    expect(await untilEnded(pg, body.run_id, () => pickUpRun(body.run_id))).toBe("failed");
    expect(await rowFailure(body.run_id)).toMatchObject({ reason: "account_key_missing", upstream: "wavespeed", keyOwner: fx.userId });
    expect(submitsTo(upstream, "removeBg")).toEqual([]);
  });

  it("AK04 fails as account_key_failed when WaveSpeed refuses the key, and a later pickup reads the same stored code", async () => {
    await upstream.close();
    upstream = await startWaveSpeed({ "/bria/fibo/video-background-remover": () => KEY_REFUSED });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside);
    await givePayerKey(fx.userId, [MODEL.removeBg]);
    const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
    await quoteThenAdmit(fx, body);
    // The first pickup loses its lock at the terminal commit: the step's end is stored, the run is not ended.
    const { name, data } = await queuedJob(body.run_id);
    const lost = { ...jobLike(name, data), extendLock: async () => 0 };
    for (let pickup = 0; pickup < 20 && submitsTo(upstream, "removeBg").length === 0; pickup += 1) {
      try { await runMiniToolExecutionTask(lost as unknown as Parameters<typeof runMiniToolExecutionTask>[0], "lost-lock-token"); } catch (error) { if (!(error instanceof StillRunning) && !(error instanceof DelayedError)) throw error; }
    }
    expect(await taskStatus(pg, body.run_id)).toBe("running");
    // Deleting the key now would read as account_key_missing if the failure were worked out again.
    await deletePayerKey(pg, fx.userId);
    expect(await untilEnded(pg, body.run_id, () => pickUpRun(body.run_id))).toBe("failed");
    expect(await rowFailure(body.run_id)).toMatchObject({ reason: "account_key_failed", upstream: "wavespeed", model: expect.any(String) });
    expect(submitsTo(upstream, "removeBg")).toHaveLength(1);
  });

  it("AK05 completes and charges only the container part when the key is deleted after the last model step and before the stitch is done", async () => {
    const fx = await seedSource(pg, outside);
    const keyId = await givePayerKey(fx.userId, [MODEL.vace]);
    const body = plannedBody(fx, "video.expand", { frame: WIDER, ratio: "free", prompt: "" }, "expand");
    await quoteThenAdmit(fx, body);
    let holdComposite = true;
    jobs.answer = (job) => (holdComposite && recipeOf(job) === "model_composite" ? "running" : "done");
    for (let pickup = 0; pickup < 30 && !jobs.submitted.some((job) => recipeOf(job) === "model_composite"); pickup += 1) {
      try { await pickUpRun(body.run_id); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    }
    expect(submitsTo(upstream, "vace")).toHaveLength(1);
    await deletePayerKey(pg, fx.userId);
    holdComposite = false;
    expect(await untilEnded(pg, body.run_id, () => pickUpRun(body.run_id))).toBe("completed");
    await settle(body.run_id);
    const usage = await usageOf(body.run_id);
    expect(usage.filter((row) => row.source === "model").map((row) => ({ credits: row.credits, key_id: row.key_id }))).toEqual([{ credits: 0, key_id: keyId }]);
    const container = usage.filter((row) => row.source === "container");
    expect(await billed(body.run_id)).toBe(ceilToCreditCent(container.reduce((sum, row) => sum + row.credits, 0)));
  });

  it("AK06 records the model's consumption as KEY_GONE at 0 credits under the key row and charges the container part when the key is deleted before the cost lookup", async () => {
    // WaveSpeed has no bill yet when the step ends, so its cost is left to the follow-up lookup.
    await upstream.close();
    upstream = await startWaveSpeed({ "/billings/search": () => ({ status: 200, body: { code: 200, data: { items: [] } } }) });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside);
    const keyId = await givePayerKey(fx.userId, [MODEL.removeBg]);
    const body = plannedBody(fx, "video.remove-bg", {}, "remove-bg");
    await quoteThenAdmit(fx, body);
    expect(await untilEnded(pg, body.run_id, () => pickUpRun(body.run_id))).toBe("completed");
    const billingSearchesBefore = upstream.seen.filter((seen) => seen.path === "/billings/search").length;
    await deletePayerKey(pg, fx.userId);
    await settle(body.run_id);
    // The payer's key is gone, so its billing is never asked with any key.
    expect(upstream.seen.filter((seen) => seen.path === "/billings/search").length).toBe(billingSearchesBefore);
    const usage = await usageOf(body.run_id);
    expect(usage.filter((row) => row.source === "model").map((row) => ({ credits: row.credits, key_id: row.key_id, cost_source: row.cost_source })))
      .toEqual([{ credits: 0, key_id: keyId, cost_source: "missing" }]);
    const container = usage.filter((row) => row.source === "container");
    expect(container.length).toBeGreaterThan(0);
    expect(await billed(body.run_id)).toBe(ceilToCreditCent(container.reduce((sum, row) => sum + row.credits, 0)));
    expect((await holdsOf(pg, body.run_id)).map((hold) => hold.status)).toEqual(["released"]);
  });
});

describe("a tracked mask analysis on the payer's key (§12.3, §12.4 账号自己的 key)", () => {
  it("AK07 fails as account_key_missing on the record and the host row when the key is deleted after acceptance and before the pickup", async () => {
    const fx = await seedSource(pg, outside);
    await givePayerKey(fx.userId, [MODEL.sam3]);
    const request = trackedRequest(fx, { start: 0, end: 1000 }, 500);
    const quoted = await post(app, fx, "/mini-tools/analyses/quote", request);
    expect(quoted.status, await quoted.clone().text()).toBe(200);
    expect(((await quoted.json()) as { data: { ownKey: boolean } }).data.ownKey).toBe(true);
    const admitted = await post(app, fx, "/mini-tools/analyses", request);
    expect(admitted.status, await admitted.clone().text()).toBe(201);
    await deletePayerKey(pg, fx.userId);
    const { name, data } = await queuedJob(request.analysisRunId);
    expect(await untilEnded(pg, request.analysisRunId, () => runMiniToolAnalysisTask(jobLike(name, data), undefined, runMiniToolContainerAnalysis))).toBe("failed");
    const record = await miniToolAnalysisService.get(request.analysisRunId, fx.userId);
    expect(record.error?.code).toBe("account_key_missing");
    expect(readTaskFailure(String(record.error?.message))).toMatchObject({ reason: "account_key_missing", upstream: "wavespeed", keyOwner: fx.userId });
    expect(await rowFailure(request.analysisRunId)).toMatchObject({ reason: "account_key_missing", upstream: "wavespeed" });
    expect(submitsTo(upstream, "sam3")).toEqual([]);
  });

  it("AK08 sends each SAM3 clip with the payer's key on a deployment with no WaveSpeed key", async () => {
    deployProvider(upstream, false);
    const fx = await seedSource(pg, outside);
    await givePayerKey(fx.userId, [MODEL.sam3]);
    const request = trackedRequest(fx, { start: 0, end: 1000 }, 500);
    const admitted = await post(app, fx, "/mini-tools/analyses", request);
    expect(admitted.status, await admitted.clone().text()).toBe(201);
    const { name, data } = await queuedJob(request.analysisRunId);
    expect(await untilEnded(pg, request.analysisRunId, () => runMiniToolAnalysisTask(jobLike(name, data), undefined, runMiniToolContainerAnalysis))).toBe("completed");
    expect(submitsTo(upstream, "sam3").map((submit) => submit.authorization)).toEqual([`Bearer ${PAYER_KEY}`, `Bearer ${PAYER_KEY}`]);
  });
});
