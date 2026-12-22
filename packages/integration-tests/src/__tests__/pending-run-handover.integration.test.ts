// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model run's handover after the vendor answered (inner#2287), on real PostgreSQL
 * and Redis.
 *
 * The vendor's answer becomes `result.pendingRun = { runDone, outputGrants }` once the output grants are open, then
 * every ft_/up_ instance is created, then one conditional write turns it into `runDone` + `outputGrants` and removes
 * `pendingRun`; the provider result is recorded and the sending mark cleared after that. A pickup that finds
 * `pendingRun` never calls the vendor while every output can still reach storage: present instances are kept, a link
 * output's missing instance is created again from the link `pendingRun` holds. An inline output whose instance is
 * missing lost its bytes with the process that held them: every grant is voided, `pendingRun` cleared, and the run is
 * sent again exactly once by whichever side found it (the tasks job on an async ticket recovers in place; a
 * provider-sync child recovers in place; a tasks job on a sync ticket whose child already ended adds a child with a
 * new `syncResends`, spending no attempt). Whatever lane, the task finishes and is charged once.
 *
 * A process dying mid-handover is played by an ingest Worker request that never answers: the pickup making it never
 * comes back, exactly as a killed process. Everything is real (task row, grants, ledger, charge) except the two
 * outside boundaries: provider's media runner, a double that counts sends, and the ingest Worker, answered over
 * `fetch` as `aigc-output-storage.test.ts` and `canvas-native-e2e.integration.test.ts` double it.
 */

import { randomUUID, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { DelayedError, WaitingChildrenError, type Job } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as mediaModule from "@breatic/provider/media";
import type { MediaAnswer, MediaOutput, MediaTicket } from "@breatic/provider/media";

const fake = vi.hoisted(() => {
  /** Calls the vendor-facing runner received. */
  const calls = { plan: 0, send: 0, recover: 0, poll: 0 };
  /** What the runner hands out; each test sets it. */
  const vendor = { sync: false, output: "link" as "link" | "inline" };
  /** The children a tasks job added to the provider-sync queue. */
  const syncAdds: { name: string; data: Record<string, unknown>; opts: Record<string, unknown> }[] = [];
  const logged = { warn: [] as [unknown, string][] };
  const noop = (): void => undefined;
  const logger: Record<string, unknown> = {
    trace: noop,
    debug: noop,
    info: noop,
    error: noop,
    fatal: noop,
    warn: (obj: unknown, msg: string): void => void logged.warn.push([obj, msg]),
  };
  logger.child = () => logger;
  return { calls, vendor, syncAdds, logged, logger };
});

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({ fullStream: (async function* () {})(), text: Promise.resolve(""), usage: Promise.resolve({ totalTokens: 0 }) }),
  stepCountIs: (_count: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

/** The vendor's link for a link output. */
const VENDOR_URL = "https://vendor.example/tmp/pending-run.png";
/** A catalog image model the worker sends without a prompt rewrite. */
const MODEL = "seedream-v5.5-text-to-image";
const NONE = { clones: [], retiredClones: [], warnings: [] };

/**
 * The ticket the runner stores: one generate step, sent in place or by a provider-sync child.
 * @returns The ticket.
 */
function ticketOf(): MediaTicket {
  return { version: 1, model: MODEL, phase: "send", steps: [{ kind: "generate", status: "pending" }], ...(fake.vendor.sync && { syncSend: true }) };
}

/**
 * The step a send answer names.
 * @returns The step.
 */
function stepOf(): { kind: "generate"; sync?: true } {
  return { kind: "generate", ...(fake.vendor.sync && { sync: true as const }) };
}

/**
 * What the vendor answers a send with: one output, a known cost.
 * @returns The done answer.
 */
function doneAnswer(): MediaAnswer {
  const output: MediaOutput = fake.vendor.output === "link"
    ? { kind: "url", url: VENDOR_URL }
    : { kind: "bytes", bytes: new Uint8Array(randomBytes(64)), contentType: "image/png" };
  return { state: "done", outputs: [output], costs: [{ state: "known", usd: 2, source: "billing" }], servedBy: "wavespeed", passedOverCosts: [], ...NONE } as unknown as MediaAnswer;
}

// provider's media runner: the boundary every paid send crosses. The worker's run (`runModelTask`, `runMedia`, the
// sync place and the provider-sync job) is real on top of it.
vi.mock("@breatic/provider/media", async (importOriginal) => ({
  ...(await importOriginal<typeof mediaModule>()),
  createMediaRunner: () => ({
    plan: async () => (fake.calls.plan++, { state: "send", ticket: ticketOf(), step: stepOf(), ...NONE }),
    send: async () => (fake.calls.send++, doneAnswer()),
    recover: async (ticket: MediaTicket) => (fake.calls.recover++, {
      state: "send",
      ticket,
      step: stepOf(),
      clones: [],
      retiredClones: [],
      warnings: [{ code: "potential_duplicate_cost", detail: { model: MODEL } }],
    }),
    poll: async () => {
      fake.calls.poll++;
      throw new Error("no run here is ever running upstream");
    },
    ticketFromLegacy: async () => {
      throw new Error("no task here is from before provider");
    },
    abandon: () => ({ costs: [] }),
  }),
}));

// The provider-sync queue: the children a tasks job adds are recorded and run by the test, one delivery at a time.
vi.mock("@breatic/core", async (importOriginal) => {
  const real = await importOriginal<typeof coreModule>();
  return {
    ...real,
    logger: fake.logger,
    createQueue: ((name: string, ...rest: unknown[]) =>
      name === "provider-sync"
        ? { add: async (jobName: string, data: Record<string, unknown>, opts: Record<string, unknown>) => (fake.syncAdds.push({ name: jobName, data, opts }), {}) }
        : (real.createQueue as (...args: unknown[]) => unknown)(name, ...rest)) as typeof real.createQueue,
  };
});

import { createPgClient, env, initCore, loadLocales } from "@breatic/core";
import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { verifyUploadTicket, workflowInstanceId } from "@breatic/shared";
import { runTask, type TaskJobData } from "@worker/handlers/dispatch.js";
import { runProviderSync } from "@worker/handlers/provider-sync.js";
import type { ProviderSyncJobData, SyncOutcome } from "@worker/handlers/provider-sync-wait.js";
import { routeCompletion } from "@worker/completions/route-completion.js";

let sql: ReturnType<typeof createPgClient>;

beforeAll(() => {
  initCore(process.env);
  loadLocales();
  initConfiguredProvider();
  sql = createPgClient(inject("DATABASE_URL"), { name: "pending-run-handover", max: 4, prepare: false });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await sql.end({ timeout: 1 });
});

// ── The ingest Worker ────────────────────────────────────────────────────────

/** One request the ingest double received. */
interface Asked {
  method: string;
  path: string;
  body: Record<string, unknown>;
  storageKey: string | null;
}

/** How the next request to a route is cut: never answered (a process killed while it waits), or held until released. */
interface Stall {
  route: "ft" | "uploads";
  /** `lost`: nothing is created and no answer comes; `lost-after-create`: the instance is made, no answer comes. */
  mode: "lost" | "lost-after-create" | "held";
  release?: () => void;
  released?: Promise<void>;
}

const ingest = {
  asked: [] as Asked[],
  /** The instances created, by storage key. */
  created: new Map<string, { prefix: "ft" | "up"; waiter: unknown; contentType: string; url: unknown }>(),
  uploads: new Map<string, { storageKey: string; contentType: string }>(),
  /** The next request to cut, taken by the first one that matches. */
  stall: null as Stall | null,
  /** The storage key of the request the last stall cut. */
  stalledKey: null as string | null,
};

/**
 * Take the stall waiting on a route, if any.
 * @param route - The route a request reached.
 * @param storageKey - The grant the request stores into.
 * @returns The stall, now taken.
 */
function stallFor(route: Stall["route"], storageKey: string): Stall | null {
  const stall = ingest.stall;
  if (stall === null || stall.route !== route) return null;
  ingest.stall = null;
  ingest.stalledKey = storageKey;
  return stall;
}

/**
 * Hold the next request to a route until the test releases it.
 * @param route - The route.
 * @returns Release.
 */
function holdNext(route: Stall["route"]): () => void {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  ingest.stall = { route, mode: "held", release, released };
  return release;
}

/** A promise that never settles: the process that awaits it is gone. */
const never = (): Promise<Response> => new Promise<Response>(() => undefined);

/**
 * The ingest Worker, answered over `fetch`.
 * @param input - The request url.
 * @param init - Its method, headers and body.
 * @returns The Worker's answer.
 */
async function ingestDouble(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  const method = init.method ?? "GET";
  const token = new Headers(init.headers).get("x-upload-ticket");
  const read = token === null ? null : await verifyUploadTicket(token, env.INGEST_SHARED_SECRET, Date.now());
  const ticket = read !== null && read.ok ? read.payload : null;
  const raw = init.body;
  const body = typeof raw === "string" && raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
  ingest.asked.push({ method, path: url.pathname, body, storageKey: ticket?.storageKey ?? null });
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

  if (method === "POST" && url.pathname === "/workflows/ft") {
    if (ticket === null) return new Response("bad ticket", { status: 401 });
    const stall = stallFor("ft", ticket.storageKey);
    if (stall?.mode === "lost") return never();
    if (stall?.mode === "held") await stall.released;
    ingest.created.set(ticket.storageKey, { prefix: "ft", waiter: body.waiter, contentType: ticket.contentType, url: body.url });
    if (stall?.mode === "lost-after-create") return never();
    return json({});
  }
  if (method === "POST" && url.pathname === "/uploads") {
    if (ticket === null) return new Response("bad ticket", { status: 401 });
    const stall = stallFor("uploads", ticket.storageKey);
    if (stall?.mode === "lost" || stall?.mode === "lost-after-create") return never();
    if (stall?.mode === "held") await stall.released;
    const uploadId = `upl-${ingest.uploads.size + 1}`;
    ingest.uploads.set(uploadId, { storageKey: ticket.storageKey, contentType: ticket.contentType });
    return json({ uploadId, token: "tok-1" });
  }
  const part = /^\/uploads\/([^/]+)\/parts\/(\d+)$/.exec(url.pathname);
  if (method === "PUT" && part !== null) {
    const n = Number(part[2]);
    return json({ partNumber: n, etag: `etag-${n}`, token: `tok-${n + 1}` });
  }
  const complete = /^\/uploads\/([^/]+)\/complete$/.exec(url.pathname);
  if (method === "POST" && complete !== null) {
    const upload = ingest.uploads.get(complete[1]!);
    if (upload === undefined) return new Response("no upload", { status: 409 });
    ingest.created.set(upload.storageKey, { prefix: "up", waiter: body.waiter, contentType: upload.contentType, url: undefined });
    return json({}, 202);
  }
  const instance = /^\/workflows\/((?:ft|up)_[0-9a-f]+)$/.exec(url.pathname);
  if (method === "GET" && instance !== null) {
    for (const [key, made] of ingest.created) {
      if ((await workflowInstanceId(made.prefix, key)) === instance[1]) return json({ status: "running" });
    }
    return new Response("not found", { status: 404 });
  }
  return new Response(`no route ${method} ${url.pathname}`, { status: 404 });
}

/**
 * Route the message an output's instance writes once its object landed, as the pull loop does.
 * @param storageKey - The grant the instance stored into.
 * @returns Nothing.
 */
async function deliverMessage(storageKey: string): Promise<void> {
  const made = ingest.created.get(storageKey);
  if (made === undefined) throw new Error(`no instance was created for ${storageKey}`);
  const message = {
    kind: made.prefix === "ft" ? "fetch_finished" : "upload_finished",
    objectId: storageKey,
    source: await workflowInstanceId(made.prefix, storageKey),
    waiter: made.waiter,
    status: "done",
    report: { storageKey, sha256: randomBytes(32).toString("hex"), sizeBytes: 2_048, contentType: made.contentType, width: 64, height: 64 },
  };
  const decision = await routeCompletion(message, {
    getJob: async () => ({ getState: async () => "delayed", promote: async () => undefined }),
    enqueueSettlement: async () => undefined,
  });
  expect(decision).toMatchObject({ ack: true });
}

// ── Fixtures ────────────────────────────────────────────────────────────────

/** A task the run is for, and its tasks job. */
interface Run {
  taskId: string;
  job: Job<TaskJobData> & { attemptsMade: number; stalledCounter: number };
  /** The children the job's pickups read, by BullMQ's `bull:<queue>:<id>` key. */
  children: { values: Record<string, SyncOutcome>; failures: Record<string, string> };
}

/**
 * Seed an owner, Studio, Project and a running image task with its tasks job.
 * @param attemptsMade - The attempts the job has spent.
 * @param outputCount - How many results the run asks for (inner#2037); one result step per result past 1.
 * @returns The run.
 */
async function seedRun(attemptsMade = 0, outputCount = 1): Promise<Run> {
  const ownerId = randomUUID();
  const studioId = randomUUID();
  const projectId = randomUUID();
  const spaceId = randomUUID();
  const taskId = randomUUID();
  await sql`INSERT INTO users (id, email, email_verified, membership_tier) VALUES (${ownerId}, ${`pending-run-${ownerId}@example.com`}, true, 'base')`;
  await sql`INSERT INTO studios (id, created_by_user_id, slug, type, name) VALUES (${studioId}, ${ownerId}, ${studioId}, 'personal', 'Pending run')`;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studioId}, ${ownerId}, 'admin')`;
  await sql`INSERT INTO projects (id, studio_id, created_by_user_id, name, slug) VALUES (${projectId}, ${studioId}, ${ownerId}, 'Pending run', ${`pending-run-${projectId}`})`;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${projectId}, ${ownerId}, 'owner', null)`;
  await sql`INSERT INTO tasks (id, user_id, project_id, space_id, task_type, mode, model, params, status, started_at)
    VALUES (${taskId}, ${ownerId}, ${projectId}, ${spaceId}, 'image', 'append', ${MODEL}, ${sql.json(paramsOf(outputCount))}, 'running', now())`;
  const children: Run["children"] = { values: {}, failures: {} };
  const data: TaskJobData = { taskId, taskType: "image", userId: ownerId, projectId, spaceId, params: paramsOf(outputCount), model: MODEL, targetNodeIds: [], mode: "append" };
  const job = {
    id: `job-${taskId}`,
    name: "run-task",
    attemptsMade,
    stalledCounter: 0,
    opts: { attempts: 3 },
    queueQualifiedName: "bull:tasks",
    data,
    updateData: async (next: TaskJobData) => void (job.data = next),
    extendLock: async () => 1,
    moveToDelayed: async () => undefined,
    moveToWaitingChildren: async () => true,
    getChildrenValues: async () => ({ ...children.values }),
    getIgnoredChildrenFailures: async () => ({ ...children.failures }),
  } as unknown as Run["job"];
  return { taskId, job, children };
}

/**
 * The params of the seeded run.
 * @param outputCount - How many results it asks for.
 * @returns The params.
 */
function paramsOf(outputCount: number): Record<string, unknown> {
  return outputCount === 1 ? { prompt: "a cat" } : { prompt: "a cat", output_count: outputCount };
}

/** How one pickup of the tasks job ended. */
type Pickup = { slept: true } | { waitingChildren: true } | { returned: Record<string, unknown> };

/**
 * Run one pickup of the tasks job the way BullMQ does.
 * @param run - The run.
 * @returns How it ended; any other throw propagates.
 */
async function pickup(run: Run): Promise<Pickup> {
  try {
    return { returned: await runTask(run.job, "lock") };
  } catch (err) {
    if (err instanceof DelayedError) return { slept: true };
    if (err instanceof WaitingChildrenError) return { waitingChildren: true };
    throw err;
  }
}

/**
 * The provider-sync child the tasks job added, as its queue delivers it.
 * @param index - Which add.
 * @returns The child job.
 */
function childJob(index: number): Job<ProviderSyncJobData> {
  const added = fake.syncAdds[index];
  if (added === undefined) throw new Error(`no provider-sync child #${index} was added`);
  return { id: added.opts.jobId, data: added.data, attemptsMade: 0 } as unknown as Job<ProviderSyncJobData>;
}

/** The task row's fields the handover writes. */
interface TaskRow {
  status: string;
  result: Record<string, unknown> | null;
  providerResultUrl: string | null;
  sendingAt: Date | null;
  billedAt: Date | null;
}

/**
 * Read the task row.
 * @param taskId - The task.
 * @returns Its fields.
 */
async function rowOf(taskId: string): Promise<TaskRow> {
  const [row] = await sql<TaskRow[]>`SELECT status, result, provider_result_url AS "providerResultUrl", provider_sending_at AS "sendingAt", billed_at AS "billedAt" FROM tasks WHERE id = ${taskId}`;
  return row!;
}

/**
 * The grant rows opened for the task, oldest first.
 * @param taskId - The task.
 * @returns Each grant's key and when it was voided or consumed.
 */
async function grantsOf(taskId: string): Promise<{ storageKey: string; voidedAt: Date | null; consumedAt: Date | null }[]> {
  return await sql<{ storageKey: string; voidedAt: Date | null; consumedAt: Date | null }[]>`
    SELECT storage_key AS "storageKey", voided_at AS "voidedAt", consumed_at AS "consumedAt"
    FROM upload_grants WHERE generation_task_id = ${taskId} ORDER BY created_at, storage_key`;
}

/**
 * How many charge requests the task recorded.
 * @param taskId - The task.
 * @returns The count.
 */
async function chargesOf(taskId: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM credit_charge_requests WHERE kind = 'task' AND reference_id = ${taskId}`;
  return row!.n;
}

/**
 * The grant keys a `pendingRun`, `outputGrants` or similar list names.
 * @param grants - The list.
 * @returns Each non-null grant's key.
 */
function keysOf(grants: unknown): string[] {
  return (grants as ({ storageKey: string } | null)[]).filter((g): g is { storageKey: string } => g !== null).map((g) => g.storageKey);
}

/**
 * Wait until the row holds a handover in progress: `pendingRun`, and no `runDone`.
 * @param taskId - The task.
 * @returns The `pendingRun` it holds.
 */
async function handoverInProgress(taskId: string): Promise<{ runDone: Record<string, unknown>; outputGrants: unknown[] }> {
  await vi.waitFor(async () => {
    const { result } = await rowOf(taskId);
    expect(result?.pendingRun).toEqual({ runDone: expect.any(Object), outputGrants: expect.any(Array) });
  }, { timeout: 10_000, interval: 50 });
  const { result } = await rowOf(taskId);
  expect(result?.runDone).toBeUndefined();
  return result!.pendingRun as { runDone: Record<string, unknown>; outputGrants: unknown[] };
}

/**
 * Deliver the stored output's message and run the pickup it wakes: the task completes, charged once.
 * @param run - The run.
 * @returns Nothing.
 */
async function finishes(run: Run): Promise<void> {
  const { result } = await rowOf(run.taskId);
  const [key] = keysOf(result?.outputGrants);
  expect(key).toEqual(expect.any(String));
  await deliverMessage(key!);
  const ended = await pickup(run);
  expect(ended).not.toMatchObject({ returned: { failed: true } });
  const row = await rowOf(run.taskId);
  expect(row.status).toBe("completed");
  expect(row.billedAt).toBeInstanceOf(Date);
  expect(await chargesOf(run.taskId)).toBe(1);
  // A redelivery after completion charges nothing more.
  await pickup(run);
  expect(await chargesOf(run.taskId)).toBe(1);
}

beforeEach(() => {
  fake.calls.plan = 0;
  fake.calls.send = 0;
  fake.calls.recover = 0;
  fake.calls.poll = 0;
  fake.vendor.sync = false;
  fake.vendor.output = "link";
  fake.syncAdds.length = 0;
  fake.logged.warn.length = 0;
  ingest.asked.length = 0;
  ingest.created.clear();
  ingest.uploads.clear();
  ingest.stall = null;
  ingest.stalledKey = null;
  vi.stubGlobal("fetch", vi.fn(ingestDouble));
});

// ── Cases ───────────────────────────────────────────────────────────────────

describe("the pickup the vendor answers in", () => {
  it("opens the grants, holds pendingRun while the instances are created, then swaps it for runDone and outputGrants before recording the provider result", async () => {
    const run = await seedRun();
    const release = holdNext("ft");

    const first = pickup(run);
    const pending = await handoverInProgress(run.taskId);

    // While the ft_ instance is being created: the grant is open and named only inside pendingRun.
    const during = await rowOf(run.taskId);
    expect(during.result?.outputGrants).toBeUndefined();
    expect(JSON.stringify(pending.runDone)).toContain(VENDOR_URL);
    const grants = await grantsOf(run.taskId);
    expect(grants).toHaveLength(1);
    expect(keysOf(pending.outputGrants)).toEqual([grants[0]!.storageKey]);
    expect(grants[0]!.voidedAt).toBeNull();
    // The provider result is not recorded and the send's mark stays until runDone is written.
    expect(during.providerResultUrl).toBeNull();
    expect(during.sendingAt).toBeInstanceOf(Date);

    release();
    await expect(first).resolves.toEqual({ slept: true });

    const after = await rowOf(run.taskId);
    expect(after.result?.pendingRun).toBeUndefined();
    expect(after.result?.runDone).toEqual(pending.runDone);
    expect(after.result?.outputGrants).toEqual(pending.outputGrants);
    expect(after.providerResultUrl).toBe(VENDOR_URL);
    expect(after.sendingAt).toBeNull();
    expect(fake.calls.send).toBe(1);
    await finishes(run);
  });
});

describe("a pickup that finds pendingRun", () => {
  it("calls no vendor when every output's instance is there, turns pendingRun into runDone and completes charged once", async () => {
    const run = await seedRun();
    // The first pickup's process dies after the ft_ instance was created, before runDone was written.
    ingest.stall = { route: "ft", mode: "lost-after-create" };
    void pickup(run);
    const pending = await handoverInProgress(run.taskId);
    await vi.waitFor(() => expect(ingest.created.size).toBe(1));

    run.job.stalledCounter = 1;
    const second = await pickup(run);

    expect(second).toEqual({ slept: true });
    expect(fake.calls).toEqual({ plan: 1, send: 1, recover: 0, poll: 0 });
    expect(ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft")).toHaveLength(1);
    const row = await rowOf(run.taskId);
    expect(row.result?.pendingRun).toBeUndefined();
    expect(row.result?.runDone).toEqual(pending.runDone);
    expect(row.result?.outputGrants).toEqual(pending.outputGrants);
    await finishes(run);
    expect(fake.calls.send).toBe(1);
  });

  it("creates a link output's missing ft_ instance again from the link pendingRun holds, calling no vendor", async () => {
    const run = await seedRun();
    // The first pickup's process dies while it creates the ft_ instance: none was made.
    ingest.stall = { route: "ft", mode: "lost" };
    void pickup(run);
    const pending = await handoverInProgress(run.taskId);
    await vi.waitFor(() => expect(ingest.asked.some((a) => a.path === "/workflows/ft")).toBe(true));
    expect(ingest.created.size).toBe(0);

    run.job.stalledCounter = 1;
    const second = await pickup(run);

    expect(second).toEqual({ slept: true });
    expect(fake.calls).toEqual({ plan: 1, send: 1, recover: 0, poll: 0 });
    const [key] = keysOf(pending.outputGrants);
    const creates = ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft");
    expect(creates.map((a) => a.storageKey)).toEqual([key, key]);
    expect(creates[1]!.body).toMatchObject({ url: VENDOR_URL, waiter: { queue: "tasks", jobId: run.job.id } });
    const row = await rowOf(run.taskId);
    expect(row.result?.pendingRun).toBeUndefined();
    expect(row.result?.runDone).toEqual(pending.runDone);
    await finishes(run);
    expect(fake.calls.send).toBe(1);
  });
});

describe("an inline output whose instance is missing: its bytes left with the process", () => {
  it("tasks job on an async ticket: voids every grant, clears pendingRun and recovers the send in the same pickup, then completes charged once", async () => {
    fake.vendor.output = "inline";
    const run = await seedRun();
    ingest.stall = { route: "uploads", mode: "lost" };
    void pickup(run);
    const pending = await handoverInProgress(run.taskId);
    const [lostKey] = keysOf(pending.outputGrants);

    run.job.stalledCounter = 1;
    const second = await pickup(run);

    expect(second).toEqual({ slept: true });
    // Sent again exactly once, through provider's recovery of the cut send.
    expect(fake.calls).toEqual({ plan: 1, send: 2, recover: 1, poll: 0 });
    expect(fake.logged.warn.some(([obj, msg]) => msg === "potential_duplicate_cost" && (obj as { taskId?: string }).taskId === run.taskId)).toBe(true);
    const grants = await grantsOf(run.taskId);
    expect(grants.find((g) => g.storageKey === lostKey)?.voidedAt).toBeInstanceOf(Date);
    const row = await rowOf(run.taskId);
    expect(row.result?.pendingRun).toBeUndefined();
    const [freshKey] = keysOf(row.result?.outputGrants);
    expect(freshKey).toEqual(expect.any(String));
    expect(freshKey).not.toBe(lostKey);
    expect(ingest.created.get(freshKey!)?.prefix).toBe("up");
    await finishes(run);
    expect(fake.calls.send).toBe(2);
  });

  it("provider-sync child redelivered: voids every grant, clears pendingRun and sends again in place, then the task completes charged once", async () => {
    fake.vendor.output = "inline";
    fake.vendor.sync = true;
    const run = await seedRun();
    expect(await pickup(run)).toEqual({ waitingChildren: true });
    expect(fake.syncAdds).toHaveLength(1);

    // The child's first delivery dies while it opens the upload.
    ingest.stall = { route: "uploads", mode: "lost" };
    void runProviderSync(childJob(0));
    const pending = await handoverInProgress(run.taskId);
    const [lostKey] = keysOf(pending.outputGrants);

    // BullMQ delivers the stalled child again.
    const outcome = await runProviderSync(childJob(0));

    expect(outcome).toEqual({ state: "answered" });
    expect(fake.calls).toEqual({ plan: 1, send: 2, recover: 1, poll: 0 });
    const grants = await grantsOf(run.taskId);
    expect(grants.find((g) => g.storageKey === lostKey)?.voidedAt).toBeInstanceOf(Date);
    const row = await rowOf(run.taskId);
    expect(row.result?.pendingRun).toBeUndefined();
    const [freshKey] = keysOf(row.result?.outputGrants);
    expect(freshKey).not.toBe(lostKey);

    run.children.values[`bull:provider-sync:${String(childJob(0).id)}`] = outcome;
    expect(await pickup(run)).toEqual({ slept: true });
    expect(fake.syncAdds).toHaveLength(1);
    await finishes(run);
    expect(fake.calls.send).toBe(2);
  });

  it.each([
    ["a middle attempt", 0],
    ["the last attempt", 2],
  ])("tasks job on a sync ticket whose child already ended, on %s: clears pendingRun, bumps syncResends and adds a child under a new id, spending no attempt", async (_when, attemptsMade) => {
    fake.vendor.output = "inline";
    fake.vendor.sync = true;
    const run = await seedRun(attemptsMade);
    expect(await pickup(run)).toEqual({ waitingChildren: true });
    const first = childJob(0);
    const version = (first.data as { version: number }).version;

    // The child dies while it opens the upload; BullMQ ends it for stalling, which wakes the tasks job.
    ingest.stall = { route: "uploads", mode: "lost" };
    void runProviderSync(first);
    const pending = await handoverInProgress(run.taskId);
    const [lostKey] = keysOf(pending.outputGrants);
    run.children.failures[`bull:provider-sync:${String(first.id)}`] = "job stalled more than allowable limit";

    const second = await pickup(run);

    // Waiting on the new child is BullMQ's own signal, not a failure: the attempt count stays where it was.
    expect(second).toEqual({ waitingChildren: true });
    expect(run.job.attemptsMade).toBe(attemptsMade);
    expect(fake.syncAdds).toHaveLength(2);
    expect(fake.syncAdds[1]!.opts.jobId).toBe(`provider-sync-${run.taskId}-${version}-${attemptsMade}-1`);
    expect(fake.syncAdds[1]!.opts.jobId).not.toBe(first.id);
    const row = await rowOf(run.taskId);
    expect(row.status).toBe("running");
    expect(row.result?.pendingRun).toBeUndefined();
    expect(row.result?.runDone).toBeUndefined();
    expect(row.result?.syncResends).toBe(1);
    const grants = await grantsOf(run.taskId);
    expect(grants.find((g) => g.storageKey === lostKey)?.voidedAt).toBeInstanceOf(Date);
    // The tasks job sent nothing itself.
    expect(fake.calls.send).toBe(1);

    const outcome = await runProviderSync(childJob(1));
    expect(outcome).toEqual({ state: "answered" });
    expect(fake.calls.send).toBe(2);
    run.children.values[`bull:provider-sync:${String(childJob(1).id)}`] = outcome;
    expect(await pickup(run)).toEqual({ slept: true });
    await finishes(run);
    expect(fake.calls.send).toBe(2);
  });
});

describe("a late write from the pickup that lost the handover", () => {
  it("leaves the row as the pickup that took over left it, once that pickup cleared pendingRun and stored a new answer", async () => {
    fake.vendor.output = "inline";
    const run = await seedRun();
    // The first pickup stops while it opens the upload, and comes back after another pickup took over.
    const release = holdNext("uploads");
    const stale = pickup(run).then((ended) => ended, (err: unknown) => ({ threw: err }));
    await handoverInProgress(run.taskId);

    run.job.stalledCounter = 1;
    expect(await pickup(run)).toEqual({ slept: true });
    const taken = await rowOf(run.taskId);
    expect(taken.result?.pendingRun).toBeUndefined();
    expect(taken.result?.runDone).toEqual(expect.any(Object));

    release();
    await stale;

    const after = await rowOf(run.taskId);
    expect(after.result?.runDone).toEqual(taken.result?.runDone);
    expect(after.result?.outputGrants).toEqual(taken.result?.outputGrants);
    expect(after.result?.pendingRun).toBeUndefined();
    expect(after.status).toBe("running");
    await finishes(run);
    expect(fake.calls.send).toBe(2);
  });
});

describe("a provider-sync child delivered again", () => {
  it("answers answered without sending when every output's instance is there", async () => {
    fake.vendor.sync = true;
    const run = await seedRun();
    expect(await pickup(run)).toEqual({ waitingChildren: true });
    // The child's first delivery dies after the ft_ instance was created, before runDone was written.
    ingest.stall = { route: "ft", mode: "lost-after-create" };
    void runProviderSync(childJob(0));
    const pending = await handoverInProgress(run.taskId);
    await vi.waitFor(() => expect(ingest.created.size).toBe(1));

    const outcome = await runProviderSync(childJob(0));

    expect(outcome).toEqual({ state: "answered" });
    expect(fake.calls).toEqual({ plan: 1, send: 1, recover: 0, poll: 0 });
    const row = await rowOf(run.taskId);
    expect(row.result?.pendingRun).toBeUndefined();
    expect(row.result?.runDone).toEqual(pending.runDone);
    expect(row.result?.outputGrants).toEqual(pending.outputGrants);
  });
});

// ── A run asking for several results: each cell hands over on its own result step (inner#2037) ──────────────────

/** A result step of a run asking for several results. */
interface StepRow {
  id: string;
  position: number;
  status: string;
  output: Record<string, unknown>;
}

/**
 * The run's result steps, by position.
 * @param taskId - The task.
 * @returns Its result steps.
 */
async function stepsOf(taskId: string): Promise<StepRow[]> {
  return await sql<StepRow[]>`SELECT id, position, status, output FROM task_upstream_steps
    WHERE task_id = ${taskId} AND output->>'type' = 'generationResult' ORDER BY position`;
}

/**
 * Wait until the cell whose request was stalled is the only one still handing over. The cells of a pickup hand over side
 * by side, so any of them can hold `pendingRun` for a moment (inner#2326).
 * @param taskId - The task.
 * @param handedOver - How many other cells must have finished their handover.
 * @returns The stalled cell and the `pendingRun` its step holds.
 */
async function cellHandoverInProgress(taskId: string, handedOver: number): Promise<{ position: number; pending: { runDone: Record<string, unknown>; outputGrants: unknown[] } }> {
  const step = await vi.waitFor(async () => {
    const steps = await stepsOf(taskId);
    const [stalled, ...rest] = steps.filter((s) => s.output.pendingRun !== undefined);
    expect(rest).toEqual([]);
    expect(steps.filter((s) => s.output.outputGrants !== undefined)).toHaveLength(handedOver);
    expect(keysOf((stalled?.output.pendingRun as { outputGrants: unknown } | undefined)?.outputGrants ?? [])).toContain(ingest.stalledKey);
    return stalled!;
  }, { timeout: 10_000, interval: 50 });
  expect(step.output.runDone).toBeUndefined();
  return { position: step.position, pending: step.output.pendingRun as { runDone: Record<string, unknown>; outputGrants: unknown[] } };
}

/**
 * The step of one cell.
 * @param taskId - The task.
 * @param position - The cell.
 * @returns Its step.
 */
async function cellOf(taskId: string, position: number): Promise<StepRow> {
  return (await stepsOf(taskId)).find((step) => step.position === position)!;
}

/**
 * Deliver every cell's stored output message and run the pickup they wake: the task completes with every cell done,
 * charged once.
 * @param run - The run.
 * @returns Nothing.
 */
async function cellsFinish(run: Run): Promise<void> {
  const steps = await stepsOf(run.taskId);
  for (const step of steps) {
    expect(step.output.pendingRun).toBeUndefined();
    for (const key of keysOf(step.output.outputGrants)) await deliverMessage(key);
  }
  const ended = await pickup(run);
  expect(ended).not.toMatchObject({ returned: { failed: true } });
  const row = await rowOf(run.taskId);
  expect(row.status).toBe("completed");
  expect((await stepsOf(run.taskId)).map((step) => step.status)).toEqual(steps.map(() => "done"));
  expect(await chargesOf(run.taskId)).toBe(1);
  await pickup(run);
  expect(await chargesOf(run.taskId)).toBe(1);
}

describe("a cell of a run asking for several results", () => {
  it("holds pendingRun on its step while its instance is created, then swaps it for runDone and outputGrants", async () => {
    const run = await seedRun(0, 2);
    const release = holdNext("ft");

    const first = pickup(run);
    const { position, pending } = await cellHandoverInProgress(run.taskId, 1);
    expect((await cellOf(run.taskId, position)).output.outputGrants).toBeUndefined();
    expect(JSON.stringify(pending.runDone)).toContain(VENDOR_URL);

    release();
    await expect(first).resolves.toEqual({ slept: true });

    const after = await cellOf(run.taskId, position);
    expect(after.output.pendingRun).toBeUndefined();
    expect(after.output.runDone).toEqual(pending.runDone);
    expect(after.output.outputGrants).toEqual(pending.outputGrants);
    expect(fake.calls.send).toBe(2);
    await cellsFinish(run);
  });

  it("calls no vendor for a cell whose pendingRun has its instance there, and turns it into runDone", async () => {
    const run = await seedRun(0, 2);
    ingest.stall = { route: "ft", mode: "lost-after-create" };
    void pickup(run);
    const { position, pending } = await cellHandoverInProgress(run.taskId, 1);
    await vi.waitFor(() => expect(ingest.created.size).toBe(2));

    run.job.stalledCounter = 1;
    expect(await pickup(run)).toEqual({ slept: true });

    expect(fake.calls).toEqual({ plan: 2, send: 2, recover: 0, poll: 0 });
    const cell = await cellOf(run.taskId, position);
    expect(cell.output.pendingRun).toBeUndefined();
    expect(cell.output.runDone).toEqual(pending.runDone);
    await cellsFinish(run);
    expect(fake.calls.send).toBe(2);
  });

  it("voids an inline cell's grants, clears its pendingRun and sends that cell again in the same pickup when its bytes were lost", async () => {
    fake.vendor.output = "inline";
    const run = await seedRun(0, 2);
    ingest.stall = { route: "uploads", mode: "lost" };
    void pickup(run);
    const { position, pending } = await cellHandoverInProgress(run.taskId, 1);
    const [lostKey] = keysOf(pending.outputGrants);

    run.job.stalledCounter = 1;
    expect(await pickup(run)).toEqual({ slept: true });

    expect(fake.calls).toEqual({ plan: 2, send: 3, recover: 1, poll: 0 });
    expect((await grantsOf(run.taskId)).find((g) => g.storageKey === lostKey)?.voidedAt).toBeInstanceOf(Date);
    const cell = await cellOf(run.taskId, position);
    expect(cell.output.pendingRun).toBeUndefined();
    const [freshKey] = keysOf(cell.output.outputGrants);
    expect(freshKey).not.toBe(lostKey);
    expect(ingest.created.get(freshKey!)?.prefix).toBe("up");
    await cellsFinish(run);
    expect(fake.calls.send).toBe(3);
  });

  it("a cell's provider-sync child delivered again sends that cell again in place when its bytes were lost", async () => {
    fake.vendor.output = "inline";
    fake.vendor.sync = true;
    const run = await seedRun(0, 2);
    expect(await pickup(run)).toEqual({ waitingChildren: true });
    expect(fake.syncAdds).toHaveLength(2);

    ingest.stall = { route: "uploads", mode: "lost" };
    void runProviderSync(childJob(0));
    const { position, pending } = await cellHandoverInProgress(run.taskId, 0);
    expect((childJob(0).data as { cell: { index: number } }).cell.index).toBe(position);
    const [lostKey] = keysOf(pending.outputGrants);

    const outcome = await runProviderSync(childJob(0));

    expect(outcome).toEqual({ state: "answered" });
    expect(fake.calls).toEqual({ plan: 2, send: 2, recover: 1, poll: 0 });
    expect((await grantsOf(run.taskId)).find((g) => g.storageKey === lostKey)?.voidedAt).toBeInstanceOf(Date);
    const cell = await cellOf(run.taskId, position);
    expect(cell.output.pendingRun).toBeUndefined();
    expect(keysOf(cell.output.outputGrants)[0]).not.toBe(lostKey);

    const other = await runProviderSync(childJob(1));
    run.children.values[`bull:provider-sync:${String(childJob(0).id)}`] = outcome;
    run.children.values[`bull:provider-sync:${String(childJob(1).id)}`] = other;
    expect(await pickup(run)).toEqual({ slept: true });
    expect(fake.syncAdds).toHaveLength(2);
    await cellsFinish(run);
    expect(fake.calls.send).toBe(3);
  });

  it("a tasks job whose cell child already ended clears the cell's pendingRun, counts the resend on its step and adds a child under a new id", async () => {
    fake.vendor.output = "inline";
    fake.vendor.sync = true;
    const run = await seedRun(0, 2);
    expect(await pickup(run)).toEqual({ waitingChildren: true });
    const first = childJob(0);
    const version = (first.data as { version: number }).version;

    ingest.stall = { route: "uploads", mode: "lost" };
    void runProviderSync(first);
    const { position, pending } = await cellHandoverInProgress(run.taskId, 0);
    const [lostKey] = keysOf(pending.outputGrants);
    run.children.failures[`bull:provider-sync:${String(first.id)}`] = "job stalled more than allowable limit";
    run.children.values[`bull:provider-sync:${String(childJob(1).id)}`] = await runProviderSync(childJob(1));

    expect(await pickup(run)).toEqual({ waitingChildren: true });

    expect(run.job.attemptsMade).toBe(0);
    expect(fake.syncAdds).toHaveLength(3);
    expect(fake.syncAdds[2]!.opts.jobId).toBe(`provider-sync-${run.taskId}-c${position}-${version}-0-1`);
    const cell = await cellOf(run.taskId, position);
    expect(cell.output.pendingRun).toBeUndefined();
    expect(cell.output.runDone).toBeUndefined();
    expect(cell.output.syncResends).toBe(1);
    expect((await grantsOf(run.taskId)).find((g) => g.storageKey === lostKey)?.voidedAt).toBeInstanceOf(Date);
    expect(fake.calls.send).toBe(2);

    const outcome = await runProviderSync(childJob(2));
    expect(outcome).toEqual({ state: "answered" });
    run.children.values[`bull:provider-sync:${String(childJob(2).id)}`] = outcome;
    expect(await pickup(run)).toEqual({ slept: true });
    await cellsFinish(run);
    expect(fake.calls.send).toBe(3);
  });

  it("leaves a cell as the pickup that took it over left it, when the pickup that lost its handover writes late", async () => {
    fake.vendor.output = "inline";
    const run = await seedRun(0, 2);
    const release = holdNext("uploads");
    const stale = pickup(run).then((ended) => ended, (err: unknown) => ({ threw: err }));
    const { position } = await cellHandoverInProgress(run.taskId, 1);

    run.job.stalledCounter = 1;
    expect(await pickup(run)).toEqual({ slept: true });
    const taken = await cellOf(run.taskId, position);
    expect(taken.output.pendingRun).toBeUndefined();
    expect(taken.output.runDone).toEqual(expect.any(Object));

    release();
    await stale;

    const after = await cellOf(run.taskId, position);
    expect(after.output.runDone).toEqual(taken.output.runDone);
    expect(after.output.outputGrants).toEqual(taken.output.outputGrants);
    expect(after.output.pendingRun).toBeUndefined();
    expect(after.status).toBe(taken.status);
    await cellsFinish(run);
    expect(fake.calls.send).toBe(3);
  });
});
