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
 * message tells the Projects using the audio and wakes nobody; an asset-media
 * message fills in what an earlier read missed and wakes nobody. Every other
 * message wakes the queue job its waiter names: a delayed job is promoted; a
 * job not asleep yet is tried again shortly; a job gone or ended takes nothing
 * more. A planned job's message also wakes its run's settlement (design 4.14),
 * and a video preparation's whose job has ended wakes its settle pickup
 * (`<jobId>-settle`). A pulled link that landed on a planned tool's model step (`stepOutput`, design 4.15) is
 * never registered as an upload: it is written on its step, then its run is woken. A message is acknowledged once every
 * wake it owes is done.
 */

import { assetRepo, getStorageAdapter, getWorkerConfig, logger, publishAssetPeaksReady } from "@breatic/core";
import {
  applyMediaRead, measuredFromMessage, recordModelStepOutput, VIDEO_PRESENTATION_QUEUE, wakeMiniToolSettlement, type ModelStepOutputMessage,
  type WokenMiniToolSettlement,
} from "@breatic/domain";
import { completionMessageSchema, type AssetMediaMessage, type CompletionMessage } from "@breatic/shared";

import { registerMeasured } from "@worker/completions/register-measured.js";
import type { RouteDecision } from "@worker/completions/pull-loop.js";

/** A queue job as the router uses it. */
export interface WakeableJob {
  getState(): Promise<string>;
  promote(): Promise<void>;
}

/** The queues the router finds a waiter's job in, and where a woken settlement is enqueued. */
export interface JobLookup {
  getJob(queue: string, jobId: string): Promise<WakeableJob | undefined>;
  enqueueSettlement(woken: WokenMiniToolSettlement): Promise<void>;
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
 * Write a pulled link's conclusion on the model step it landed on, then wake the run waiting on it. A run that ended or a
 * step that already has its result takes nothing more; a database failure leaves the message to be tried again.
 * @param message - The message.
 * @param jobs - Where the run's job is looked up.
 * @returns Acknowledge once written and the run woken; retry when the write failed or the run could not be woken.
 */
async function recordStepOutput(message: ModelStepOutputMessage, jobs: JobLookup): Promise<RouteDecision> {
  const { kind, taskId, stepId } = message.stepOutput;
  const ctx = { key: message.objectId, source: message.source, taskId, stepId, kind };
  let written: Awaited<ReturnType<typeof recordModelStepOutput>>;
  try {
    written = await recordModelStepOutput(message);
  } catch (err) {
    logger.error({ err, ctx }, "completion_step_output_failed");
    return { ack: false, delayMs: getWorkerConfig().completion_pull.error_backoff_ms };
  }
  if (written.outcome === "not_its_step") {
    logger.error({ ctx }, "completion_step_output_not_its_step");
    return { ack: true };
  }
  if (message.status !== "done") {
    logger.error({ ctx: { ...ctx, reason: message.reason } }, kind === "staged" ? "mini_tool_remove_bg_output_fetch_failed" : "mini_tool_model_output_fetch_failed");
  }
  return wake(message, jobs);
}

/**
 * Wake one queue job: promote it asleep, try again while it runs, take nothing more once it is gone or ended.
 * @param jobs - Where the job is looked up.
 * @param queue - Its queue.
 * @param jobId - Its id.
 * @returns The decision, and whether the job was gone or had ended.
 */
async function wakeJob(jobs: JobLookup, queue: string, jobId: string): Promise<{ decision: RouteDecision; over: boolean }> {
  const { completion_pull: pull } = getWorkerConfig();
  let job: WakeableJob | undefined;
  let state: string;
  try {
    job = await jobs.getJob(queue, jobId);
    if (job === undefined) return { decision: { ack: true }, over: true };
    state = await job.getState();
  } catch (err) {
    logger.error({ err, queue, jobId }, "completion_wake_read_failed");
    return { decision: { ack: false, delayMs: pull.error_backoff_ms }, over: false };
  }
  if (state === "completed" || state === "failed") return { decision: { ack: true }, over: true };
  if (state !== "delayed") return { decision: { ack: false, delayMs: pull.wake_retry_delay_ms }, over: false };
  try {
    await job.promote();
    return { decision: { ack: true }, over: false };
  } catch (err) {
    // Picked up between the read and the promote; the next try finds it asleep again or done.
    logger.warn({ err, queue, jobId }, "completion_wake_raced");
    return { decision: { ack: false, delayMs: pull.wake_retry_delay_ms }, over: false };
  }
}

/**
 * Bring a planned run's settlement forward to the attempt the message is about, and enqueue it at once when it moved.
 * @param taskId - The waiter's job id, the run's task id.
 * @param jobId - The planned job the message is about.
 * @param jobs - Where the settlement is enqueued.
 * @returns Null when done, or the decision to try the message again.
 */
async function wakeSettlement(taskId: string, jobId: string, jobs: JobLookup): Promise<RouteDecision | null> {
  try {
    const woken = await wakeMiniToolSettlement({ taskId, jobId });
    if (woken !== null) await jobs.enqueueSettlement(woken);
    return null;
  } catch (err) {
    logger.error({ err, taskId, jobId }, "completion_settlement_wake_failed");
    return { ack: false, delayMs: getWorkerConfig().completion_pull.error_backoff_ms };
  }
}

/**
 * Wake the queue job a message names, and what a planned job's message owes besides.
 * @param message - The message.
 * @param jobs - Where the job is looked up.
 * @returns The decision.
 */
async function wake(message: CompletionMessage, jobs: JobLookup): Promise<RouteDecision> {
  const waiter = message.waiter;
  if (waiter === undefined || !("queue" in waiter)) {
    logger.warn({ kind: message.kind, source: message.source }, "completion_without_queue_waiter");
    return { ack: true };
  }
  if (message.kind === "mini_tool" && waiter.queue === "tasks") {
    const retry = await wakeSettlement(waiter.jobId, message.objectId, jobs);
    if (retry !== null) return retry;
  }
  const woken = await wakeJob(jobs, waiter.queue, waiter.jobId);
  if (message.kind === "mini_tool" && waiter.queue === VIDEO_PRESENTATION_QUEUE && woken.over) {
    return (await wakeJob(jobs, waiter.queue, `${waiter.jobId}-settle`)).decision;
  }
  return woken.decision;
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
  if (parsed.data.kind === "asset_media") return fillAssetMedia(parsed.data);
  if (parsed.data.kind === "fetch_finished" && parsed.data.stepOutput !== undefined) {
    return recordStepOutput({ ...parsed.data, stepOutput: parsed.data.stepOutput }, jobs);
  }
  return REGISTERED_KINDS.has(parsed.data.kind) ? register(parsed.data, jobs) : wake(parsed.data, jobs);
}

/**
 * Fill in what a later read found of a file whose media an earlier one missed (inner#2379).
 * @param message - The message.
 * @returns Acknowledge once filled in everywhere; retry when any of it failed.
 */
async function fillAssetMedia(message: AssetMediaMessage): Promise<RouteDecision> {
  const { objectId: storageKey, contentType, media, cover, coverMissed } = message;
  try {
    await applyMediaRead({ storageKey, contentType, media, cover: cover ?? null, owed: coverMissed });
    return { ack: true };
  } catch (err) {
    logger.error({ err, key: storageKey }, "completion_asset_media_failed");
    return { ack: false, delayMs: getWorkerConfig().completion_pull.error_backoff_ms };
  }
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
