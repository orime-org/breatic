// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the pull loop does with one completion message (inner#2072 design 4.2,
 * state table F5).
 *
 * An upload's, a pulled link's or a media-info message is registered here.
 * A browser upload's or a pasted link's names no waiter and wakes nobody: the
 * upload-finish and url-ingest tasks sleep until their final check and find
 * the grant settled. A model run's output names its generation job, which is
 * woken once the message is registered (design 4.7); a registration that
 * fails wakes nobody and leaves the message to be tried again. A peaks-ready
 * message tells the Projects using the audio and wakes nobody. Every other
 * message wakes the queue job its waiter names: a delayed job is promoted; a
 * job not asleep yet is tried again shortly; a job gone or ended takes nothing
 * more.
 */

import { assetRepo, getStorageAdapter, getWorkerConfig, logger, publishAssetPeaksReady } from "@breatic/core";
import { measuredFromMessage } from "@breatic/domain";
import { completionMessageSchema, type CompletionMessage } from "@breatic/shared";

import { registerMeasured } from "@worker/completions/register-measured.js";
import type { RouteDecision } from "@worker/completions/pull-loop.js";

/** A queue job as the router uses it. */
export interface WakeableJob {
  getState(): Promise<string>;
  promote(): Promise<void>;
}

/** The queues the router finds a waiter's job in. */
export interface JobLookup {
  getJob(queue: string, jobId: string): Promise<WakeableJob | undefined>;
}

const REGISTERED_KINDS = new Set(["upload_finished", "fetch_finished", "upload_media"]);

/**
 * Register an upload's or a link's message, then wake the queue job it names.
 * @param message - The message.
 * @param jobs - Where a waiter's job is looked up.
 * @returns Acknowledge once registered and its job woken; retry when the ledger failed or the job could not be woken.
 */
async function register(message: CompletionMessage, jobs: JobLookup): Promise<RouteDecision> {
  try {
    await registerMeasured(
      measuredFromMessage(message),
      { source: message.source, kind: message.kind },
    );
  } catch (err) {
    logger.error({ err, key: message.objectId, kind: message.kind }, "completion_register_failed");
    return { ack: false, delayMs: getWorkerConfig().completion_pull.error_backoff_ms };
  }
  return message.waiter !== undefined && "queue" in message.waiter ? wake(message, jobs) : { ack: true };
}

/**
 * Wake the queue job a message names.
 * @param message - The message.
 * @param jobs - Where the job is looked up.
 * @returns The decision.
 */
async function wake(message: CompletionMessage, jobs: JobLookup): Promise<RouteDecision> {
  const { completion_pull: pull } = getWorkerConfig();
  const waiter = message.waiter;
  if (waiter === undefined || !("queue" in waiter)) {
    logger.warn({ kind: message.kind, source: message.source }, "completion_without_queue_waiter");
    return { ack: true };
  }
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
  if (parsed.data.kind === "peaks_ready") return announcePeaks(parsed.data.objectId);
  return REGISTERED_KINDS.has(parsed.data.kind) ? register(parsed.data, jobs) : wake(parsed.data, jobs);
}

/**
 * Tell every live Project referencing a live row stored under an audio's key,
 * in any studio, that its peaks are there, so a page drawing it reads them
 * (#1580). The page matches the audio by its address; a key with no live row
 * left is announced to nobody. A repeated message announces again.
 * @param storageKey - The audio's key.
 * @returns Acknowledge once every Project was told; retry when any failed.
 */
async function announcePeaks(storageKey: string): Promise<RouteDecision> {
  try {
    const [row] = await assetRepo.listLiveByStorageKey(storageKey);
    if (row === undefined) return { ack: true };
    const url = (await getStorageAdapter()).publicUrl(storageKey);
    for (const projectId of await assetRepo.listProjectsReferencingStorageKey(storageKey)) {
      await publishAssetPeaksReady(projectId, row.id, url);
    }
    return { ack: true };
  } catch (err) {
    logger.error({ err, key: storageKey }, "completion_peaks_announce_failed");
    return { ack: false, delayMs: getWorkerConfig().completion_pull.error_backoff_ms };
  }
}
