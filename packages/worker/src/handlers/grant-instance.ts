// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A queue job that settles an upload grant through an ingest Workflow
 * instance (#1532 design 4.4, 4.6, F9): the upload-finish job's up_ and the
 * url-ingest job's ft_. The job creates the instance and sleeps until its
 * final check, holding no slot and no connection; the pull loop registers the
 * instance's completion message. A pickup ends at once when the grant is
 * already settled; at the final check it reads the instance once: complete is
 * settled from its `output`, running is checked again after `poll_interval`,
 * errored is restarted, a missing instance before the deadline is created
 * again under the same id, and at the deadline the grant is voided. A call to
 * the ingest Worker that fails (a create, a read, a restart) has been sent
 * three times by the transport already, so it voids the grant at once; the
 * node shows the failure and the user starts it again.
 */

import { DelayedError, type Job } from "bullmq";
import { env, getNodeTaskConfig, getWorkerConfig, logger } from "@breatic/core";
import { measuredFromMessage, uploadGrantRepo } from "@breatic/domain";
import {
  completionMessageSchema,
  INGEST_NO_ANSWER,
  INGEST_REFUSED_UNNAMED,
  readWorkflowInstanceAtIngest,
  restartWorkflowInstanceAtIngest,
  UploadHttpError,
  workflowInstanceId,
  type WorkflowInstancePrefix,
} from "@breatic/shared";

import { registerMeasured } from "@worker/completions/register-measured.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";

/** One job's instance. */
export interface GrantInstance {
  /** The grant's key, which names the instance. */
  storageKey: string;
  /** Which Workflow. */
  prefix: WorkflowInstancePrefix;
  /** When the grant's task runs out, epoch ms. */
  deadlineAt: number;
  /**
   * Create the instance; a repeat meets the first. Answers false when the
   * grant was settled instead (nothing could be started).
   */
  create(): Promise<boolean | void>;
}

/**
 * Put the job back to sleep until a moment, spending no attempt.
 * @param job - The job.
 * @param at - When to pick it up again, epoch ms.
 * @param token - The job's lock token.
 * @returns Never.
 * @throws {DelayedError} Always, so BullMQ leaves the job delayed.
 */
async function sleepUntil(job: Job, at: number, token: string | undefined): Promise<never> {
  await job.moveToDelayed(at, token);
  throw new DelayedError();
}

/**
 * Whether the ingest Worker refused the instance for good: a 4xx that is not
 * a rate limit or a timeout (parts or receipts that do not match, a ticket
 * that does not verify).
 * @param err - What creating threw.
 * @returns Whether it is a refusal.
 */
function refusedForGood(err: unknown): err is UploadHttpError {
  return err instanceof UploadHttpError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

/**
 * Void the grant: its instance did not finish in time, or the ingest Worker could not be reached.
 * @param storageKey - The grant's key.
 * @param instanceId - The instance.
 * @returns Nothing once it is settled.
 */
async function voidGrant(storageKey: string, instanceId: string): Promise<void> {
  await registerMeasured({ storageKey, status: "failed", reason: INGEST_NO_ANSWER }, { instanceId });
}

/**
 * Create the instance and sleep until the next check; a refusal settles the
 * grant as refused, any other failure voids it.
 * @param job - The job.
 * @param token - The job's lock token.
 * @param instance - The instance.
 * @param now - Epoch ms.
 * @returns Nothing once the grant is settled.
 * @throws {DelayedError} When the job sleeps.
 */
async function createThenSleep(job: Job, token: string | undefined, instance: GrantInstance, now: number): Promise<void> {
  const { storageKey, deadlineAt } = instance;
  try {
    if ((await instance.create()) === false) return;
  } catch (err) {
    if (refusedForGood(err)) {
      await registerMeasured({ storageKey, status: "refused", reason: err.code ?? INGEST_REFUSED_UNNAMED });
      return;
    }
    logger.error({ err, key: storageKey, prefix: instance.prefix }, "grant_instance_create_failed");
    return voidGrant(storageKey, await workflowInstanceId(instance.prefix, storageKey));
  }
  return await sleepUntil(job, resumeAtFor("remote", deadlineAt, now), token);
}

/**
 * Run one pickup.
 * @param job - The queue job.
 * @param token - The job's lock token.
 * @param instance - The instance the job settles its grant through.
 * @returns Nothing once the grant is settled.
 * @throws {DelayedError} When the job goes back to sleep.
 * @throws {Error} When the ledger cannot be read or written, so the queue
 *   tries again.
 */
export async function runGrantInstance(job: Job, token: string | undefined, instance: GrantInstance): Promise<void> {
  const { storageKey, deadlineAt, prefix } = instance;
  const grant = await uploadGrantRepo.findGrantByKey(storageKey);
  if (grant === null || grant.consumedAt !== null || grant.voidedAt !== null) return;

  const now = Date.now();
  if (now < deadlineAt - getNodeTaskConfig().final_check_lead_ms) {
    await createThenSleep(job, token, instance, now);
    return;
  }

  const instanceId = await workflowInstanceId(prefix, storageKey);
  const pastDeadline = now >= deadlineAt;
  let reading: Awaited<ReturnType<typeof readWorkflowInstanceAtIngest>>;
  try {
    reading = await readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
  } catch (err) {
    logger.error({ err, key: storageKey, instanceId }, "grant_instance_read_failed");
    return voidGrant(storageKey, instanceId);
  }

  if (!reading.found) {
    if (!pastDeadline) return createThenSleep(job, token, instance, now);
    logger.error({ key: storageKey, instanceId }, "grant_instance_missing");
    return voidGrant(storageKey, instanceId);
  }
  if (reading.status === "complete") {
    const parsed = completionMessageSchema.safeParse(reading.output);
    if (parsed.success) {
      await registerMeasured(measuredFromMessage(parsed.data), { instanceId });
      return;
    }
    logger.error({ key: storageKey, instanceId }, "grant_instance_output_unreadable");
    return voidGrant(storageKey, instanceId);
  }
  if (pastDeadline) return voidGrant(storageKey, instanceId);
  if (reading.status === "errored") {
    try {
      await restartWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
    } catch (err) {
      logger.error({ err, key: storageKey, instanceId }, "grant_instance_restart_failed");
      return voidGrant(storageKey, instanceId);
    }
  }
  return await sleepUntil(job, now + getWorkerConfig().poll_interval, token);
}
