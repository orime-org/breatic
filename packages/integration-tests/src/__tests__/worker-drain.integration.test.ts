// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker drain protocol on real BullMQ and Redis (inner#2287). The workers `createWorker` built are this instance;
 * a plain BullMQ `Worker` on its own connection stands in for
 * another instance consuming the same queue, since `pauseAllWorkers` only reaches the workers core created.
 *
 * - `pauseAllWorkers` stops this instance taking jobs even when its fetch was blocked at pause time, and waits for the
 *   job it was running.
 * - `requeueActiveJobs` puts a running job back to wait with its attempts and stalled count unchanged, and another
 *   instance picks it up.
 *
 * Each case has its own queue: `pauseAllWorkers` pauses every worker created so far in this process.
 */

import { afterAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import {
  activeJobsByQueue,
  createQueue,
  createWorker,
  getQueueRedis,
  initCore,
  pauseAllWorkers,
  requeueActiveJobs,
} from "@breatic/core";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}

const RUN = crypto.randomUUID().slice(0, 8);
const queues: ReturnType<typeof createQueue>[] = [];
const others: Worker[] = [];
/** Releases for processors a case holds open, so a failed case cannot hang the closes below. */
const holds: Array<() => void> = [];

afterAll(async () => {
  for (const release of holds) release();
  await Promise.all(others.map((w) => w.close()));
  for (const q of queues) {
    await q.obliterate({ force: true });
    await q.close();
  }
});

/**
 * A connection of its own to the queue Redis, as another worker instance has.
 * @returns BullMQ connection options.
 */
function otherInstanceConnection(): ConnectionOptions {
  const url = new URL(process.env.REDIS_QUEUE_URL!);
  return { host: url.hostname, port: Number(url.port), db: Number(url.pathname.slice(1)) || 0, maxRetriesPerRequest: null };
}

/**
 * A queue for one case.
 * @param label - What the case is about.
 * @returns The queue's name and the queue.
 */
function queueFor(label: string): { name: string; queue: ReturnType<typeof createQueue> } {
  const name = `drain-${label}-${RUN}`;
  const queue = createQueue(name);
  queues.push(queue);
  return { name, queue };
}

/**
 * Start another instance's worker on a queue.
 * @param name - The queue.
 * @param processed - Where it records the ids it ran.
 * @returns The worker, ready.
 */
async function startOtherInstance(name: string, processed: string[]): Promise<Worker> {
  const worker = new Worker(name, async (job: Job) => {
    processed.push(job.id!);
    return "other";
  }, { connection: otherInstanceConnection() });
  worker.on("error", () => {});
  others.push(worker);
  await worker.waitUntilReady();
  return worker;
}

/**
 * Wait until a condition holds.
 * @param condition - The condition.
 * @param withinMs - How long to wait.
 * @param what - What is awaited, for the failure message.
 */
async function until(condition: () => boolean | Promise<boolean>, withinMs: number, what: string): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${what} did not happen within ${withinMs} ms`);
}

/**
 * Wait a fixed time.
 * @param ms - How long.
 */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("pauseAllWorkers on real BullMQ", () => {
  it("takes no job added after it resolves, even though the worker was blocked waiting for one at pause time", async () => {
    const { name, queue } = queueFor("blocked");
    const taken: string[] = [];
    const worker = createWorker(name, async (job: Job) => {
      taken.push(job.id!);
    });
    worker.on("error", () => {});
    await worker.waitUntilReady();
    // Let the main loop reach its blocking fetch on the empty queue.
    await pause(500);

    await pauseAllWorkers();
    const job = await queue.add("run", { n: 1 });
    await pause(1_500);

    expect(taken).toEqual([]);
    expect(await job.getState()).toBe("waiting");
  });

  it("waits for the job running at pause time to finish before it resolves", async () => {
    const { name, queue } = queueFor("running");
    let started = false;
    let finishedAt = 0;
    const worker = createWorker(name, async () => {
      started = true;
      await pause(800);
      finishedAt = Date.now();
      return "done";
    });
    worker.on("error", () => {});
    const job = await queue.add("run", { n: 1 });
    await until(() => started, 10_000, "the job starting");

    expect(activeJobsByQueue()).toEqual({ [name]: [job.id!] });

    await pauseAllWorkers();
    const resolvedAt = Date.now();

    expect(finishedAt).toBeGreaterThan(0);
    expect(finishedAt).toBeLessThanOrEqual(resolvedAt);
    expect(await job.getState()).toBe("completed");
    expect(activeJobsByQueue()).toEqual({});
  });

  it("leaves the jobs added after it to another instance on the same queue", async () => {
    const { name, queue } = queueFor("two-instances");
    const drainedTook: string[] = [];
    const drained = createWorker(name, async (job: Job) => {
      drainedTook.push(job.id!);
    });
    drained.on("error", () => {});
    await drained.waitUntilReady();
    const otherTook: string[] = [];
    await startOtherInstance(name, otherTook);
    await pause(300);

    await pauseAllWorkers();
    const jobs = await Promise.all([1, 2, 3].map((n) => queue.add("run", { n })));
    await until(() => otherTook.length === 3, 10_000, "the other instance taking all three jobs");

    expect(drainedTook).toEqual([]);
    expect([...otherTook].sort()).toEqual(jobs.map((j) => j.id!).sort());
  });
});

describe("requeueActiveJobs on real BullMQ", () => {
  it("puts a running job back to wait with attemptsMade and stc unchanged, and another instance runs it", async () => {
    const { name, queue } = queueFor("requeue");
    let started = false;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    holds.push(release);
    const worker = createWorker(name, async () => {
      started = true;
      await held;
      return "old instance";
    });
    worker.on("error", () => {});
    const job = await queue.add("run", { n: 1 }, { attempts: 3 });
    await until(() => started, 10_000, "the job starting");

    const key = `bull:${name}:${job.id!}`;
    const attemptsBefore = await getQueueRedis().hget(key, "attemptsMade");
    const stcBefore = await getQueueRedis().hget(key, "stc");

    // As at the shutdown deadline: the worker is closing (takes nothing new) while its job still runs. The deadline
    // comes 4 s after the close began, by when the close has cut the worker's blocking fetch; a fetch still waiting
    // would take the job put back. BullMQ names only that connection, `bull:<queue name in base64>`.
    const closing = worker.close();
    const blockingFetch = `name=bull:${Buffer.from(name).toString("base64")} `;
    await until(async () => !String(await getQueueRedis().client("LIST")).includes(blockingFetch), 10_000, "the closing worker's blocking fetch ending");
    const outcome = await requeueActiveJobs();

    expect(outcome).toEqual([{ queue: name, jobId: job.id!, result: 0 }]);
    expect(await queue.getJobState(job.id!)).toBe("waiting");
    expect(await getQueueRedis().hget(key, "attemptsMade")).toBe(attemptsBefore);
    expect(await getQueueRedis().hget(key, "stc")).toBe(stcBefore);
    expect(activeJobsByQueue()).toEqual({});

    const otherTook: string[] = [];
    await startOtherInstance(name, otherTook);
    await until(async () => (await queue.getJobState(job.id!)) === "completed", 10_000, "the other instance completing the job");

    expect(otherTook).toEqual([job.id!]);
    expect((await queue.getJob(job.id!))?.returnvalue).toBe("other");

    release();
    await closing;
  });
});
