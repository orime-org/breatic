// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker's shutdown on SIGTERM or SIGINT (inner#2287 design 4.3): the health probe stops first, then every drain
 * runs under the deadline. Drains that settle in time end the process with code 0. At the deadline the running jobs go
 * back to wait right before the exit, the move bounded by `requeueTimeoutMs` so a Redis that never answers cannot hold
 * the process. A second signal does nothing more.
 */

import { describe, expect, it, vi } from "vitest";
import type { RequeueOutcome } from "@breatic/core";

import { createShutdown, type ShutdownDeps } from "@worker/shutdown.js";

const ACTIVE = { tasks: ["job-1"], "provider-sync": ["job-2"] };

/** A promise the test settles by hand. */
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

/**
 * A promise the test settles by hand.
 * @returns It and its settlers.
 */
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A promise that never settles: the process ended. */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** What the fakes saw. */
interface Seen {
  /** Calls in the order they happened. */
  order: string[];
  /** Requeue calls made before `exitProcessAfter` ran its last step. */
  requeuesBeforeLast: number | null;
  /** Set once `last` resolved inside `exitProcessAfter`. */
  lastSettled: boolean;
}

/**
 * A shutdown over fakes: the drains are one hand-settled promise, `exitProcessAfter` runs its last step and then never
 * returns, as the real one ends the process.
 * @param over - What differs from the defaults.
 * @returns The shutdown, its dependencies, the drain's settlers and what the fakes saw.
 */
function setup(over: Partial<ShutdownDeps> = {}): {
  shutdown: (signal: string) => Promise<void>;
  deps: ShutdownDeps & {
    stopHealth: ReturnType<typeof vi.fn>;
    requeueActiveJobs: ReturnType<typeof vi.fn>;
    exitProcess: ReturnType<typeof vi.fn>;
    exitProcessAfter: ReturnType<typeof vi.fn>;
    log: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  };
  drain: Deferred<void>;
  drainCalls: () => number;
  seen: Seen;
} {
  const seen: Seen = { order: [], requeuesBeforeLast: null, lastSettled: false };
  const drain = deferred();
  let drainCalls = 0;
  let healthStopped = false;
  const requeueActiveJobs = vi.fn(async (): Promise<RequeueOutcome[]> => {
    seen.order.push("requeue");
    return [{ queue: "tasks", jobId: "job-1", result: 0 }];
  });
  const deps = {
    // As `health.stop()`: a second call rejects, the server no longer listening.
    stopHealth: vi.fn(async (): Promise<void> => {
      seen.order.push("stopHealth");
      if (healthStopped) throw Object.assign(new Error("Server is not running."), { code: "ERR_SERVER_NOT_RUNNING" });
      healthStopped = true;
    }),
    drains: [
      async (): Promise<void> => {
        drainCalls += 1;
        seen.order.push("drain");
        await drain.promise;
      },
    ],
    deadlineMs: 40,
    requeueTimeoutMs: 40,
    activeJobsByQueue: () => ACTIVE,
    requeueActiveJobs,
    exitProcess: vi.fn(async (code: number): Promise<never> => {
      seen.order.push(`exit:${code}`);
      return undefined as never;
    }),
    exitProcessAfter: vi.fn(async (last: () => Promise<unknown>, code: number): Promise<never> => {
      seen.order.push(`exitAfter:${code}`);
      seen.requeuesBeforeLast = requeueActiveJobs.mock.calls.length;
      await last();
      seen.lastSettled = true;
      return never<never>();
    }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...over,
  };
  return { shutdown: createShutdown(deps as ShutdownDeps), deps: deps as never, drain, drainCalls: () => drainCalls, seen };
}

describe("createShutdown", () => {
  it("logs the signal, stops the health probe before any drain runs, and exits 0 once the drains settle", async () => {
    const health = deferred();
    const { shutdown, deps, drain, drainCalls, seen } = setup({ deadlineMs: 5_000 });
    deps.stopHealth.mockImplementationOnce(async () => {
      seen.order.push("stopHealth");
      await health.promise;
    });

    const done = shutdown("SIGTERM");
    await new Promise((resolve) => setImmediate(resolve));
    expect(deps.log.info).toHaveBeenCalledWith({ signal: "SIGTERM" }, "worker_shutdown_starting");
    expect(drainCalls()).toBe(0);

    health.resolve();
    await vi.waitFor(() => expect(drainCalls()).toBe(1));
    drain.resolve();
    await done;

    expect(deps.log.info).toHaveBeenCalledWith(expect.anything(), "worker_shutdown_complete");
    expect(deps.exitProcess).toHaveBeenCalledExactlyOnceWith(0);
    expect(deps.requeueActiveJobs).not.toHaveBeenCalled();
    expect(deps.exitProcessAfter).not.toHaveBeenCalled();
    expect(seen.order).toEqual(["stopHealth", "drain", "exit:0"]);
  });

  it("at the deadline logs the running jobs, then exits 0 right after putting them back to wait, logging every outcome", async () => {
    const outcomes: RequeueOutcome[] = [
      { queue: "tasks", jobId: "job-1", result: 0 },
      { queue: "provider-sync", jobId: "job-2", error: "Missing lock for job job-2. moveToWait" },
    ];
    const { shutdown, deps, seen } = setup({ requeueActiveJobs: vi.fn(async () => outcomes) });

    void shutdown("SIGTERM");
    await vi.waitFor(() => expect(seen.lastSettled).toBe(true), { timeout: 2_000, interval: 5 });

    expect(deps.log.warn).toHaveBeenCalledWith({ active: ACTIVE }, "worker_jobs_requeue_at_shutdown");
    expect(deps.exitProcessAfter).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 0);
    // The jobs change hands only inside the exit's last step, after pending error events were sent.
    expect(seen.requeuesBeforeLast).toBe(0);
    expect(deps.requeueActiveJobs).toHaveBeenCalledOnce();
    expect(deps.log.warn).toHaveBeenCalledWith({ outcomes }, "worker_jobs_requeued");
    expect(deps.log.error).not.toHaveBeenCalled();
  });

  it("still exits when putting the jobs back never answers (Redis down), logging the bound it waited and what was running", async () => {
    const { shutdown, deps, seen } = setup({ requeueActiveJobs: vi.fn(() => never<RequeueOutcome[]>()), requeueTimeoutMs: 30 });

    void shutdown("SIGTERM");
    await vi.waitFor(() => expect(seen.lastSettled).toBe(true), { timeout: 2_000, interval: 5 });

    expect(deps.exitProcessAfter).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 0);
    expect(deps.log.error).toHaveBeenCalledWith({ timeoutMs: 30, active: ACTIVE }, "worker_jobs_requeue_timed_out");
    expect(deps.log.warn).not.toHaveBeenCalledWith(expect.anything(), "worker_jobs_requeued");
  });

  it("still exits when putting the jobs back rejects, logging the error", async () => {
    const boom = new Error("Connection is closed.");
    const { shutdown, deps, seen } = setup({ requeueActiveJobs: vi.fn(async () => Promise.reject(boom)) });

    void shutdown("SIGTERM");
    await vi.waitFor(() => expect(seen.lastSettled).toBe(true), { timeout: 2_000, interval: 5 });

    expect(deps.exitProcessAfter).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 0);
    expect(deps.log.error).toHaveBeenCalledWith({ err: boom }, "worker_jobs_requeue_failed");
  });

  it("does nothing more on a second signal while the first shutdown runs, without an unhandled rejection", async () => {
    const { shutdown, deps, drain, drainCalls } = setup({ deadlineMs: 5_000 });

    const first = shutdown("SIGTERM");
    await vi.waitFor(() => expect(drainCalls()).toBe(1));
    const second = shutdown("SIGINT");
    drain.resolve();
    await first;
    await expect(second).resolves.toBeUndefined();

    expect(deps.stopHealth).toHaveBeenCalledOnce();
    expect(drainCalls()).toBe(1);
    expect(deps.log.info.mock.calls.filter(([, msg]: unknown[]) => msg === "worker_shutdown_starting")).toEqual([[{ signal: "SIGTERM" }, "worker_shutdown_starting"]]);
    expect(deps.exitProcess).toHaveBeenCalledOnce();
  });

  it("does nothing more on a signal after the shutdown finished", async () => {
    const { shutdown, deps, drain, drainCalls } = setup({ deadlineMs: 5_000 });
    drain.resolve();
    await shutdown("SIGINT");

    await expect(shutdown("SIGTERM")).resolves.toBeUndefined();

    expect(deps.stopHealth).toHaveBeenCalledOnce();
    expect(drainCalls()).toBe(1);
    expect(deps.log.info.mock.calls.filter(([, msg]: unknown[]) => msg === "worker_shutdown_starting")).toHaveLength(1);
    expect(deps.exitProcess).toHaveBeenCalledOnce();
  });
});
