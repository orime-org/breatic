// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Worker YAML configuration loader.
 *
 * Reads `config/worker.yaml`: BullMQ queue parameters, the interval between
 * two questions to an upstream about a task.
 */

import { z } from "zod";
import { readConfigYaml } from "@core/config/read-config-yaml.js";

export const workerConfigSchema = z.object({
  /** Jobs one worker process runs at once: per queue, with a default for the rest. */
  concurrency: z
    .object({
      default: z.number().int().positive(),
      per_queue: z.record(z.string(), z.number().int().positive()).default({}),
    })
    .strict()
    .default({ default: 5, per_queue: {} }),
  /** BullMQ lock duration — Worker must renew within this window or the job is reclaimed. */
  lock_duration_ms: z.number().int().positive().default(600_000), // 10 min
  /** A lock duration for a queue whose jobs need a different window, by queue name; the rest take `lock_duration_ms`. */
  lock_duration_per_queue_ms: z.record(z.string(), z.number().int().positive()).default({}),
  /** How long a worker at its shutdown deadline waits for Redis to put its running jobs back to wait. */
  shutdown_requeue_timeout_ms: z.number().int().positive().default(1000),
  /** BullMQ max attempts for a job (provider retries on transport failure). */
  job_attempts: z.number().int().positive().default(3),
  /** Base backoff delay (ms) between job retries. */
  job_backoff_delay_ms: z.number().int().positive().default(2000),
  poll_interval: z.number().int().positive().default(3000),
  /** How the worker service and each server process pull completion messages from the ingest Worker (inner#2072). */
  completion_pull: z
    .object({
      /** How long an empty pull is held open waiting for a message. */
      wait_ms: z.number().int().nonnegative().default(20_000),
      /** Messages one pull leases at most (the outbox's pull route caps it at 100, as the Cloudflare Queues pull API it follows does). */
      batch_size: z.number().int().min(1).max(100).default(50),
      /** How long a leased message stays out of other pulls before it is handed out again. */
      visibility_timeout_ms: z.number().int().positive().default(60_000),
      /** How long a wake message waits before it is tried again when its job is not asleep yet. */
      wake_retry_delay_ms: z.number().int().nonnegative().default(2_000),
      /** How long a pull, or a message our side could not process, waits after an error. */
      error_backoff_ms: z.number().int().positive().default(5_000),
    })
    .strict()
    .prefault({}),
  /** How long the ingest Worker keeps a completion message nobody acknowledged. */
  completion_retention_ms: z.number().int().positive().default(7 * 24 * 3_600_000),
  /** How long the ingest Worker keeps a read request's result after it ends: an Agent's, or the worker's for a copy of a run's file. */
  request_retention_ms: z.number().int().positive().default(3_600_000),
  /** A waiting task not judged by the running-task gate for this long no longer holds its place in line (inner#1968). */
  slot_wait_stale_ms: z.number().int().positive().default(120_000),
  /** The longest a task waiting for a running-task slot is put off before it is judged again. */
  slot_wait_max_delay_ms: z.number().int().positive().default(30_000),
  /** How often the sweep runs that ends as failed the stale slot waiters whose job will not pick them up again. */
  slot_wait_sweep_interval_ms: z.number().int().positive().default(60_000),
  /** How many stale waiters one round of that sweep looks at. */
  slot_wait_sweep_batch_size: z.number().int().positive().default(200),
  /** How often the sweep runs that ends planned video tool runs whose job will not pick them up again. */
  planned_run_sweep_interval_ms: z.number().int().positive().default(60_000),
  /** How many running and how many pending planned runs one round of that sweep looks at. */
  planned_run_sweep_batch_size: z.number().int().positive().default(200),
  /** How old a pending planned run that never waited must be before that sweep reads its job, so one still being queued is left alone. */
  planned_run_sweep_grace_ms: z.number().int().positive().default(300_000),
  /** How long a pickup tries for the person's running-task gate lock before going back to the queue. */
  slot_lock_wait_ms: z.number().int().nonnegative().default(200),
  /** The sweep that settles charge requests still pending (inner#1617). */
  credit_charge_sweep: z
    .object({
      interval_ms: z.number().int().positive().default(60_000),
      min_age_ms: z.number().int().nonnegative().default(30_000),
      batch_size: z.number().int().positive().default(100),
    })
    .strict()
    .prefault({}),
  /** The sweep that reads a stored object's media again when no read of it succeeded (inner#2379). */
  media_read_sweep: z
    .object({
      interval_ms: z.number().int().positive().default(60_000),
      /** Rows one round takes at most, each holding a media container that uploads share. */
      batch_size: z.number().int().positive().default(2),
      /** The wait before each read; its length is how many reads a file gets. */
      retry_delays_ms: z.array(z.number().int().positive()).min(1).default([600_000, 3_600_000, 21_600_000, 86_400_000, 86_400_000]),
    })
    .strict()
    .prefault({}),
  /** The sweep that tells pages what came due (#1580): notifications, holds, Project transfers, 3D rows. */
  deadline_sweep: z
    .object({
      interval_ms: z.number().int().positive().default(30_000),
    })
    .strict()
    .prefault({}),
}).refine(
  // A waiter is judged at most every slot_wait_max_delay_ms and its check time
  // is rewritten only once older than a third of slot_wait_stale_ms; past this
  // a waiter still in line reads as stale and later tasks start ahead of it.
  (config) => config.slot_wait_max_delay_ms + config.slot_wait_stale_ms / 3 < config.slot_wait_stale_ms,
  { message: "slot_wait_max_delay_ms plus a third of slot_wait_stale_ms must stay below slot_wait_stale_ms", path: ["slot_wait_max_delay_ms"] },
);

/** Validated worker configuration type. */
export type WorkerConfig = z.infer<typeof workerConfigSchema>;

let _cached: Readonly<WorkerConfig> | null = null;

/**
 * Load worker configuration from YAML.
 * @returns Frozen, validated config object
 */
export function getWorkerConfig(): Readonly<WorkerConfig> {
  if (_cached) return _cached;

  const config = workerConfigSchema.parse(readConfigYaml("worker"));

  _cached = Object.freeze(config);
  return _cached;
}

/**
 * Refuse per-queue figures for queues this process does not run: a
 * misspelt name would leave the queue it meant at the default.
 * @param queues - The queues the worker process runs.
 * @throws {Error} When `concurrency.per_queue` or `lock_duration_per_queue_ms` names any other queue.
 */
export function assertKnownQueues(queues: readonly string[]): void {
  const cfg = getWorkerConfig();
  const tables = { "concurrency.per_queue": cfg.concurrency.per_queue, lock_duration_per_queue_ms: cfg.lock_duration_per_queue_ms };
  const wrong = Object.entries(tables).flatMap(([table, figures]) => {
    const unknown = Object.keys(figures).filter((name) => !queues.includes(name));
    return unknown.length === 0 ? [] : [`${table} names ${unknown.join(", ")}`];
  });
  if (wrong.length > 0) {
    throw new Error(`config/worker.yaml ${wrong.join("; ")}, which this worker does not run (it runs ${queues.join(", ")})`);
  }
}

/**
 * How many jobs of one queue a worker process runs at once.
 * @param queue - The queue's name.
 * @returns The figure `config/worker.yaml` names for it, or its default.
 */
export function workerConcurrencyFor(queue: string): number {
  const { concurrency } = getWorkerConfig();
  return concurrency.per_queue[queue] ?? concurrency.default;
}

/**
 * How long a job of one queue holds its lock before BullMQ reclaims it as stalled.
 * @param queue - The queue's name.
 * @returns The figure `config/worker.yaml` names for it, or `lock_duration_ms`.
 */
export function workerLockDurationFor(queue: string): number {
  const cfg = getWorkerConfig();
  return cfg.lock_duration_per_queue_ms[queue] ?? cfg.lock_duration_ms;
}
