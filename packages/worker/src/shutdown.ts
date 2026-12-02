// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker's shutdown on SIGTERM or SIGINT (inner#2287): the health probe stops first, then every drain runs under
 * the deadline. Jobs still running at the deadline go back to wait for another instance right before the exit; the move
 * is bounded, since a Redis that does not answer would otherwise hold the process until the orchestrator kills it, and
 * a job not put back is taken over once its lock expires.
 */

import { runGracefulShutdown, type RequeueOutcome } from "@breatic/core";

/** The logger calls the shutdown makes. */
interface ShutdownLog {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/** What the shutdown drives. */
export interface ShutdownDeps {
  /** Stop the health probe, so the instance is rotated out first. */
  stopHealth: () => Promise<void>;
  /** The teardowns, run together under the deadline. */
  drains: ReadonlyArray<() => Promise<unknown>>;
  deadlineMs: number;
  /** How long putting the running jobs back may take at the deadline. */
  requeueTimeoutMs: number;
  activeJobsByQueue: () => Record<string, string[]>;
  requeueActiveJobs: () => Promise<RequeueOutcome[]>;
  exitProcess: (code: number) => Promise<never>;
  /** End the process right after one last step. */
  exitProcessAfter: (last: () => Promise<unknown>, code: number) => Promise<never>;
  log: ShutdownLog;
}

/**
 * Build the shutdown a termination signal starts; it runs once per process, and a later signal does nothing.
 * @param deps - What it drives.
 * @returns The shutdown, given the signal's name.
 */
export function createShutdown(deps: ShutdownDeps): (signal: string) => Promise<void> {
  let started = false;

  /**
   * Put the running jobs back to wait, waiting at most the bound, and log what came of it.
   * @returns Once the jobs moved, the move failed or the bound passed.
   */
  const requeue = async (): Promise<void> => {
    const active = deps.activeJobsByQueue();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timedOut">((resolve) => {
      timer = setTimeout(() => resolve("timedOut"), deps.requeueTimeoutMs);
    });
    try {
      const outcomes = await Promise.race([deps.requeueActiveJobs(), timedOut]);
      if (outcomes === "timedOut") deps.log.error({ timeoutMs: deps.requeueTimeoutMs, active }, "worker_jobs_requeue_timed_out");
      else deps.log.warn({ outcomes }, "worker_jobs_requeued");
    } catch (err) {
      deps.log.error({ err }, "worker_jobs_requeue_failed");
    } finally {
      clearTimeout(timer);
    }
  };

  return async (signal: string): Promise<void> => {
    if (started) return;
    started = true;
    deps.log.info({ signal }, "worker_shutdown_starting");
    await deps.stopHealth();
    await runGracefulShutdown({
      releaseListenSocket: () => {},
      drains: deps.drains,
      deadlineMs: deps.deadlineMs,
      // The jobs change hands only after pending error events were sent, and the process ends right after, so no
      // handler of this process writes once another instance holds the job.
      atDeadline: async () => {
        deps.log.warn({ active: deps.activeJobsByQueue() }, "worker_jobs_requeue_at_shutdown");
        await deps.exitProcessAfter(requeue, 0);
      },
    });
    deps.log.info({ signal }, "worker_shutdown_complete");
    await deps.exitProcess(0);
  };
}
