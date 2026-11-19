// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the pull loop does with one completion message (#1532 design 4.2,
 * state table F5).
 *
 * An upload's, a pulled link's or a media-info message is registered here
 * and wakes nobody: the upload-finish and url-ingest tasks sleep until their
 * final check and find the grant settled. Every other message wakes the queue
 * job its waiter names: a delayed job is promoted (an AIGC message is first
 * written into the job's data as `callbackMessage`); a job not asleep yet is
 * tried again shortly; a job gone or ended takes nothing more.
 */

import { getWorkerConfig, logger } from "@breatic/core";
import { completionMessageSchema, workflowInstanceId, type CompletionMessage } from "@breatic/shared";

import { registerMeasured } from "@worker/completions/register-measured.js";
import type { RouteDecision } from "@worker/completions/pull-loop.js";

/** A queue job as the router uses it. */
export interface WakeableJob {
  data: unknown;
  getState(): Promise<string>;
  updateData(data: unknown): Promise<void>;
  promote(): Promise<void>;
}

/** The queues the router finds a waiter's job in. */
export interface JobLookup {
  getJob(queue: string, jobId: string): Promise<WakeableJob | undefined>;
}

const REGISTERED_KINDS = new Set(["upload_finished", "fetch_finished", "upload_media"]);

/**
 * Register an upload's or a link's message.
 * @param message - The message.
 * @param raw - The body as it came, whose report is registered as the Worker wrote it.
 * @returns Acknowledge once registered; retry when the ledger failed.
 */
async function register(message: CompletionMessage, raw: Record<string, unknown>): Promise<RouteDecision> {
  const status = message.status === "done" || message.status === "refused" ? message.status : "failed";
  try {
    await registerMeasured(
      {
        storageKey: message.objectId,
        status,
        ...(raw.report !== undefined && { report: raw.report as never }),
        ...(message.reason !== undefined && { reason: message.reason }),
        ...(raw.media !== undefined && { media: raw.media as never }),
      },
      { source: message.source, kind: message.kind },
    );
    return { ack: true };
  } catch (err) {
    logger.error({ err, key: message.objectId, kind: message.kind }, "completion_register_failed");
    return { ack: false, delayMs: getWorkerConfig().completion_pull.error_backoff_ms };
  }
}

/**
 * Wake the queue job a message names.
 * @param message - The message.
 * @param raw - The body as it came.
 * @param jobs - Where the job is looked up.
 * @returns The decision.
 */
async function wake(message: CompletionMessage, raw: Record<string, unknown>, jobs: JobLookup): Promise<RouteDecision> {
  const { completion_pull: pull } = getWorkerConfig();
  const waiter = message.waiter;
  if (waiter === undefined || !("queue" in waiter)) {
    logger.warn({ kind: message.kind, source: message.source }, "completion_without_queue_waiter");
    return { ack: true };
  }
  const aigc = message.kind === "aigc_result" || message.kind === "aigc_cost";
  // An instance of a run before a retry cannot wake the task (design 4.2).
  if (aigc && message.source !== (await workflowInstanceId("ai", message.objectId))) return { ack: true };

  let job: WakeableJob | undefined;
  let state: string;
  try {
    job = await jobs.getJob(waiter.queue, waiter.jobId);
    if (job === undefined) return { ack: true };
    state = await job.getState();
  } catch (err) {
    logger.error({ err, queue: waiter.queue, jobId: waiter.jobId }, "completion_wake_read_failed");
    return { ack: false, delayMs: pull.error_backoff_ms };
  }
  if (state === "completed" || state === "failed") return { ack: true };
  if (state !== "delayed") return { ack: false, delayMs: pull.wake_retry_delay_ms };
  try {
    if (aigc) await job.updateData({ ...(job.data as Record<string, unknown>), callbackMessage: raw });
    await job.promote();
    return { ack: true };
  } catch (err) {
    // Picked up between the read and the promote; the next try finds it asleep again or done.
    logger.warn({ err, queue: waiter.queue, jobId: waiter.jobId }, "completion_wake_raced");
    return { ack: false, delayMs: pull.wake_retry_delay_ms };
  }
}

/**
 * Route one message.
 * @param body - The message body as pulled.
 * @param jobs - Where a waiter's job is looked up.
 * @returns Whether to acknowledge it, or when to try it again.
 */
export async function routeCompletion(body: unknown, jobs: JobLookup): Promise<RouteDecision> {
  const parsed = completionMessageSchema.safeParse(body);
  if (!parsed.success) {
    logger.warn({ issues: parsed.error.issues.slice(0, 3) }, "completion_unreadable");
    return { ack: true };
  }
  const raw = body as Record<string, unknown>;
  return REGISTERED_KINDS.has(parsed.data.kind) ? register(parsed.data, raw) : wake(parsed.data, raw, jobs);
}
