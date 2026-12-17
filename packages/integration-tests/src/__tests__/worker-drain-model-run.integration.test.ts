// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Draining one worker instance in the middle of an async model run (inner#2287), on real
 * PostgreSQL, Redis and BullMQ, at three moments: just after the async submit returned its request id, while the job
 * sleeps in delayed waiting on the model, and with the output's completion message already queued. Whichever moment,
 * the task completes, the vendor saw one submission, credits are charged once, and every step after the drain runs on
 * the instance that was not drained.
 *
 * Two instances in one process: the drained one is a worker `createWorker` built, with its own completion pull loop,
 * drained by the real drain controller (`pauseAllWorkers` reaches only the workers core created); the other is a
 * plain BullMQ `Worker` on its own connection with its own pull loop, as `worker-drain.integration.test.ts` stands one
 * in. Both run the real `runTask`. The other instance's worker starts when the drain starts, so the steps before the
 * drain are certainly the drained instance's; its pull loop runs from the start. The outside boundaries are doubles:
 * provider's media runner (counting submissions, answering running with a request id, then done with a link), the
 * ingest Worker over `fetch`, and the shared outbox both pull loops lease from.
 *
 * Each case has its own queue: `pauseAllWorkers` pauses every worker core created so far in this process.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as mediaModule from "@breatic/provider/media";
import type { MediaAnswer, MediaTicket } from "@breatic/provider/media";

const fake = vi.hoisted(() => {
  /** Calls the vendor-facing runner received. */
  const calls = { plan: 0, send: 0, recover: 0, poll: 0 };
  /** Run inside the submission, right as it returns its request id. */
  const hooks = { afterSend: null as (() => void) | null, askAgainMs: 300 };
  const noop = (): void => undefined;
  const logger: Record<string, unknown> = { trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop };
  logger.child = () => logger;
  return { calls, hooks, logger };
});

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({ fullStream: (async function* () {})(), text: Promise.resolve(""), usage: Promise.resolve({ totalTokens: 0 }) }),
  stepCountIs: (_count: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

/** The vendor's link for the output. */
const VENDOR_URL = "https://vendor.example/tmp/drain-run.png";
/** A catalog image model the worker sends without a prompt rewrite. */
const MODEL = "seedream-v5.5-text-to-image";
const NONE = { clones: [], retiredClones: [], warnings: [] };

// provider's media runner: an async upstream. The submission answers running with its request id; asking again answers
// done with one link output.
vi.mock("@breatic/provider/media", async (importOriginal) => ({
  ...(await importOriginal<typeof mediaModule>()),
  createMediaRunner: () => ({
    plan: async () => (fake.calls.plan++, {
      state: "send",
      ticket: { version: 1, model: MODEL, phase: "send", steps: [{ kind: "generate", status: "pending" }] } as unknown as MediaTicket,
      step: { kind: "generate" },
      ...NONE,
    }),
    send: async (): Promise<MediaAnswer> => {
      fake.calls.send++;
      const answer = {
        state: "running",
        ticket: { version: 2, model: MODEL, phase: "running", requestId: "req-1" },
        askAgainAt: Date.now() + fake.hooks.askAgainMs,
        ...NONE,
      } as unknown as MediaAnswer;
      fake.hooks.afterSend?.();
      return answer;
    },
    recover: async () => {
      fake.calls.recover++;
      throw new Error("no send here is ever cut");
    },
    poll: async (): Promise<MediaAnswer> => (fake.calls.poll++, {
      state: "done",
      outputs: [{ kind: "url", url: VENDOR_URL }],
      costs: [{ state: "known", usd: 2, source: "billing" }],
      servedBy: "wavespeed",
      passedOverCosts: [],
      ...NONE,
    } as unknown as MediaAnswer),
    ticketFromLegacy: async () => {
      throw new Error("no task here is from before provider");
    },
    abandon: () => ({ costs: [] }),
  }),
}));

vi.mock("@breatic/core", async (importOriginal) => ({ ...(await importOriginal<typeof coreModule>()), logger: fake.logger }));

import { activeJobsByQueue, createPgClient, createQueue, createWorker, env, initCore, loadLocales, pauseAllWorkers } from "@breatic/core";
import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { verifyUploadTicket, workflowInstanceId } from "@breatic/shared";
import { createDrainController } from "@worker/drain.js";
import { runTask, type TaskJobData } from "@worker/handlers/dispatch.js";
import { routeCompletion } from "@worker/completions/route-completion.js";
import { startCompletionPullLoop, type CompletionPullLoop } from "@worker/completions/pull-loop.js";

const RUN = randomUUID().slice(0, 8);
let sql: ReturnType<typeof createPgClient>;
const queues: ReturnType<typeof createQueue>[] = [];
const others: Worker[] = [];
const loops: CompletionPullLoop[] = [];

beforeAll(() => {
  initCore(process.env);
  loadLocales();
  initConfiguredProvider();
  sql = createPgClient(inject("DATABASE_URL"), { name: "worker-drain-model-run", max: 4, prepare: false });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await Promise.all(loops.map((loop) => loop.stop()));
  await Promise.all(others.map((w) => w.close()));
  for (const q of queues) {
    await q.obliterate({ force: true });
    await q.close();
  }
  await sql.end({ timeout: 1 });
});

// ── The ingest Worker ────────────────────────────────────────────────────────

/** The ft_ instances created, by storage key. */
const created = new Map<string, { waiter: unknown; contentType: string }>();

/**
 * The ingest Worker, answered over `fetch`: it creates ft_ instances, which read as running.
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
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  if (method === "POST" && url.pathname === "/workflows/ft") {
    if (ticket === null) return new Response("bad ticket", { status: 401 });
    created.set(ticket.storageKey, { waiter: body.waiter, contentType: ticket.contentType });
    return json({});
  }
  const instance = /^\/workflows\/(ft_[0-9a-f]+)$/.exec(url.pathname);
  if (method === "GET" && instance !== null) {
    for (const key of created.keys()) {
      if ((await workflowInstanceId("ft", key)) === instance[1]) return json({ status: "running" });
    }
    return new Response("not found", { status: 404 });
  }
  return new Response(`no route ${method} ${url.pathname}`, { status: 404 });
}

/**
 * The message the ft_ instance writes once its object landed.
 * @param storageKey - The grant it stored into.
 * @returns The message.
 */
async function messageOf(storageKey: string): Promise<Record<string, unknown>> {
  const made = created.get(storageKey);
  if (made === undefined) throw new Error(`no instance was created for ${storageKey}`);
  return {
    kind: "fetch_finished",
    objectId: storageKey,
    source: await workflowInstanceId("ft", storageKey),
    waiter: made.waiter,
    status: "done",
    report: { storageKey, sha256: randomBytes(32).toString("hex"), sizeBytes: 2_048, contentType: made.contentType, width: 64, height: 64 },
  };
}

// ── The shared outbox ────────────────────────────────────────────────────────

/**
 * The shared completion outbox both instances pull: a pull leases what is pending, an acknowledgement removes it.
 */
class Outbox {
  readonly stored: { id: string; body: unknown; leaseId: string | null }[] = [];

  /**
   * Append one message.
   * @param body - The message.
   */
  append(body: unknown): void {
    this.stored.push({ id: randomUUID(), body, leaseId: null });
  }

  /**
   * A pull client for one instance: a long poll that hands out pending messages, and ends when the loop is stopped.
   * @returns The client.
   */
  client(): Parameters<typeof startCompletionPullLoop>[0]["client"] {
    return {
      pull: async (request, signal) => {
        for (;;) {
          if (signal?.aborted === true) throw new DOMException("aborted", "AbortError");
          const free = this.stored.filter((m) => m.leaseId === null).slice(0, request.batch_size);
          if (free.length > 0) {
            return {
              messages: free.map((m) => {
                m.leaseId = randomUUID();
                return { lease_id: m.leaseId, id: m.id, timestamp_ms: Date.now(), attempts: 1, body: m.body };
              }),
            };
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
      ack: async (request) => {
        for (const { lease_id } of request.acks) {
          const index = this.stored.findIndex((m) => m.leaseId === lease_id);
          if (index >= 0) this.stored.splice(index, 1);
        }
        for (const { lease_id } of request.retries) {
          const message = this.stored.find((m) => m.leaseId === lease_id);
          if (message !== undefined) message.leaseId = null;
        }
      },
    };
  }
}

// ── Fixtures ────────────────────────────────────────────────────────────────

/** Which instance ran what. */
type Instance = "drained" | "other";

/** One case's two instances, queue and task. */
interface Rig {
  taskId: string;
  jobId: string;
  queue: ReturnType<typeof createQueue>;
  outbox: Outbox;
  /** Each pickup of the task's job, by instance, in order. */
  pickups: Instance[];
  /** Each completion message routed, by the instance whose pull loop took it. */
  routed: Instance[];
  drain: ReturnType<typeof createDrainController>;
  /** Start the other instance's worker. */
  startOther: () => Promise<void>;
  /** Add the task's job. */
  start: () => Promise<void>;
}

/**
 * A connection of its own to the queue Redis, as another worker instance has.
 * @returns BullMQ connection options.
 */
function otherInstanceConnection(): ConnectionOptions {
  const url = new URL(process.env.REDIS_QUEUE_URL!);
  return { host: url.hostname, port: Number(url.port), db: Number(url.pathname.slice(1)) || 0, maxRetriesPerRequest: null };
}

/**
 * Seed an owner, Studio, Project and a running image task, and stand up both instances on a queue of the case's own.
 * @param label - What the case is about.
 * @returns The rig.
 */
async function rig(label: string): Promise<Rig> {
  const ownerId = randomUUID();
  const studioId = randomUUID();
  const projectId = randomUUID();
  const spaceId = randomUUID();
  const taskId = randomUUID();
  await sql`INSERT INTO users (id, email, email_verified, membership_tier) VALUES (${ownerId}, ${`drain-run-${ownerId}@example.com`}, true, 'base')`;
  await sql`INSERT INTO studios (id, created_by_user_id, slug, type, name) VALUES (${studioId}, ${ownerId}, ${studioId}, 'personal', 'Drain run')`;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studioId}, ${ownerId}, 'admin')`;
  await sql`INSERT INTO projects (id, studio_id, created_by_user_id, name, slug) VALUES (${projectId}, ${studioId}, ${ownerId}, 'Drain run', ${`drain-run-${projectId}`})`;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${projectId}, ${ownerId}, 'owner', null)`;
  await sql`INSERT INTO tasks (id, user_id, project_id, space_id, task_type, mode, model, params, status, started_at)
    VALUES (${taskId}, ${ownerId}, ${projectId}, ${spaceId}, 'image', 'append', ${MODEL}, ${sql.json({ prompt: "a cat" })}, 'running', now())`;
  const data: TaskJobData = { taskId, taskType: "image", userId: ownerId, projectId, spaceId, params: { prompt: "a cat" }, model: MODEL, targetNodeIds: [], mode: "append" };

  const name = `drain-run-${label}-${RUN}`;
  const queue = createQueue(name);
  queues.push(queue);
  const outbox = new Outbox();
  const pickups: Instance[] = [];
  const routed: Instance[] = [];
  const jobId = `job-${taskId}`;

  /**
   * One instance's processor: the real dispatcher.
   * @param instance - The instance.
   * @returns The processor.
   */
  const processorOf = (instance: Instance) => async (job: Job, token?: string): Promise<unknown> => {
    pickups.push(instance);
    return await runTask(job as Job<TaskJobData>, token);
  };
  /**
   * One instance's pull loop over the shared outbox, waking jobs on this case's queue.
   * @param instance - The instance.
   * @returns The loop.
   */
  const loopOf = (instance: Instance): CompletionPullLoop => {
    const loop = startCompletionPullLoop({
      client: outbox.client(),
      route: async (body) => {
        routed.push(instance);
        return await routeCompletion(body, {
          getJob: async (_queue, id) => queue.getJob(id),
          enqueueSettlement: async () => undefined,
        });
      },
    });
    loops.push(loop);
    return loop;
  };

  const drained = createWorker(name, processorOf("drained"));
  drained.on("error", () => {});
  await drained.waitUntilReady();
  const drainedLoop = loopOf("drained");
  loopOf("other");
  const drain = createDrainController({
    pauseAll: pauseAllWorkers,
    stopPull: () => drainedLoop.stop(),
    activeJobsByQueue,
    now: () => new Date(),
    log: { info: () => undefined, error: () => undefined },
  });

  return {
    taskId,
    jobId,
    queue,
    outbox,
    pickups,
    routed,
    drain,
    startOther: async () => {
      const worker = new Worker(name, processorOf("other"), { connection: otherInstanceConnection() });
      worker.on("error", () => {});
      others.push(worker);
      await worker.waitUntilReady();
    },
    start: async () => {
      await queue.add("run-task", data, { jobId, attempts: 3 });
    },
  };
}

/**
 * Wait until a condition holds.
 * @param condition - The condition.
 * @param what - What is awaited, for the failure message.
 * @param withinMs - How long to wait.
 */
async function until(condition: () => boolean | Promise<boolean>, what: string, withinMs = 15_000): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${what} did not happen within ${withinMs} ms`);
}

/**
 * The task's status and billing.
 * @param taskId - The task.
 * @returns Its fields.
 */
async function rowOf(taskId: string): Promise<{ status: string; billedAt: Date | null; result: Record<string, unknown> | null }> {
  const [row] = await sql<{ status: string; billedAt: Date | null; result: Record<string, unknown> | null }[]>`
    SELECT status, billed_at AS "billedAt", result FROM tasks WHERE id = ${taskId}`;
  return row!;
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
 * The storage key of the one output grant the run opened, once its ft_ instance exists.
 * @param taskId - The task.
 * @returns The key.
 */
async function outputKey(taskId: string): Promise<string> {
  let key: string | undefined;
  await until(async () => {
    const [row] = await sql<{ storageKey: string }[]>`SELECT storage_key AS "storageKey" FROM upload_grants WHERE generation_task_id = ${taskId}`;
    key = row?.storageKey;
    return key !== undefined && created.has(key);
  }, "the output's ft_ instance being created");
  return key!;
}

/**
 * Wait until the job sleeps in delayed and no instance runs it.
 * @param r - The rig.
 * @returns Nothing.
 */
async function asleep(r: Rig): Promise<void> {
  await until(async () => (await r.queue.getJobState(r.jobId)) === "delayed" && !Object.values(activeJobsByQueue()).flat().includes(r.jobId), "the job sleeping in delayed");
}

/**
 * The task completes, the vendor saw one submission, it is charged once, and every pickup and message after the drain
 * was the other instance's.
 * @param r - The rig.
 * @param drainedPickups - How many pickups the drained instance made before the drain.
 * @returns Nothing.
 */
async function completesOnTheOther(r: Rig, drainedPickups: number): Promise<void> {
  await until(async () => (await rowOf(r.taskId)).status === "completed", "the task completing", 30_000);
  const row = await rowOf(r.taskId);
  expect(row.billedAt).toBeInstanceOf(Date);
  expect(fake.calls).toEqual({ plan: 1, send: 1, recover: 0, poll: 1 });
  expect(await chargesOf(r.taskId)).toBe(1);
  expect(r.drain.info().state).toBe("drained");
  expect(r.pickups.slice(0, drainedPickups)).toEqual(Array(drainedPickups).fill("drained"));
  expect(r.pickups.length).toBeGreaterThan(drainedPickups);
  expect(r.pickups.slice(drainedPickups).every((instance) => instance === "other")).toBe(true);
  expect(r.routed).toEqual(["other"]);
  expect(r.outbox.stored).toEqual([]);
}

beforeEach(() => {
  fake.calls.plan = 0;
  fake.calls.send = 0;
  fake.calls.recover = 0;
  fake.calls.poll = 0;
  fake.hooks.afterSend = null;
  fake.hooks.askAgainMs = 300;
  created.clear();
  vi.stubGlobal("fetch", vi.fn(ingestDouble));
});

// ── Cases ───────────────────────────────────────────────────────────────────

describe("draining one of two instances in the middle of an async model run", () => {
  it("just after the async submit returned its request id: the other instance asks again, stores, bills and delivers", async () => {
    const r = await rig("submitted");
    // The drain arrives while the drained instance still runs the pickup whose submission just answered.
    fake.hooks.afterSend = () => r.drain.drain();
    await r.start();
    await until(() => fake.calls.send === 1, "the submission");
    await r.startOther();
    await until(() => r.drain.info().state === "drained", "the drain completing");

    const key = await outputKey(r.taskId);
    r.outbox.append(await messageOf(key));

    await completesOnTheOther(r, 1);
  });

  it("while the job sleeps in delayed waiting on the model: the other instance asks again, stores, bills and delivers", async () => {
    // Long enough that the drained instance cannot take the job back before its pause.
    fake.hooks.askAgainMs = 2_000;
    const r = await rig("sleeping");
    await r.start();
    await until(() => fake.calls.send === 1, "the submission");
    await asleep(r);

    r.drain.drain();
    await r.startOther();
    await until(() => r.drain.info().state === "drained", "the drain completing");

    const key = await outputKey(r.taskId);
    r.outbox.append(await messageOf(key));

    await completesOnTheOther(r, 1);
  });

  it("with the output's completion message already queued: the other instance's pull loop routes it and its worker bills and delivers", async () => {
    const r = await rig("message-queued");
    await r.start();
    const key = await outputKey(r.taskId);
    await asleep(r);
    expect(fake.calls.poll).toBe(1);

    // The message is in the outbox when the drain arrives.
    r.outbox.append(await messageOf(key));
    r.drain.drain();
    await r.startOther();
    await until(() => r.drain.info().state === "drained", "the drain completing");

    await completesOnTheOther(r, 2);
  });
});
