// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The register of running jobs that the worker drain protocol reads (inner#2287 design 3.2, 4.1): every processor
 * `createWorker` wraps registers its job when it starts and removes it when it ends, however it ends;
 * `pauseAllWorkers` pauses every created worker the waiting way; `requeueActiveJobs` puts every registered job back
 * with the token it holds. BullMQ is stubbed at the class boundary here; the Redis-side behaviour is in
 * `packages/integration-tests/src/__tests__/worker-drain.integration.test.ts`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type * as BullMQ from "bullmq";

type Processor = (job: Job, token?: string) => Promise<unknown>;

const { config, workers } = vi.hoisted(() => ({
  config: { REDIS_QUEUE_URL: "redis://localhost:6379/1" },
  workers: [] as Array<{ name: string; processor: Processor; pause: ReturnType<typeof vi.fn> }>,
}));

vi.mock("@core/config/env.js", () => ({ env: config, MONOREPO_ROOT: decodeURIComponent(new URL("../../../../../", import.meta.url).pathname) }));
vi.mock("bullmq", async (importOriginal) => {
  const real = await importOriginal<typeof BullMQ>();
  /** A queue or queue-events stand-in. */
  class Plain {
    /** Close nothing. */
    async close(): Promise<void> {}
  }
  /** A worker stand-in that keeps its wrapped processor and a pause spy. */
  class WorkerSpy {
    pause = vi.fn(async (): Promise<void> => {});
    /**
     * Keep the processor createWorker handed over.
     * @param name - The queue.
     * @param processor - The wrapped processor.
     */
    constructor(name: string, processor: Processor) {
      workers.push({ name, processor, pause: this.pause });
    }
    /** Close nothing. */
    async close(): Promise<void> {}
  }
  return { ...real, Queue: Plain, QueueEvents: Plain, Worker: WorkerSpy };
});

import { activeJobsByQueue, closeQueues, createWorker, pauseAllWorkers, requeueActiveJobs } from "@core/infra/queue.js";

afterEach(async () => {
  await closeQueues();
  workers.length = 0;
});

/**
 * A job as a processor sees it.
 * @param queue - Its queue.
 * @param id - Its id.
 * @param moveToWait - What putting it back answers.
 * @returns The job.
 */
function fakeJob(queue: string, id: string, moveToWait = vi.fn(async (): Promise<number> => 0)): Job {
  return { id, queueName: queue, moveToWait } as unknown as Job;
}

/**
 * A promise the test settles by hand.
 * @returns The promise and its two settlers.
 */
function gate(): { promise: Promise<void>; open: () => void; fail: (err: unknown) => void } {
  let open!: () => void;
  let fail!: (err: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

/** Let pending promise callbacks run. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/**
 * The register with each queue's ids sorted, since its order is not part of the contract.
 * @returns The sorted register.
 */
function sortedActive(): Record<string, string[]> {
  return Object.fromEntries(Object.entries(activeJobsByQueue()).map(([queue, ids]) => [queue, [...ids].sort()]));
}

describe("the running-job register createWorker keeps", () => {
  it("lists a job under its queue while its processor runs and drops it when the processor returns", async () => {
    const running = gate();
    createWorker("tasks", async () => {
      await running.promise;
      return "done";
    });
    const result = workers[0]!.processor(fakeJob("tasks", "job-1"), "token-1");
    await settle();

    expect(activeJobsByQueue()).toEqual({ tasks: ["job-1"] });

    running.open();
    await expect(result).resolves.toBe("done");
    expect(activeJobsByQueue()).toEqual({});
  });

  it("drops a job whose processor throws", async () => {
    const running = gate();
    createWorker("tasks", async () => {
      await running.promise;
    });
    const result = workers[0]!.processor(fakeJob("tasks", "job-2"), "token-2");
    await settle();
    expect(activeJobsByQueue()).toEqual({ tasks: ["job-2"] });

    running.fail(new Error("upstream refused"));
    await expect(result).rejects.toThrow("upstream refused");
    expect(activeJobsByQueue()).toEqual({});
  });

  it("drops a job whose processor ends with DelayedError (moved to the delayed queue)", async () => {
    const running = gate();
    createWorker("tasks", async () => {
      await running.promise;
      throw new DelayedError();
    });
    const result = workers[0]!.processor(fakeJob("tasks", "job-3"), "token-3");
    await settle();
    expect(activeJobsByQueue()).toEqual({ tasks: ["job-3"] });

    running.open();
    await expect(result).rejects.toBeInstanceOf(DelayedError);
    expect(activeJobsByQueue()).toEqual({});
  });

  it("keeps the jobs of each queue apart and lists no queue with nothing running", async () => {
    const running = gate();
    createWorker("tasks", async () => running.promise);
    createWorker("provider-sync", async () => running.promise);
    createWorker("mail", async () => running.promise);
    const results = [
      workers[0]!.processor(fakeJob("tasks", "a"), "ta"),
      workers[0]!.processor(fakeJob("tasks", "b"), "tb"),
      workers[1]!.processor(fakeJob("provider-sync", "c"), "tc"),
    ];
    await settle();

    expect(sortedActive()).toEqual({ tasks: ["a", "b"], "provider-sync": ["c"] });

    running.open();
    await Promise.all(results);
    expect(activeJobsByQueue()).toEqual({});
  });
});

describe("pauseAllWorkers", () => {
  it("calls pause() with no argument once on every created worker and resolves only after every pause resolves", async () => {
    createWorker("tasks", async () => undefined);
    createWorker("provider-sync", async () => undefined);
    const first = gate();
    const second = gate();
    workers[0]!.pause.mockImplementation(() => first.promise);
    workers[1]!.pause.mockImplementation(() => second.promise);

    let resolved = false;
    const paused = pauseAllWorkers().then(() => {
      resolved = true;
    });
    await settle();

    // No argument: `pause(true)` would let a fetch blocked at pause time still take a job.
    expect(workers[0]!.pause.mock.calls).toEqual([[]]);
    expect(workers[1]!.pause.mock.calls).toEqual([[]]);
    expect(resolved).toBe(false);

    first.open();
    await settle();
    expect(resolved).toBe(false);

    second.open();
    await paused;
    expect(resolved).toBe(true);
  });
});

describe("requeueActiveJobs", () => {
  it("moves every registered job back to wait with the token it holds and reports each result", async () => {
    const running = gate();
    createWorker("tasks", async () => running.promise);
    createWorker("provider-sync", async () => running.promise);
    const tasksJob = fakeJob("tasks", "a");
    const syncJob = fakeJob("provider-sync", "c");
    const results = [workers[0]!.processor(tasksJob, "token-a"), workers[1]!.processor(syncJob, "token-c")];
    await settle();

    const outcome = await requeueActiveJobs();

    expect(tasksJob.moveToWait).toHaveBeenCalledTimes(1);
    expect(tasksJob.moveToWait).toHaveBeenCalledWith("token-a");
    expect(syncJob.moveToWait).toHaveBeenCalledTimes(1);
    expect(syncJob.moveToWait).toHaveBeenCalledWith("token-c");
    expect([...outcome].sort((x, y) => x.jobId.localeCompare(y.jobId))).toEqual([
      { queue: "tasks", jobId: "a", result: 0 },
      { queue: "provider-sync", jobId: "c", result: 0 },
    ]);
    // Design 3.2: a job put back leaves the register.
    expect(activeJobsByQueue()).toEqual({});

    running.open();
    await Promise.all(results);
  });

  it("moves nothing and answers an empty list when no job is running", async () => {
    createWorker("tasks", async () => undefined);

    await expect(requeueActiveJobs()).resolves.toEqual([]);
  });
});
