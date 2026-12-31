// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pausing new generation before a deployment (inner#2522, design 3 and 4). Real Postgres, Redis and BullMQ through
 * the real Hono app, payments on; no worker runs behind the queue.
 *
 * A pause is one row of `generation_admission_pauses`, taken under an exclusive advisory lock that every new
 * admission takes shared in the transaction that writes its work. So a pause returns only once every admission that
 * read "not paused" has written its row, and every admission after it is refused with 503 `generation_paused`,
 * leaving no task row, no hold and no queued job. A request whose hold committed before the pause and whose row
 * comes after it is refused at the row and its hold released. Replays and the follow-up work of accepted runs go on.
 *
 * The pause is global, so every case ends resumed.
 */

import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

vi.mock("@breatic/shared", async (importOriginal) =>
  (await import("../helpers/ingest-open-double.js")).sharedWithOpenDouble(importOriginal),
);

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
import { db, generationAdmissionRepo, GenerationPausedError, initCore, loadLocales, ValidationError } from "@breatic/core";
import { t } from "@breatic/shared";
import { generationAdmissionControl, nodeHistoryService, runStepService } from "@breatic/domain";
import { waitUntilBlockedOn } from "./lock-probe.js";
import { PAYMENTS_ON, request, seedAccount, type Account } from "./paid-account-fixtures.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;
/** Every job any queue accepted, by the project its data names. */
const added: Array<{ queue: string; projectId: string | undefined }> = [];

beforeAll(async () => {
  initCore(PAYMENTS_ON);
  loadLocales();
  initConfiguredProvider();
  sql = postgres(inject("DATABASE_URL"), { max: 6, prepare: false, connection: { application_name: "generation-admission-pause-test" } });
  app = (await import("@server/app.js")).createApp();
  const original = Queue.prototype.add;
  vi.spyOn(Queue.prototype, "add").mockImplementation(async function (this: Queue, ...args: Parameters<Queue["add"]>) {
    added.push({ queue: this.name, projectId: (args[1] as { projectId?: string } | undefined)?.projectId });
    return original.apply(this, args);
  });
  await resumeQuietly();
});

afterEach(async () => {
  await resumeQuietly();
});

afterAll(async () => {
  vi.restoreAllMocks();
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

/**
 * Lift any open pause so no case leaks one into the next.
 * @returns Nothing.
 */
async function resumeQuietly(): Promise<void> {
  await generationAdmissionRepo?.resume("test-cleanup");
}

/**
 * A gate the test opens itself.
 * @returns Its wait and its release.
 */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** The settings a text-to-3D submission states. */
const TEXT_SETTINGS = {
  texture: true, pbr: false, texture_quality: "detailed", texture_version: "v3.0", delight: true, geometry_quality: "standard",
  smart_low_poly: false, generate_parts: false, face_limit: 10_000, auto_size: false, export_uv: true, model_seed: 7,
};

/** The new entries of design 4.1 that this file reaches through the app. */
const ENTRIES = ["generate", "understand", "transcribe", "mini-tool", "canvas-run", "three-d"] as const;
type Entry = (typeof ENTRIES)[number];

/**
 * One generation step's request on a node, as a card's run carries it.
 * @param a - Where.
 * @param nodeId - The node it writes over.
 * @param params - Its params beyond the prompt.
 * @returns The request.
 */
function stepRequest(a: Account, nodeId: string, params: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: nodeId, node_ids: [nodeId],
    task_type: "image", model: "flux-schnell", params: { prompt: "a cat", ...params },
  };
}

/**
 * What one press of an entry sends, with fresh node ids.
 * @param a - Who presses, where.
 * @param entry - Which entry.
 * @returns Its path under /api/v1 and its body.
 */
function pressOf(a: Account, entry: Entry): { path: string; body: Record<string, unknown> } {
  const nodeId = crypto.randomUUID();
  const at = { project_id: a.projectId, space_id: a.spaceId, node_ids: [nodeId] };
  switch (entry) {
    case "generate":
      return { path: "/canvas/tasks", body: {
        project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: nodeId, task_type: "image", model: "flux-schnell", params: { prompt: "a cat" },
      } };
    case "understand":
      return { path: "/canvas/understand", body: { ...at, source_type: "image", source_url: "https://assets.invalid/image/a.png" } };
    case "transcribe":
      return { path: "/canvas/transcribe", body: { ...at, source_type: "audio", source_url: "https://assets.invalid/audio/a.m4a", keep_fillers: true } };
    case "mini-tool":
      return { path: "/mini-tools", body: {
        ...at, tool: "image.upscale", source: { url: "https://assets.invalid/image/a.png" }, params: { target_megapixels: 16, creativity: 2 }, slots: {},
      } };
    case "canvas-run": {
      const nodeB = crypto.randomUUID();
      return { path: "/canvas/runs", body: {
        project_id: a.projectId, space_id: a.spaceId,
        steps: [
          { step: 0, node_id: nodeId, request: stepRequest(a, nodeId) },
          { step: 1, node_id: nodeB, request: stepRequest(a, nodeB, { images: [{ $fromNode: nodeId }] }) },
        ],
      } };
    }
    case "three-d":
      return { path: `/projects/${a.projectId}/three-d/${a.spaceId}/generations`, body: {
        mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a red barn lamp", params: { ...TEXT_SETTINGS, negative_prompt: "blurry" }, origin: "space",
      } };
  }
}

/**
 * Submit one press of an entry.
 * @param a - Who presses, where.
 * @param entry - Which entry.
 * @returns The answer.
 */
function press(a: Account, entry: Entry): Promise<Response> {
  const { path, body } = pressOf(a, entry);
  return request(app, a.cookie, "POST", path, body);
}

/**
 * Assert an answer is the pause's refusal: 503, its reason, the server's sentence and when to try again.
 * @param res - The answer.
 * @returns Nothing.
 */
async function expectPausedRefusal(res: Response): Promise<void> {
  const text = await res.clone().text();
  expect(res.status, text).toBe(503);
  const body = JSON.parse(text) as { error: Record<string, unknown> };
  expect(body.error).toEqual({ code: 503, message: t("server.generation.paused"), reason: "generation_paused" });
  expect(res.headers.get("Retry-After")).toMatch(/^[1-9]\d*$/);
}

/**
 * What a project and its Studio hold: task rows, node rows, holds by status and jobs queued for it.
 * @param a - Which project.
 * @returns The counts.
 */
async function leftBehind(a: Account): Promise<{ tasks: number; nodeTasks: number; held: number; holds: number; jobs: number }> {
  const [row] = await sql<{ tasks: number; node_tasks: number; held: number; holds: number }[]>`select
    (select count(*)::int from tasks where project_id = ${a.projectId}) as tasks,
    (select count(*)::int from node_tasks where project_id = ${a.projectId}) as node_tasks,
    (select count(*)::int from credit_holds where studio_id = ${a.studioId} and status = 'held') as held,
    (select count(*)::int from credit_holds where studio_id = ${a.studioId}) as holds`;
  return { tasks: row!.tasks, nodeTasks: row!.node_tasks, held: row!.held, holds: row!.holds, jobs: added.filter((job) => job.projectId === a.projectId).length };
}

/**
 * The open pause rows, read from a connection of the test's own.
 * @returns Them.
 */
async function openPauses(): Promise<Array<{ paused_by: string }>> {
  return sql<Array<{ paused_by: string }>>`select paused_by from generation_admission_pauses where resumed_at is null and deleted_at is null`;
}

describe("the pause record", () => {
  it("pauses once: a second pause answers the open pause unchanged and opens no second row", async () => {
    const first = await generationAdmissionRepo.pause("release-v0059");
    expect(first).toMatchObject({ paused: true, pausedBy: "release-v0059", alreadyPaused: false });
    expect(first.pausedAt).toBeInstanceOf(Date);
    const again = await generationAdmissionRepo.pause("release-v0060");
    expect(again).toEqual({ paused: true, pausedAt: first.pausedAt, pausedBy: "release-v0059", alreadyPaused: true });
    expect(await openPauses()).toEqual([{ paused_by: "release-v0059" }]);
  });

  it("resumes once: a second resume says nothing was paused and changes nothing", async () => {
    await generationAdmissionRepo.pause("release-v0059");
    const resumed = await generationAdmissionRepo.resume("release-v0059-done");
    expect(resumed).toMatchObject({ paused: false, resumedBy: "release-v0059-done", wasPaused: true });
    expect(resumed.resumedAt).toBeInstanceOf(Date);
    const again = await generationAdmissionRepo.resume("release-v0059-done");
    expect(again).toMatchObject({ paused: false, wasPaused: false });
    expect(await openPauses()).toEqual([]);
    const [row] = await sql<Array<{ resumed_by: string; resumed: boolean }>>`
      select resumed_by, resumed_at is not null as resumed from generation_admission_pauses where paused_by = 'release-v0059' order by paused_at desc limit 1`;
    expect(row).toEqual({ resumed_by: "release-v0059-done", resumed: true });
  });

  it("keeps each pause as its own interval: pausing after a resume opens a new row", async () => {
    const first = await generationAdmissionRepo.pause("interval-a");
    await generationAdmissionRepo.resume("interval-a");
    const second = await generationAdmissionRepo.pause("interval-b");
    expect(second.alreadyPaused).toBe(false);
    expect(second.pausedAt.getTime()).toBeGreaterThanOrEqual(first.pausedAt.getTime());
    expect(await openPauses()).toEqual([{ paused_by: "interval-b" }]);
  });

  it("allows at most one open pause in the database itself", async () => {
    const [index] = await sql<Array<{ indexdef: string }>>`select indexdef from pg_indexes where indexname = 'generation_admission_pauses_open_idx'`;
    expect(index?.indexdef).toMatch(/^CREATE UNIQUE INDEX/);
    expect(index?.indexdef).toContain("resumed_at IS NULL");
    expect(index?.indexdef).toContain("deleted_at IS NULL");
    await generationAdmissionRepo.pause("index-a");
    const insert = sql`insert into generation_admission_pauses (id, paused_at, paused_by, created_at, updated_at)
      values (${crypto.randomUUID()}, now(), 'index-b', now(), now())`;
    await expect(insert).rejects.toMatchObject({ code: "23505" });
    expect(await openPauses()).toEqual([{ paused_by: "index-a" }]);
  });

  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["an invisible character", "\u200b"],
    ["a control character", "op\u0000erator"],
    ["129 characters", "x".repeat(129)],
  ])("refuses an operator that is %s and writes nothing", async (_name, operator) => {
    await expect(generationAdmissionRepo.pause(operator)).rejects.toBeInstanceOf(ValidationError);
    await expect(generationAdmissionRepo.resume(operator)).rejects.toBeInstanceOf(ValidationError);
    expect(await openPauses()).toEqual([]);
  });

  it("accepts an operator of 128 visible characters", async () => {
    const operator = "x".repeat(128);
    expect(await generationAdmissionRepo.pause(operator)).toMatchObject({ pausedBy: operator, alreadyPaused: false });
  });

  it("opens exactly one pause when several are asked at once", async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, (_, n) => generationAdmissionRepo.pause(`concurrent-${n}`)));
    expect(answers.filter((answer) => !answer.alreadyPaused)).toHaveLength(1);
    const winner = answers.find((answer) => !answer.alreadyPaused)!;
    for (const answer of answers) expect(answer).toMatchObject({ pausedAt: winner.pausedAt, pausedBy: winner.pausedBy });
    expect(await openPauses()).toHaveLength(1);
  });
});

describe("the admission check", () => {
  it("lets an admission through while nothing is paused", async () => {
    await expect(db.transaction(async (tx) => generationAdmissionRepo.assertOpen(tx))).resolves.toBeUndefined();
  });

  it("refuses an admission with GenerationPausedError while paused", async () => {
    await generationAdmissionRepo.pause("check");
    const refused = await db.transaction(async (tx) => generationAdmissionRepo.assertOpen(tx)).then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(GenerationPausedError);
    expect(refused).toMatchObject({ statusCode: 503, reason: "generation_paused" });
  });

  it("keeps the pause in the database until a resume lifts it", async () => {
    const paused = await generationAdmissionRepo.pause("durable");
    expect(await generationAdmissionRepo.readPause()).toEqual({ pausedAt: paused.pausedAt, pausedBy: "durable" });
    // A fresh session, as a new server instance or a restarted one would open, sees the same pause.
    expect(await openPauses()).toEqual([{ paused_by: "durable" }]);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await generationAdmissionControl.status()).pausedSeconds).toBeGreaterThanOrEqual(1);
    await expect(db.transaction(async (tx) => generationAdmissionRepo.assertOpen(tx))).rejects.toBeInstanceOf(GenerationPausedError);
    await generationAdmissionRepo.resume("durable");
    expect(await generationAdmissionRepo.readPause()).toBeNull();
    await expect(db.transaction(async (tx) => generationAdmissionRepo.assertOpen(tx))).resolves.toBeUndefined();
  });

  it("makes a pause wait for an admission that holds the shared lock", async () => {
    const entered = gate(); const release = gate();
    const admission = db.transaction(async (tx) => {
      await generationAdmissionRepo.assertOpen(tx);
      entered.resolve();
      await release.promise;
    });
    let pausing: Promise<unknown> | undefined;
    let returned = false;
    try {
      // An admission that fails before it holds the lock must fail the case, not leave it waiting.
      await Promise.race([entered.promise, admission]);
      pausing = generationAdmissionRepo.pause("waits").then((value) => { returned = true; return value; });
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
      expect(returned).toBe(false);
    } finally {
      release.resolve();
      await admission.catch(() => undefined);
    }
    await admission;
    expect(await pausing).toMatchObject({ alreadyPaused: false });
  });
});

describe("a pause and an admission in flight", () => {
  /**
   * Park an entry's credit hold on its Studio's debt row, pause while it waits there, then let it go.
   * @param a - Who presses, where.
   * @param entry - Which entry.
   * @returns The entry's answer, the pause's answer, and whether the pause returned while the hold was parked.
   */
  async function pauseWhileHeld(a: Account, entry: Entry): Promise<{ res: Response; paused: unknown; returnedEarly: boolean }> {
    await sql`insert into studio_credit_debts (studio_id, amount) values (${a.studioId}, '0') on conflict do nothing`;
    const entered = gate(); const release = gate();
    const held = sql.begin(async (tx) => {
      await tx`select studio_id from studio_credit_debts where studio_id = ${a.studioId} for update`;
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    const answer = press(a, entry);
    let pausing: Promise<unknown> | undefined;
    let returnedEarly = false;
    try {
      await waitUntilBlockedOn(sql, ["studio_credit_debts", "for update"]);
      pausing = generationAdmissionRepo.pause(`in-flight-${entry}`).then((value) => { returnedEarly = true; return value; });
      // The pause waits for the admission's shared lock, which its hold's transaction holds while it is parked.
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
      expect(returnedEarly, "a pause returned while an admission that read 'not paused' was still uncommitted").toBe(false);
    } finally {
      release.resolve();
      await held;
    }
    const res = await answer;
    return { res, paused: await pausing, returnedEarly };
  }

  it("returns a pause only after an admission holding the lock commits, and counts that admission's task", async () => {
    const a = await seedAccount(sql, { credits: 1000 });
    const before = (await generationAdmissionControl.status()).counts.openTasks;
    const { res, paused } = await pauseWhileHeld(a, "understand");
    expect(res.status, await res.clone().text()).toBe(201);
    expect(paused).toMatchObject({ paused: true, alreadyPaused: false });
    const { task_id: taskId } = ((await res.json()) as { data: { task_id: string } }).data;
    expect(await sql`select status from tasks where id = ${taskId}`).toEqual([{ status: "pending" }]);
    const status = await generationAdmissionControl.status();
    expect(status.paused).toBe(true);
    expect(status.counts.openTasks).toBe(before + 1);
  });

  it.each(["generate", "three-d"] as const)("refuses %s at its row when its hold committed before the pause, and releases the hold", async (entry) => {
    const a = await seedAccount(sql, { credits: 1000 });
    const { res, paused } = await pauseWhileHeld(a, entry);
    expect(paused).toMatchObject({ paused: true, alreadyPaused: false });
    await expectPausedRefusal(res);
    const left = await leftBehind(a);
    // The hold was written before the pause and must not stay held.
    expect(left).toMatchObject({ tasks: 0, held: 0, jobs: 0 });
    expect(left.holds).toBeLessThanOrEqual(1);
  });
});

describe("every new entry while paused", () => {
  it.each(ENTRIES)("refuses %s with 503 generation_paused, leaving no task row, node row, hold or queued job", async (entry) => {
    const a = await seedAccount(sql, { credits: 1000 });
    await generationAdmissionRepo.pause(`refuse-${entry}`);
    await expectPausedRefusal(await press(a, entry));
    expect(await leftBehind(a)).toEqual({ tasks: 0, nodeTasks: 0, held: 0, holds: 0, jobs: 0 });
  });

  it.each(ENTRIES)("admits %s again after the resume", async (entry) => {
    const a = await seedAccount(sql, { credits: 1000 });
    await generationAdmissionRepo.pause(`resume-${entry}`);
    await expectPausedRefusal(await press(a, entry));
    await generationAdmissionRepo.resume(`resume-${entry}`);
    const res = await press(a, entry);
    expect(res.status, await res.clone().text()).toBe(201);
    expect((await leftBehind(a)).tasks).toBeGreaterThan(0);
  });
});

describe("replays and follow-up work while paused", () => {
  it.each(["generate", "understand", "mini-tool"] as const)("answers a %s press resent with the same key with its original answer", async (entry) => {
    const a = await seedAccount(sql, { credits: 1000 });
    const key = crypto.randomUUID();
    const { path, body } = pressOf(a, entry);
    const first = await request(app, a.cookie, "POST", path, body, { "Idempotency-Key": key });
    expect(first.status, await first.clone().text()).toBe(201);
    const before = await leftBehind(a);
    await generationAdmissionRepo.pause(`replay-${entry}`);
    const again = await request(app, a.cookie, "POST", path, body, { "Idempotency-Key": key });
    expect(again.status, await again.clone().text()).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await again.json()).toEqual(await first.json());
    expect(await leftBehind(a)).toEqual(before);
  });

  it("admits a run step released after the step it waits on ended", async () => {
    const a = await seedAccount(sql, { credits: 1000 });
    const nodeA = crypto.randomUUID(); const nodeB = crypto.randomUUID();
    const res = await request(app, a.cookie, "POST", "/canvas/runs", {
      project_id: a.projectId, space_id: a.spaceId,
      steps: [
        { step: 0, node_id: nodeA, request: stepRequest(a, nodeA) },
        { step: 1, node_id: nodeB, request: stepRequest(a, nodeB, { images: [{ $fromNode: nodeA }] }) },
      ],
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const [stepA] = await sql<Array<{ task_id: string }>>`select task_id from node_tasks where node_id = ${nodeA}`;
    const [stepB] = await sql<Array<{ task_id: string }>>`select task_id from node_tasks where node_id = ${nodeB}`;
    const entry = await nodeHistoryService.recordGenerationSuccess({
      projectId: a.projectId, nodeId: nodeA, userId: a.userId, content: "https://cdn.example.test/a.png", taskId: stepA!.task_id,
      metadata: { model: "flux-schnell" }, media: { width: null, height: null, duration: null, mimeType: null, size: null },
    });
    await sql`update tasks set status = 'completed', completed_at = now() where id = ${stepA!.task_id}`;
    await sql`update node_tasks set status = 'done', node_history_id = ${entry.id}, settled_at = now() where task_id = ${stepA!.task_id}`;
    await generationAdmissionRepo.pause("released-step");
    await runStepService.releaseDependentsOf(stepA!.task_id);
    expect(await runStepService.takeRunStep(stepB!.task_id)).toMatchObject({ outcome: "admitted" });
    expect(await sql`select status from credit_holds where reference_id = ${stepB!.task_id}`).toEqual([{ status: "held" }]);
    expect(await sql`select status from tasks where id = ${stepB!.task_id}`).toEqual([{ status: "pending" }]);
  });
});
