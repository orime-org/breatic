// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tasks job's side of a synchronous upstream call (inner#2160 design 4.1): the send goes to a child job on the
 * provider-sync queue, and the tasks job waits on it holding no place (BullMQ's parent and child jobs). The child's
 * answer comes back as a serializable outcome, which this side turns back into what the run loop would have got had
 * the send been made here.
 */

import { WaitingChildrenError, type Job } from "bullmq";
import { createQueue, defaultJobOpts } from "@breatic/core";
import { assertBeforeDeadline } from "@breatic/shared";
import {
  DeadlinePassed as ProviderDeadlinePassed,
  SendNotAccepted,
  type AccountKeyFailureFacts,
  type Cost,
} from "@breatic/provider";
import type { MediaAnswer, MediaTicket } from "@breatic/provider/media";

import { MediaRunFailed, type MediaRunDeps } from "@worker/handlers/media-run.js";
import { StillRunning } from "@worker/handlers/still-running.js";

/** The queue holding each synchronous upstream call of a media run, made while its tasks job waits. */
export const PROVIDER_SYNC_QUEUE = "provider-sync";

/** What a provider-sync job answers its tasks job, every field JSON-safe. */
export type SyncOutcome =
  /** The vendor answered and the job wrote the vendor-returned fact and handed the outputs to storage. */
  | { state: "answered" }
  /** The run goes on: another step to send, or one running upstream. */
  | { state: "answer"; answer: Extract<MediaAnswer, { state: "send" | "running" }> }
  /** provider answered the run failed; the message is the one the task row stores. */
  | { state: "failed"; message: string; keyFailure?: AccountKeyFailureFacts; costs: Cost[] }
  /** The upstream certainly did not take the step; the queue retries the same ticket. */
  | { state: "not_accepted"; upstream: string }
  /** The task's deadline passed before or during the send. */
  | { state: "deadline"; costs: Cost[] }
  /** The send went out and no answer came back; the sending mark stays for a recovery. */
  | { state: "unanswered"; message: string; keyFailure?: AccountKeyFailureFacts; costs: Cost[] };

/** What a provider-sync job is handed: the send to make and what the vendor-returned step needs of the task. */
export interface ProviderSyncJobData {
  taskId: string;
  /** The tasks job waiting on it, which each stored output's completion message wakes. */
  parentJobId: string;
  /** The tasks job's own data, for the run's way out. */
  task: Record<string, unknown> & { taskId: string };
  /** The ticket version the send is for. */
  version: number;
  /** The model the run's fact names. */
  model: string;
  /** What the user knows the model as, for a failure that names it. */
  displayName: string;
  deadlineAt: number;
  /** Whether no retry follows the tasks job's attempt. */
  lastAttempt: boolean;
  outputCount: number;
  feature: "canvas_generation" | "mini_tool";
  studioId: string | null;
  cloneOwner: string;
  keyId: string | null;
  llmKeyId: string | null;
}

/** The tasks job waiting on the send. */
export interface SyncParent {
  job: Job;
  token: string;
  /** How many sends were handed to a new child after a handover lost its bytes (`result.syncResends`, inner#2287). */
  resends?: number;
}

/** The parts of a queue the wait uses. */
export interface SyncQueue {
  add(name: string, data: ProviderSyncJobData, opts: Record<string, unknown>): Promise<unknown>;
}

let queue: SyncQueue | undefined;

/**
 * This process's provider-sync queue, built once.
 * @returns The queue.
 */
function syncQueue(): SyncQueue {
  return (queue ??= createQueue(PROVIDER_SYNC_QUEUE) as unknown as SyncQueue);
}

/**
 * The child job id of one send: one per ticket version, tasks attempt and resend after a lost handover, so a woken
 * tasks job finds its child again and a retried attempt or a resend sends afresh. With no resend the id keeps the
 * form children already queued carry. BullMQ refuses a colon in a custom id.
 * @param taskId - The task.
 * @param version - The ticket version.
 * @param attemptsMade - The tasks job's attempts so far.
 * @param resends - The resends after a lost handover so far.
 * @returns The id.
 */
export function syncJobId(taskId: string, version: number, attemptsMade: number, resends = 0): string {
  return `provider-sync-${taskId}-${version}-${attemptsMade}${resends > 0 ? `-${resends}` : ""}`;
}

/**
 * What the child left for its tasks job: its return value first, then an ignored failure (a job that stalled past its
 * limit), which reads as a send that got no answer.
 * @param job - The tasks job.
 * @param jobId - The child's id.
 * @returns The outcome, or undefined while the child has none.
 */
async function childOutcome(job: Job, jobId: string): Promise<SyncOutcome | undefined> {
  const values = await job.getChildrenValues<SyncOutcome>();
  const key = Object.keys(values).find((k) => k.endsWith(`:${jobId}`));
  if (key !== undefined) return values[key];
  const failures = await job.getIgnoredChildrenFailures();
  const failed = Object.keys(failures).find((k) => k.endsWith(`:${jobId}`));
  if (failed === undefined) return undefined;
  return { state: "unanswered", message: `the provider-sync job failed: ${failures[failed] ?? "unknown"}`, costs: [] };
}

/**
 * The error a run would have got from the send made here.
 * @param outcome - The child's outcome, one that ends the send.
 * @param about - The run's deadline and what the user knows the model as.
 * @param about.deadlineAt - The deadline.
 * @param about.displayName - The model's name.
 * @returns The error to throw.
 */
function thrownFor(
  outcome: Exclude<SyncOutcome, { state: "answer" }>,
  about: { deadlineAt: number; displayName: string },
): Error {
  switch (outcome.state) {
    case "answered":
      // The vendor-returned fact is on the row: the job comes straight back, and its re-entry stores and bills it.
      return new StillRunning(Date.now());
    case "failed": {
      const reason = Object.assign(new Error(outcome.message), outcome.keyFailure ?? {});
      return new MediaRunFailed(reason, outcome.costs, about.displayName);
    }
    case "not_accepted":
      return new SendNotAccepted(outcome.upstream, new Error("the provider-sync job's send was not accepted"));
    case "deadline":
      return new ProviderDeadlinePassed(about.deadlineAt, Object.assign(new Error("the provider-sync job's send was cut"), { costs: outcome.costs }));
    case "unanswered":
      return Object.assign(new Error(outcome.message), { costs: outcome.costs }, outcome.keyFailure ?? {});
  }
}

/**
 * The sync place a tasks job's media run sends through: the tasks job reads its child's outcome first, and only while
 * there is none adds the child (before the task's deadline) and waits on it. The child is added under one id per
 * ticket version and attempt and kept a while once it ends, so adding it again is the same job and sends nothing new.
 * @param parent - The tasks job and its lock token.
 * @param child - What the child job is handed besides the ticket version.
 * @param sync - The queue to add to; this process's provider-sync queue by default.
 * @returns The sync place.
 * @throws {DeadlinePassed} A child would be added past the task's deadline.
 */
export function syncPlaceFor(
  parent: SyncParent,
  child: Omit<ProviderSyncJobData, "version" | "parentJobId" | "task">,
  sync: () => SyncQueue = syncQueue,
): NonNullable<MediaRunDeps["syncPlace"]> {
  return async (ticket: MediaTicket): Promise<MediaAnswer> => {
    const { job, token } = parent;
    const version = (ticket as { version: number }).version;
    const jobId = syncJobId(child.taskId, version, job.attemptsMade, parent.resends);
    let outcome = await childOutcome(job, jobId);
    if (outcome === undefined) {
      // Nothing new goes out past the deadline; a child already added has its outcome read above.
      assertBeforeDeadline(child.deadlineAt);
      const { removeOnComplete, removeOnFail } = defaultJobOpts();
      await sync().add(PROVIDER_SYNC_QUEUE, {
        ...child,
        version,
        parentJobId: job.id ?? child.taskId,
        task: job.data as ProviderSyncJobData["task"],
      }, {
        jobId,
        parent: { id: job.id ?? child.taskId, queue: job.queueQualifiedName },
        ignoreDependencyOnFailure: true,
        attempts: 1,
        removeOnComplete,
        removeOnFail,
      });
      if (await job.moveToWaitingChildren(token)) throw new WaitingChildrenError();
      outcome = await childOutcome(job, jobId);
    }
    if (outcome === undefined) throw new Error(`the provider-sync job ${jobId} ended with no outcome`);
    if (outcome.state === "answer") return outcome.answer;
    throw thrownFor(outcome, child);
  };
}
