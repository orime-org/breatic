// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `POST /canvas/tasks` asking for N results (inner#2037, acceptance A2 and A3).
 *
 * The body carries `output_count`, one of 1, 2 or 4 (1 when absent); any other
 * value is refused by validation like every other malformed field. A run
 * asking for N is still ONE task: one `tasks` row, one queued job and one
 * `node_tasks` row for its node, with the count written into the task's params
 * as `output_count`. It holds N times the single-result estimate, settled to
 * the cent, and a balance that does not cover that is refused with the
 * existing insufficient-credits sentence, leaving nothing behind.
 *
 * Real Postgres, Redis and BullMQ through the real Hono app, payments on, the
 * same setup as the credit admission order suite. No worker runs, so a queued
 * job stays waiting.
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
import type { Hono } from "hono";
import { createQueue, initCore, loadLocales } from "@breatic/core";
import { ceilToCreditCent, formatCredits, t } from "@breatic/shared";
import { PAYMENTS_ON, request, seedAccount, type Account } from "./paid-account-fixtures.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;
let queue: ReturnType<typeof createQueue>;
/** The hold of one run asking for a single result. */
let single = 0;

const MODEL = "flux-schnell";
/** A sound-effect model, a run of the audio task type (music and sound effects). */
const SFX_MODEL = "sfx-1.6-text-to-audio";
/** A speech model, a run of the tts task type. */
const TTS_MODEL = "minimax-speech-2.8-hd";

beforeAll(async () => {
  initCore(PAYMENTS_ON);
  loadLocales();
  initConfiguredProvider();
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false, connection: { application_name: "multiple-results-submit-test" } });
  app = (await import("@server/app.js")).createApp();
  queue = createQueue("tasks");
  const a = await seedAccount(sql, { credits: 10_000 });
  const res = await press(a, crypto.randomUUID());
  expect(res.status, await res.clone().text()).toBe(201);
  const [hold] = await sql<{ amount: string }[]>`select amount::text as amount from credit_holds where reference_id = ${await taskIdOf(res)}`;
  single = Number(hold!.amount);
  expect(single).toBeGreaterThan(0);
});

afterAll(async () => {
  await queue?.close();
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

/**
 * Submit one overwrite generation on a node.
 * @param a - Where.
 * @param nodeId - The node.
 * @param outputCount - The body's `output_count`; left out when undefined.
 * @returns The answer.
 */
function press(a: Account, nodeId: string, outputCount?: unknown): Promise<Response> {
  const body: Record<string, unknown> = {
    project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: nodeId,
    task_type: "image", model: MODEL, params: { prompt: "a cat" },
  };
  if (outputCount !== undefined) body.output_count = outputCount;
  return request(app, a.cookie, "POST", "/canvas/tasks", body);
}

/**
 * Submit one overwrite generation of any task type on a new node.
 * @param a - Where.
 * @param taskType - The task type.
 * @param model - The model.
 * @param params - Its params.
 * @param outputCount - The body's `output_count`; left out when undefined.
 * @returns The answer.
 */
function pressRun(a: Account, taskType: string, model: string, params: Record<string, unknown>, outputCount?: number): Promise<Response> {
  return request(app, a.cookie, "POST", "/canvas/tasks", {
    project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: crypto.randomUUID(),
    task_type: taskType, model, params, ...(outputCount !== undefined && { output_count: outputCount }),
  });
}

/**
 * The task id of a 201 answer.
 * @param res - The answer.
 * @returns Its `task_id`.
 */
async function taskIdOf(res: Response): Promise<string> {
  return ((await res.json()) as { data: { task_id: string } }).data.task_id;
}

/**
 * Assert the project holds no task, no node row and no held credits.
 * @param a - Which project.
 */
async function expectNothingLeft(a: Account): Promise<void> {
  expect(await sql`select id from tasks where project_id = ${a.projectId}`).toEqual([]);
  expect(await sql`select id from node_tasks where project_id = ${a.projectId}`).toEqual([]);
  expect(await sql`select reference_id from credit_holds where studio_id = ${a.studioId} and status = 'held'`).toEqual([]);
}

describe("POST /canvas/tasks with output_count (inner#2037 A2, A3)", () => {
  it("each of 4, 2 and 1 opens one task, one job and one node row, stores output_count and holds N times the single estimate", async () => {
    for (const n of [4, 2, 1]) {
      const a = await seedAccount(sql, { credits: 10_000 });
      const nodeId = crypto.randomUUID();
      const res = await press(a, nodeId, n);
      expect(res.status, `x${n}: ${await res.clone().text()}`).toBe(201);
      const taskId = await taskIdOf(res);

      const tasks = await sql<{ id: string; status: string; params: Record<string, unknown>; arq_job_id: string | null }[]>`
        select id, status, params, arq_job_id from tasks where project_id = ${a.projectId}`;
      expect(tasks, `x${n}`).toHaveLength(1);
      expect(tasks[0], `x${n}`).toMatchObject({ id: taskId, status: "pending" });
      expect(tasks[0]!.params.output_count, `x${n} task params`).toBe(n);

      const job = await queue.getJob(tasks[0]!.arq_job_id ?? "");
      expect((job?.data as { params?: Record<string, unknown> } | undefined)?.params?.output_count, `x${n} job params`).toBe(n);

      const rows = await sql<{ node_id: string; task_id: string; status: string }[]>`
        select node_id, task_id, status from node_tasks where project_id = ${a.projectId}`;
      expect(rows, `x${n}`).toEqual([{ node_id: nodeId, task_id: taskId, status: "running" }]);

      const holds = await sql<{ status: string; amount: string }[]>`select status, amount::text as amount from credit_holds where studio_id = ${a.studioId}`;
      expect(holds, `x${n}`).toHaveLength(1);
      expect(holds[0]!.status, `x${n}`).toBe("held");
      expect(Number(holds[0]!.amount), `x${n} hold`).toBe(ceilToCreditCent(n * single));
    }
  });

  it("refuses every output_count other than 1, 2 and 4 with the validation error and leaves nothing", async () => {
    for (const bad of [0, 3, 5, 8, -1, 1.5, "2", null, true, [2]]) {
      const a = await seedAccount(sql, { credits: 10_000 });
      const res = await press(a, crypto.randomUUID(), bad);
      expect(res.status, `${JSON.stringify(bad)}: ${await res.clone().text()}`).toBe(422);
      const error = ((await res.json()) as { error: Record<string, unknown> }).error;
      expect(error.message, JSON.stringify(bad)).toBe(t("server.error.validation"));
      await expectNothingLeft(a);
    }
  });

  it("refuses output_count written inside params instead of beside them with the validation error and leaves nothing", async () => {
    const a = await seedAccount(sql, { credits: 10_000 });
    const res = await request(app, a.cookie, "POST", "/canvas/tasks", {
      project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: crypto.randomUUID(),
      task_type: "image", model: MODEL, params: { prompt: "a cat", output_count: 4 },
    });
    expect(res.status, await res.clone().text()).toBe(422);
    const error = ((await res.json()) as { error: Record<string, unknown> }).error;
    expect(error.message).toBe(t("server.error.validation"));
    await expectNothingLeft(a);
  });

  it("a music or sound-effect run asking for 2 opens one task with output_count 2 and holds twice its single estimate", async () => {
    const one = await seedAccount(sql, { credits: 10_000 });
    const first = await pressRun(one, "audio", SFX_MODEL, { prompt: "rain on a tin roof", duration: 1 });
    expect(first.status, await first.clone().text()).toBe(201);
    const [singleHold] = await sql<{ amount: string }[]>`select amount::text as amount from credit_holds where reference_id = ${await taskIdOf(first)}`;

    const two = await seedAccount(sql, { credits: 10_000 });
    const res = await pressRun(two, "audio", SFX_MODEL, { prompt: "rain on a tin roof", duration: 1 }, 2);
    expect(res.status, await res.clone().text()).toBe(201);
    const tasks = await sql<{ params: Record<string, unknown> }[]>`select params from tasks where project_id = ${two.projectId}`;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.params.output_count).toBe(2);
    const [hold] = await sql<{ amount: string }[]>`select amount::text as amount from credit_holds where reference_id = ${await taskIdOf(res)}`;
    expect(Number(hold!.amount)).toBe(ceilToCreditCent(2 * Number(singleHold!.amount)));
  });

  it("refuses output_count above 1 on a speech run with the validation error and leaves nothing", async () => {
    const a = await seedAccount(sql, { credits: 10_000 });
    const res = await pressRun(a, "tts", TTS_MODEL, { prompt: "Hello there." }, 2);
    expect(res.status, await res.clone().text()).toBe(422);
    const error = ((await res.json()) as { error: Record<string, unknown> }).error;
    expect(error.message).toBe(t("server.error.validation"));
    await expectNothingLeft(a);
  });

  it("a balance covering two results but not four refuses output_count 4 with the insufficient-credits sentence and leaves nothing", async () => {
    const balance = ceilToCreditCent(2 * single);
    const a = await seedAccount(sql, { credits: balance });
    const res = await press(a, crypto.randomUUID(), 4);
    expect(res.status, await res.clone().text()).toBe(402);
    const error = ((await res.json()) as { error: Record<string, unknown> }).error;
    expect(error.message).toBe(
      t("server.error.insufficient_credits", {
        required: formatCredits(ceilToCreditCent(4 * single), "en"),
        available: formatCredits(balance, "en"),
      }),
    );
    await expectNothingLeft(a);
  });
});
