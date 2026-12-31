// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The deployment drill for pausing new generation (inner#2522, design 5.3 and 7): pause, keep pressing generate
 * while the runs accepted before the pause finish, wait for `status().idle`, resume. Real Postgres, Redis and BullMQ
 * through the real Hono app, payments on. No worker runs: an accepted run is finished the way the worker finishes
 * one, through the running-task gate, `markCompletedAndBill` and `settleCharge`, with no upstream call.
 *
 * `status()` counts every open run in the database, and earlier files leave theirs behind, so the drill first ends
 * what no case of its own owns.
 */

import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import crypto from "node:crypto";
import postgres from "postgres";
import { Queue } from "bullmq";
import type { Hono } from "hono";
import { generationAdmissionRepo, initCore, loadLocales } from "@breatic/core";
import { creditLotService, generationAdmissionControl, runningSlotService, taskService } from "@breatic/domain";
import { PAYMENTS_ON, request, seedAccount, type Account } from "./paid-account-fixtures.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;
/** Every job any queue accepted, by the project its data names, and when. */
const added: Array<{ projectId: string | undefined; at: number }> = [];

beforeAll(async () => {
  initCore(PAYMENTS_ON);
  loadLocales();
  initConfiguredProvider();
  sql = postgres(inject("DATABASE_URL"), { max: 6, prepare: false, connection: { application_name: "generation-admission-drill-test" } });
  app = (await import("@server/app.js")).createApp();
  const original = Queue.prototype.add;
  vi.spyOn(Queue.prototype, "add").mockImplementation(async function (this: Queue, ...args: Parameters<Queue["add"]>) {
    added.push({ projectId: (args[1] as { projectId?: string } | undefined)?.projectId, at: Date.now() });
    return original.apply(this, args);
  });
  await generationAdmissionRepo?.resume("test-setup");
});

afterAll(async () => {
  await generationAdmissionRepo?.resume("test-cleanup");
  vi.restoreAllMocks();
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

/**
 * Press generate once on a fresh node.
 * @param a - Who, where.
 * @returns The answer.
 */
function generate(a: Account): Promise<Response> {
  return request(app, a.cookie, "POST", "/canvas/tasks", {
    project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: crypto.randomUUID(),
    task_type: "image", model: "flux-schnell", params: { prompt: "a cat" },
  });
}

/**
 * Finish an accepted run the way the worker does once its result is stored, and settle its charge.
 * @param a - Whose run.
 * @param taskId - The run.
 * @param amount - What it costs, its hold.
 * @returns Nothing.
 */
async function finish(a: Account, taskId: string, amount: number): Promise<void> {
  expect((await runningSlotService.startWithinLimit({ id: taskId, jobId: taskId })).outcome).toBe("started");
  const charge = { actorUserId: a.userId, projectId: a.projectId, amount, releaseHold: taskId };
  expect(await taskService.markCompletedAndBill(taskId, { outputs: [{ value: `done-${taskId}` }] }, amount, 10, charge)).toBe(true);
  const [requested] = await sql<Array<{ id: string }>>`select id from credit_charge_requests where reference_id = ${taskId}`;
  await creditLotService.settleCharge(requested!.id);
}

/**
 * End every open run no case of this file owns, so `status()` counts only the drill's.
 * @param keep - The drill's own task ids.
 * @returns Nothing.
 */
async function endForeignOpenWork(keep: readonly string[]): Promise<void> {
  await sql`update tasks set status = 'cancelled' where status in ('pending', 'running') and not (id = any(${keep}::uuid[]))`;
  await sql`update timeline_executions set status = 'cancelled' where deleted_at is null and status in ('queued', 'running', 'awaiting_landing', 'cancelling')`;
  await sql`update media_understanding_operations set status = 'cancelled' where deleted_at is null and status in ('queued', 'running', 'blocked')`;
}

describe("the deployment drill", () => {
  it("finishes and charges the runs accepted before the pause, refuses and charges nothing new, reaches idle, and admits again after the resume", async () => {
    const credits = 10_000;
    const a = await seedAccount(sql, { credits });
    const accepted: Array<{ id: string; hold: number }> = [];
    for (let n = 0; n < 5; n += 1) {
      const res = await generate(a);
      expect(res.status, await res.clone().text()).toBe(201);
      const { task_id: id } = ((await res.json()) as { data: { task_id: string } }).data;
      const [hold] = await sql<Array<{ amount: string }>>`select amount::text as amount from credit_holds where reference_id = ${id} and status = 'held'`;
      accepted.push({ id, hold: Number(hold!.amount) });
    }
    await endForeignOpenWork(accepted.map((run) => run.id));

    const paused = await generationAdmissionControl.pause("drill");
    expect(paused).toMatchObject({ paused: true, pausedBy: "drill", alreadyPaused: false });
    const pausedAt = Date.now();
    expect((await generationAdmissionControl.status()).counts.openTasks).toBe(accepted.length);

    // New presses keep arriving while the accepted runs finish one by one.
    let finishing = true;
    const refusals: number[] = [];
    const submitter = (async () => {
      while (finishing || refusals.length < 10) {
        const res = await generate(a);
        refusals.push(res.status);
        if (res.status === 503) expect(((await res.json()) as { error: { reason: string } }).error.reason).toBe("generation_paused");
      }
    })();
    try {
      for (const run of accepted) await finish(a, run.id, run.hold);
    } finally {
      finishing = false;
      await submitter;
    }

    expect(refusals.every((status) => status === 503), JSON.stringify(refusals)).toBe(true);
    const tasks = await sql<Array<{ id: string; status: string }>>`select id, status from tasks where project_id = ${a.projectId} order by created_at`;
    expect(tasks.map((task) => task.id).sort()).toEqual(accepted.map((run) => run.id).sort());
    expect(tasks.every((task) => task.status === "completed")).toBe(true);
    expect(await sql`select status, count(*)::int as n from credit_holds where studio_id = ${a.studioId} group by status`).toEqual([{ status: "released", n: accepted.length }]);
    expect(await sql`select status, count(*)::int as n from credit_charge_requests where reference_id = any(${accepted.map((run) => run.id)}) group by status`).toEqual([{ status: "settled", n: accepted.length }]);
    const spent = accepted.reduce((sum, run) => sum + run.hold, 0);
    const [lot] = await sql<Array<{ remaining: string }>>`select sum(remaining_credits)::text as remaining from credit_lots where designated_studio_id = ${a.studioId}`;
    expect(Number(lot!.remaining)).toBeCloseTo(credits - spent, 6);
    expect(added.filter((job) => job.projectId === a.projectId && job.at >= pausedAt)).toEqual([]);

    // A consumer lease left by an earlier file lapses on its own, within one lease.
    await vi.waitFor(async () => expect((await generationAdmissionControl.status()).idle).toBe(true), { timeout: 30_000, interval: 250 });
    const idle = await generationAdmissionControl.status();
    expect(idle).toMatchObject({ paused: true, pausedBy: "drill" });
    expect(idle.counts).toEqual({ openTasks: 0, openTimelineExecutions: 0, openLongMediaOperations: 0, activeAgentRuns: 0, activeTextToolRuns: 0 });

    expect(await generationAdmissionControl.resume("drill")).toMatchObject({ paused: false, wasPaused: true });
    const again = await generate(a);
    expect(again.status, await again.clone().text()).toBe(201);
    expect((await generationAdmissionControl.status()).counts.openTasks).toBe(1);
  });

  it("counts every press accepted while pauses and presses race, and refuses every press after the pause returns", async () => {
    const a = await seedAccount(sql, { credits: 10_000 });
    const answers = await Promise.all([
      ...Array.from({ length: 6 }, () => generate(a).then((res) => ({ kind: "press" as const, status: res.status }))),
      ...Array.from({ length: 3 }, (_, n) => generationAdmissionControl.pause(`race-${n}`).then(() => ({ kind: "pause" as const, status: 0 }))),
    ]);
    const presses = answers.filter((answer) => answer.kind === "press");
    expect(presses.every((answer) => answer.status === 201 || answer.status === 503), JSON.stringify(presses)).toBe(true);
    const admitted = presses.filter((answer) => answer.status === 201).length;
    const [row] = await sql<Array<{ tasks: number; held: number }>>`select
      (select count(*)::int from tasks where project_id = ${a.projectId} and status = 'pending') as tasks,
      (select count(*)::int from credit_holds where studio_id = ${a.studioId} and status = 'held') as held`;
    expect(row).toEqual({ tasks: admitted, held: admitted });
    expect(await sql`select count(*)::int as n from generation_admission_pauses where resumed_at is null and deleted_at is null`).toEqual([{ n: 1 }]);
    expect((await generate(a)).status).toBe(503);
    await generationAdmissionControl.resume("race");
  });
});
