// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * BullMQ queue and worker factories.
 *
 * BullMQ requires its own dedicated ioredis connection (separate from
 * the application Redis client). This module manages that connection.
 */

import { Queue, QueueEvents, Worker } from "bullmq";
import type { ConnectionOptions, Job, Processor } from "bullmq";
import { redactErrorInPlace } from "@breatic/shared";
import { env } from "@core/config/env.js";
import { getWorkerConfig, workerConcurrencyFor, workerLockDurationFor } from "@core/config/worker.js";
import { jitterBackoffStrategy } from "@core/infra/retry.js";
import { QueuesForbiddenError } from "@core/infra/errors.js";

/**
 * Parse REDIS_QUEUE_URL into BullMQ-compatible connection options.
 *
 * BullMQ accepts a plain connection config object, avoiding ioredis
 * version mismatch issues.
 * @returns BullMQ connection options derived from `REDIS_QUEUE_URL`
 * @throws {Error} If the URL is malformed or uses an unsupported protocol.
 */
function parseRedisUrl(): ConnectionOptions {
  const url = new URL(env.REDIS_QUEUE_URL);
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
    throw new Error("REDIS_QUEUE_URL must use redis:// or rediss://");
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port) || 6379,
    db: Number(url.pathname.slice(1)) || 0,
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

const _queues: Queue[] = [];
const _workers: Worker[] = [];
const _queueEvents: QueueEvents[] = [];

/** A job this process is running, with the lock token it holds. */
interface ActiveJob {
  queue: string;
  jobId: string;
  token: string | undefined;
  job: Job;
}

/** Every job a processor of this process is running, keyed `queue:jobId`. */
const _active = new Map<string, ActiveJob>();

/** What putting one running job back answered: its result, or why the move failed. */
export type RequeueOutcome = { queue: string; jobId: string; result: number } | { queue: string; jobId: string; error: string };

let forbidden = false;
let refused = 0;

/**
 * Make every later queue, queue-events or worker factory call in this process
 * throw. collab calls it at startup, since it never enqueues or consumes a job
 * (inner#2043).
 */
export function forbidQueues(): void {
  forbidden = true;
}

/**
 * How many factory calls {@link forbidQueues} refused, counted even when the
 * caller caught the error, so a test can see a swallowed attempt.
 * @returns The count.
 */
export function forbiddenQueueAttempts(): number {
  return refused;
}

/**
 * Refuse a factory call once queues are forbidden.
 * @param name - The queue asked for.
 * @throws {QueuesForbiddenError} When {@link forbidQueues} ran.
 */
function assertQueuesAllowed(name: string): void {
  if (!forbidden) return;
  refused += 1;
  throw new QueuesForbiddenError(name);
}

/**
 * Create a BullMQ queue.
 * @param name - Queue name
 * @returns A new BullMQ Queue instance
 * @throws {QueuesForbiddenError} When this process forbade queues.
 */
export function createQueue(name: string): Queue {
  assertQueuesAllowed(name);
  const queue = new Queue(name, { connection: parseRedisUrl() });
  _queues.push(queue);
  return queue;
}

/**
 * Create a BullMQ QueueEvents listener.
 *
 * Unlike a `Worker` callback (process-local, dies with its process), a
 * `QueueEvents` instance receives queue lifecycle events (completed /
 * failed / stalled) cross-process — every subscribed instance is notified.
 * Used by the worker's failed-job write-back net so a job whose own worker
 * crashed is still cleaned up by another live instance (#1580 #6).
 * @param name - Queue name to observe.
 * @returns A new BullMQ QueueEvents instance.
 * @throws {QueuesForbiddenError} When this process forbade queues.
 */
export function createQueueEvents(name: string): QueueEvents {
  assertQueuesAllowed(name);
  const queueEvents = new QueueEvents(name, { connection: parseRedisUrl() });
  _queueEvents.push(queueEvents);
  return queueEvents;
}

/**
 * Create a BullMQ worker.
 *
 * - `concurrency` (per queue) / `lockDuration` come from `config/worker.yaml`.
 * - `lockDuration` is set generously (default 10 min) to cover slow
 *   single-step operations like large video uploads. Waiting on an upstream
 *   holds no lock: the job is back on the queue between two questions.
 *   If a Worker ever exceeds this without renewing the lock, BullMQ
 *   will consider the job "stalled" and hand it to another Worker —
 *   in which case the re-entry guard in `runTask` (checks
 *   `tasks.provider_result_url`) prevents a duplicate provider call.
 * @param name - Queue name to consume from
 * @param processor - Job processor function
 * @returns A new BullMQ Worker instance
 * @throws {QueuesForbiddenError} When this process forbade queues.
 */
export function createWorker<T>(
  name: string,
  processor: Processor<T>,
): Worker<T> {
  assertQueuesAllowed(name);
  const cfg = getWorkerConfig();
  const worker = new Worker<T>(name, registeredProcessor(name, redactedProcessor(processor)), {
    connection: parseRedisUrl(),
    concurrency: workerConcurrencyFor(name),
    lockDuration: workerLockDurationFor(name),
    settings: {
      // Full-jittered exponential backoff for job retries (#1625 Slice 2).
      // Paired with defaultJobOpts' `backoff: { type: "jitter" }`.
      backoffStrategy: jitterBackoffStrategy(cfg.job_backoff_delay_ms),
    },
  });
  _workers.push(worker);
  return worker;
}

/**
 * Default BullMQ job options applied to every task we enqueue.
 *
 * - `attempts` controls how many times BullMQ will re-invoke the
 *   handler when it throws. Provider HTTP failures (network blip,
 *   429) benefit from retries. The Worker's re-entry guard makes
 *   sure the provider is never called twice per task, so retries
 *   only kick in for the pre-provider stage.
 * - `backoff` uses a full-jittered exponential delay (the custom "jitter"
 *   strategy registered on the Worker) so retries neither hammer in
 *   lockstep nor wait a fixed time.
 * - `removeOnComplete` / `removeOnFail` keep the Redis queue clean.
 * @returns the default BullMQ job options (attempts, backoff, retention)
 */
export function defaultJobOpts(): {
  attempts: number;
  backoff: { type: "jitter" };
  removeOnComplete: { age: number; count: number };
  removeOnFail: { age: number; count: number };
} {
  const cfg = getWorkerConfig();
  return {
    attempts: cfg.job_attempts,
    backoff: { type: "jitter" },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 86400, count: 1000 },
  };
}

/**
 * A processor that lists its job among the running ones for as long as it runs, however it ends (inner#2287).
 * @param queue - The queue it consumes.
 * @param processor - The processor.
 * @returns The processor, registered.
 * @throws {Error} Whatever the processor throws.
 */
function registeredProcessor<T>(queue: string, processor: Processor<T>): Processor<T> {
  return async (job, token, signal) => {
    const jobId = job.id ?? "";
    const key = `${queue}:${jobId}`;
    _active.set(key, { queue, jobId, token, job });
    try {
      return await processor(job, token, signal);
    } finally {
      _active.delete(key);
    }
  };
}

/**
 * The ids of the jobs this process is running, by queue; a queue with none is left out.
 * @returns The running job ids per queue.
 */
export function activeJobsByQueue(): Record<string, string[]> {
  const byQueue: Record<string, string[]> = {};
  for (const { queue, jobId } of _active.values()) (byQueue[queue] ??= []).push(jobId);
  return byQueue;
}

/**
 * Stop every worker of this process taking jobs: BullMQ's `pause()` without an argument cuts a fetch blocked at the
 * time and resolves once its loop has ended, so nothing more is taken and nothing is left running.
 * @returns Once every worker has paused.
 * @throws {Error} When a worker's pause fails.
 */
export async function pauseAllWorkers(): Promise<void> {
  await Promise.all(_workers.map((worker) => worker.pause()));
}

/**
 * Put every job this process is running back to wait under the lock it holds, so another instance takes it at once
 * (inner#2287). A job whose lock is no longer this process's is only dropped from the register.
 * @returns What each move answered.
 */
export async function requeueActiveJobs(): Promise<RequeueOutcome[]> {
  const running = [..._active.entries()];
  return await Promise.all(
    running.map(async ([key, { queue, jobId, token, job }]): Promise<RequeueOutcome> => {
      _active.delete(key);
      try {
        return { queue, jobId, result: await job.moveToWait(token) };
      } catch (err) {
        return { queue, jobId, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}

/**
 * Close all BullMQ queues and workers.
 *
 * Call during graceful shutdown.
 */
export async function closeQueues(): Promise<void> {
  await Promise.allSettled([
    ..._queues.map((q) => q.close()),
    ..._workers.map((w) => w.close()),
    ..._queueEvents.map((qe) => qe.close()),
  ]);
  _queues.length = 0;
  _workers.length = 0;
  _queueEvents.length = 0;
}

/**
 * A processor whose failures reach BullMQ with no secret in them (inner#2244).
 * BullMQ keeps a failed job's `err.message` as `failedReason` and its stack in
 * Redis, and the crash net writes that text where users read it; by then a
 * query's parameters cannot be found by value, so the error is redacted here,
 * while it is still an object. Control errors (`DelayedError`, a rate limit)
 * carry no secret and keep their words.
 * @param processor - The processor.
 * @returns The processor, its failures redacted.
 * @throws {Error} Whatever the processor throws, redacted.
 */
export function redactedProcessor<T>(processor: Processor<T>): Processor<T> {
  return async (job, token, signal) => {
    try {
      return await processor(job, token, signal);
    } catch (err) {
      throw redactErrorInPlace(err);
    }
  };
}
