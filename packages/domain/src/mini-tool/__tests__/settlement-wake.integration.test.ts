// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import crypto from "node:crypto";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createPgClient, initCore } from "@breatic/core";
import { miniToolConsumptionKey } from "@breatic/shared/mini-tools";
import * as domain from "@domain/index.js";
import type { MiniToolConsumptionRecord, MiniToolSettlement } from "@domain/mini-tool/consumption.types.js";

interface Fixture { taskId: string; stepId: string; jobId: string; fact: MiniToolConsumptionRecord; settlement: MiniToolSettlement; plan: { deadlineAt: number } }
interface Row { result: { settlement?: MiniToolSettlement & { wakeRequested?: boolean } }; billed_at: string | null }
interface Woken { taskId: string; settlementVersion: number }

let pg: ReturnType<typeof createPgClient>;
const PAST = "2026-10-24T09:03:03.100001Z";
const FUTURE = "2099-01-01T00:00:00.000000Z";
const RAW = { wallMs: 1000, cpuUsec: null };
const SLACK_MS = 5_000;

beforeAll(() => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false" });
  pg = createPgClient(inject("DATABASE_URL"), { name: "mini-tool-wake-fixtures", max: 4 });
});
afterAll(async () => { await pg.end(); });

/**
 * Reach a production entry through the public domain index without a load-time missing export.
 * @param name - The required domain export.
 * @param input - Its request.
 * @returns Its answer.
 * @throws {Error} When the export is absent or rejects the request.
 */
async function invoke<T>(name: string, input: unknown): Promise<T> {
  const fn: unknown = Reflect.get(domain, name);
  expect(fn, `domain exports ${name}`).toBeTypeOf("function");
  return (fn as (value: unknown) => Promise<T>)(input);
}

/**
 * Wake a run's settlement as the completion pull loop does for one planned-job message.
 * @param taskId - The waiter's job id, which is the run's task id for planned runs.
 * @param jobId - The message's objectId, the plan job id named by the consumption identity.
 * @returns The new settlement version to enqueue, or null when the wake changed nothing.
 * @throws {Error} When the export is absent or persistence fails.
 */
async function wake(taskId: string, jobId: string): Promise<Woken | null> {
  return invoke("wakeMiniToolSettlement", { taskId, jobId });
}

/**
 * Seed a failed planned run with one container consumption pending on its report.
 * @param period - Overrides of the seeded settlement period.
 * @returns Its persisted identity.
 * @throws {Error} When fixture insertion fails.
 */
async function seed(period: Partial<MiniToolSettlement> = {}): Promise<Fixture> {
  const taskId = crypto.randomUUID(); const stepId = crypto.randomUUID();
  const userId = crypto.randomUUID(); const studioId = crypto.randomUUID(); const projectId = crypto.randomUUID();
  const inputId = crypto.randomUUID(); const jobId = `original:${taskId}`;
  const plan = { schemaVersion: 2, jobId, containerClass: "MiniToolContainerStd1", deadlineAt: Date.parse("2026-10-24T11:03:03.100001Z"), waiter: { queue: "tasks", jobId: taskId },
    limits: { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 },
    inputs: [{ inputId, storageKey: "original/input.mp4" }],
    outputs: [{ outputIndex: 0, storageKey: "original/frame.png", contentType: "image/png", recipe: { kind: "frame", inputId, grid: { fps: { numerator: 25, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 96, realFrameCount: 96 }, source: { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1, allKeyframes: false } }, frameIndex: 42, target: { width: 32, height: 18, colorMatrix: "bt709", toneMap: "none", pngBitDepth: 8, alpha: "none" } } }] };
  const identity = { kind: "container", containerClass: plan.containerClass, jobId, chunkIndex: 0 } as const;
  const fact: MiniToolConsumptionRecord = {
    schemaVersion: 1, consumptionKey: await miniToolConsumptionKey({ taskId, stepId, identity }), identity,
    state: "pending", creditMultiplier: 2, chargeTo: "user", costUsd: null, costSource: null, raw: null, credits: null,
    containerPricing: { configVersion: "first-price", size: { vcpu: 0.5, memory_gib: 4, disk_gb: 8 }, prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 } },
  };
  const settlement: MiniToolSettlement = { version: 7, state: "waiting", pendingConsumptionKeys: [fact.consumptionKey], nextAttemptAt: FUTURE, leaseToken: null, leaseUntil: null, lastError: null, consumptionSetComplete: true, ...period };
  await pg`INSERT INTO users (id,email,email_verified) VALUES (${userId},${`${userId}@example.test`},true)`;
  await pg`INSERT INTO studios (id,created_by_user_id,slug,type,name) VALUES (${studioId},${userId},${`w-${studioId}`},'team','Wake')`;
  await pg`INSERT INTO projects (id,studio_id,created_by_user_id,slug,name) VALUES (${projectId},${studioId},${userId},${`w-${projectId}`},'Wake')`;
  await pg`INSERT INTO tasks (id,user_id,project_id,space_id,task_type,mode,source,status,params,result) VALUES
    (${taskId},${userId},${projectId},${crypto.randomUUID()},'mini_tool_analysis','append','mini_tool','failed',
    ${pg.json({ deadlineAt: "2026-10-24T11:03:03.100001Z" })},${pg.json({ settlement: { ...settlement } })})`;
  await pg`INSERT INTO task_upstream_steps (id,task_id,position,kind,endpoint,status,output) VALUES
    (${stepId},${taskId},0,'container_job',${plan.containerClass},'done',${pg.json({ miniToolConsumption: { ...fact }, miniToolPlanJob: plan })})`;
  return { taskId, stepId, jobId, fact, settlement, plan };
}

/**
 * Add a second container consumption after the seeded one in step order.
 * @param f - The owning run.
 * @returns The second attempt's plan job id.
 * @throws {Error} When fixture insertion fails.
 */
async function addSibling(f: Fixture): Promise<string> {
  const stepId = crypto.randomUUID(); const jobId = `second:${f.taskId}`;
  const identity = { ...f.fact.identity, jobId, chunkIndex: 1 };
  const fact = { ...f.fact, identity, consumptionKey: await miniToolConsumptionKey({ taskId: f.taskId, stepId, identity }) };
  await pg`INSERT INTO task_upstream_steps (id,task_id,position,kind,endpoint,status,output) VALUES
    (${stepId},${f.taskId},1,'container_job','MiniToolContainerStd1','done',${pg.json({ miniToolConsumption: fact, miniToolPlanJob: { ...f.plan, jobId } })})`;
  await pg`UPDATE tasks SET result=jsonb_set(result,'{settlement,pendingConsumptionKeys}',${pg.json([f.fact.consumptionKey, fact.consumptionKey])}) WHERE id=${f.taskId}`;
  return jobId;
}

/**
 * Overwrite the settlement period, including fields the schema does not accept yet.
 * @param f - The owning run.
 * @param patch - The fields to set.
 * @returns Nothing.
 * @throws {Error} When the SQL update fails.
 */
async function setPeriod(f: Fixture, patch: Record<string, unknown>): Promise<void> {
  await pg`UPDATE tasks SET result=jsonb_set(result,'{settlement}',(result->'settlement') || ${pg.json(patch)}) WHERE id=${f.taskId}`;
}

/**
 * Read the run's task row through an independent pool.
 * @param f - The owning run.
 * @returns Its result and billing guard.
 * @throws {Error} When the row is missing.
 */
async function row(f: Fixture): Promise<Row> {
  const [task] = await pg<Row[]>`SELECT result,billed_at::text FROM tasks WHERE id=${f.taskId}`;
  if (!task) throw new Error("Missing wake fixture");
  return task;
}

/**
 * Mark the seeded consumption known so the runner records it without a lookup.
 * @param f - The owning run.
 * @returns Nothing.
 * @throws {Error} When the SQL update fails.
 */
async function markKnown(f: Fixture): Promise<void> {
  const known = { ...f.fact, state: "known", costUsd: 0.000055, costSource: "computed", raw: RAW };
  await pg`UPDATE task_upstream_steps SET output=output || ${pg.json({ miniToolConsumption: known })} WHERE id=${f.stepId}`;
}

describe("a planned-job completion message wakes the run's settlement", () => {
  it.each(["12345", "not-a-uuid", ""])("does nothing for a waiter job id that is not a task uuid: %j", async (taskId) => {
    await expect(wake(taskId, "anything")).resolves.toBeNull();
  });

  it("does nothing for a task that does not exist", async () => {
    await expect(wake(crypto.randomUUID(), "original:missing")).resolves.toBeNull();
  });

  it("does nothing for a task with no settlement", async () => {
    const f = await seed(); await pg`UPDATE tasks SET result=result - 'settlement' WHERE id=${f.taskId}`;
    const before = await row(f);
    await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect(await row(f)).toEqual(before);
  });

  it("does nothing for an already billed run", async () => {
    const f = await seed(); await pg`UPDATE tasks SET billed_at=now() WHERE id=${f.taskId}`;
    const before = await row(f);
    await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect(await row(f)).toEqual(before);
  });

  it.each(["settled", "idle"] as const)("does nothing for a %s settlement", async (state) => {
    const f = await seed({ state, nextAttemptAt: null });
    const before = await row(f);
    await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect(await row(f)).toEqual(before);
  });

  it("pulls a waiting settlement forward to now when the message names its next unrecorded read", async () => {
    const f = await seed();
    const woken = await wake(f.taskId, f.jobId);
    expect(woken).toMatchObject({ taskId: f.taskId, settlementVersion: 8 });
    const settlement = (await row(f)).result.settlement!;
    expect(settlement).toMatchObject({ version: 8, state: "waiting" });
    expect(Date.parse(settlement.nextAttemptAt!)).toBeLessThanOrEqual(Date.now() + SLACK_MS);
    // The returned version is the one a settlement job can claim at once.
    expect(await invoke("claimMiniToolSettlement", { taskId: f.taskId, settlementVersion: 8 })).not.toBeNull();
  });

  it("only moves the next attempt earlier, never later", async () => {
    const f = await seed({ nextAttemptAt: PAST });
    const before = await row(f);
    await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect(await row(f)).toEqual(before);
  });

  it("does nothing when the message names a consumption that is not the next read", async () => {
    const f = await seed(); const second = await addSibling(f);
    const before = await row(f);
    await expect(wake(f.taskId, second)).resolves.toBeNull();
    expect(await row(f)).toEqual(before);
  });

  it("does nothing when the message names a consumption that is already recorded", async () => {
    const f = await seed(); await addSibling(f);
    const recorded = { ...f.fact, state: "recorded", costUsd: 0.000055, costSource: "computed", raw: RAW, credits: 0.01 };
    await pg`UPDATE task_upstream_steps SET output=output || ${pg.json({ miniToolConsumption: recorded })} WHERE id=${f.stepId}`;
    const before = await row(f);
    await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect(await row(f)).toEqual(before);
  });

  it("adds no reads when the same message is delivered again", async () => {
    const f = await seed();
    expect(await wake(f.taskId, f.jobId)).toMatchObject({ settlementVersion: 8 });
    const once = await row(f);
    for (let attempt = 0; attempt < 3; attempt += 1) await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect(await row(f)).toEqual(once);
  });

  it("marks a settlement holding its lease so the lease end schedules the next read now", async () => {
    const f = await seed({ nextAttemptAt: PAST });
    expect(await invoke("claimMiniToolSettlement", { taskId: f.taskId, settlementVersion: 7 })).not.toBeNull();
    await expect(wake(f.taskId, f.jobId)).resolves.toBeNull();
    expect((await row(f)).result.settlement).toMatchObject({ state: "checking", version: 7, wakeRequested: true });
  });

  it("marks a settlement holding its lease when the run closes its call set", async () => {
    const f = await seed({ nextAttemptAt: PAST, consumptionSetComplete: false });
    expect(await invoke("claimMiniToolSettlement", { taskId: f.taskId, settlementVersion: 7 })).not.toBeNull();
    await domain.completeMiniToolConsumptionSet(f.taskId);
    expect((await row(f)).result.settlement).toMatchObject({ state: "checking", consumptionSetComplete: true, wakeRequested: true });
  });
});

describe("a lease ends by clearing the wake mark", () => {
  it("schedules the next read now when the attempt was still running and a wake arrived during the read", async () => {
    const f = await seed({ nextAttemptAt: PAST });
    const finalCheck = Date.parse(FUTURE);
    const lookup = vi.fn(async (): Promise<domain.MiniToolConsumptionLookup> => {
      await wake(f.taskId, f.jobId);
      return { state: "pending", reason: "container-report-pending", resumeAt: finalCheck } as unknown as domain.MiniToolConsumptionLookup;
    });
    await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: 7 }, lookup);
    const settlement = (await row(f)).result.settlement!;
    expect(settlement).toMatchObject({ state: "waiting", version: 8, wakeRequested: false });
    expect(Date.parse(settlement.nextAttemptAt!)).toBeLessThanOrEqual(Date.now() + SLACK_MS);
  });

  it("sleeps to the running attempt's final check when no wake arrived during the read", async () => {
    const f = await seed({ nextAttemptAt: PAST });
    const finalCheck = Date.parse("2099-01-01T00:00:00.000Z");
    const lookup = vi.fn(async () => ({ state: "pending", reason: "container-report-pending", resumeAt: finalCheck }) as unknown as domain.MiniToolConsumptionLookup);
    await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: 7 }, lookup);
    const settlement = (await row(f)).result.settlement!;
    expect(settlement).toMatchObject({ state: "waiting", version: 8, wakeRequested: false });
    expect(Date.parse(settlement.nextAttemptAt!)).toBe(finalCheck);
  });

  it("clears the mark when the read records the consumption", async () => {
    const f = await seed({ nextAttemptAt: PAST }); await markKnown(f);
    const lookup = vi.fn(async () => { throw new Error("a known consumption needs no lookup"); });
    await setPeriod(f, { wakeRequested: true });
    await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: 7 }, lookup);
    expect((await row(f)).result.settlement).toMatchObject({ version: 8, wakeRequested: false });
  });

  it("clears the mark when an expired lease is recovered", async () => {
    const f = await seed({ state: "checking", leaseToken: "expired", leaseUntil: PAST, nextAttemptAt: PAST });
    await setPeriod(f, { wakeRequested: true });
    await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: 7 }, vi.fn());
    expect((await row(f)).result.settlement).toMatchObject({ state: "waiting", version: 8, wakeRequested: false });
  });

  it("clears the mark when the run settles", async () => {
    const f = await seed({ nextAttemptAt: PAST, pendingConsumptionKeys: [] });
    const recorded = { ...f.fact, state: "recorded", costUsd: 0, costSource: "computed", raw: RAW, credits: 0 };
    await pg`UPDATE task_upstream_steps SET output=output || ${pg.json({ miniToolConsumption: recorded })} WHERE id=${f.stepId}`;
    await setPeriod(f, { wakeRequested: true });
    const result = await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: 7 }, vi.fn());
    expect(result.charge).toMatchObject({ state: "settled" });
    expect((await row(f)).result.settlement).toMatchObject({ state: "settled", wakeRequested: false });
  });
});

describe("a failed read is recorded as known zero", () => {
  it.each([
    ["transport failure after the HTTP layer's three sends", new Error("fetch failed")],
    ["a 4xx refusal", new Error("Ingest answered 404")],
    ["a report that breaks the contract", new Error("Invalid plan job report")],
    ["a consumption identity that differs from its request", new Error("Consumption identity differs from its original container request")],
  ])("records %s as known zero once and reads it no more", async (_name, error) => {
    const f = await seed({ nextAttemptAt: PAST }); const lookup = vi.fn(async () => { throw error; });
    const result = await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: 7 }, lookup);
    expect(result.failure).toBe(error);
    const [step] = await pg<{ fact: MiniToolConsumptionRecord }[]>`SELECT output->'miniToolConsumption' AS fact FROM task_upstream_steps WHERE id=${f.stepId}`;
    expect(step!.fact).toMatchObject({ state: "recorded", costUsd: 0, raw: { reason: "lookup_failed" } });
    expect((await row(f)).result.settlement).toMatchObject({ state: "waiting", version: 8, pendingConsumptionKeys: [] });
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe("settlement charges once under any interleaving", () => {
  it("charges exactly once whatever order wakes, duplicate wakes, closing the set and settlement runs arrive in", async () => {
    type Step = "wake" | "close" | "run";
    await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom<Step>("wake", "close", "run"), { minLength: 1, maxLength: 8 }), async (steps) => {
      const f = await seed({ consumptionSetComplete: false });
      const lookup = vi.fn(async (): Promise<domain.MiniToolConsumptionLookup> => ({ state: "known", costUsd: 0.000055, costSource: "computed", raw: RAW }));
      let charges = 0;
      /**
       * Run the settlement at its current committed version.
       * @returns Nothing.
       */
      const runCurrent = async (): Promise<void> => {
        const version = (await row(f)).result.settlement?.version ?? 0;
        const result = await domain.runMiniToolSettlement({ taskId: f.taskId, settlementVersion: version }, lookup);
        if (result.charge?.state === "settled" && result.charge.first) charges += 1;
      };
      for (const step of steps) {
        if (step === "wake") await wake(f.taskId, f.jobId);
        else if (step === "close") await domain.completeMiniToolConsumptionSet(f.taskId);
        else await runCurrent();
      }
      await domain.completeMiniToolConsumptionSet(f.taskId);
      await pg`UPDATE tasks SET result=jsonb_set(result,'{settlement,nextAttemptAt}',to_jsonb(${PAST}::text)) WHERE id=${f.taskId} AND result->'settlement'->>'state'='waiting'`;
      for (let round = 0; round < 6 && (await row(f)).billed_at === null; round += 1) await runCurrent();
      expect(charges).toBe(1);
      expect((await row(f)).billed_at).not.toBeNull();
      expect(lookup).toHaveBeenCalledTimes(1);
    }), { numRuns: 12 });
  });
});
