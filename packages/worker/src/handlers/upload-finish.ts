// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Finishing a browser upload (#1532 design 4.4, 4.6, F9). The route took the
 * permission to finish and queued this. The job asks the ingest Worker to
 * create the up_ instance and sleeps until its final check, holding no slot
 * and no connection; the pull loop registers the instance's completion
 * message. At the final check the job ends if the grant is already settled,
 * and otherwise reads the instance once and settles, restarts or recreates it.
 */

import { DelayedError, type Job } from "bullmq";
import { env, getNodeTaskConfig, getWorkerConfig, logger } from "@breatic/core";
import { uploadGrantRepo, type UploadFinishJob } from "@breatic/domain";
import {
  completionMessageSchema,
  INGEST_NO_ANSWER,
  INGEST_REFUSED_UNNAMED,
  readWorkflowInstanceAtIngest,
  restartWorkflowInstanceAtIngest,
  startUploadFinishAtIngest,
  UploadHttpError,
  workflowInstanceId,
} from "@breatic/shared";

import { measuredFromMessage, registerMeasured } from "@worker/completions/register-measured.js";
import { readRemoteWithRetries, resumeAtFor } from "@worker/handlers/final-check.js";

/**
 * Put the job back to sleep until a moment, spending no attempt.
 * @param job - The job.
 * @param at - When to pick it up again, epoch ms.
 * @param token - The job's lock token.
 * @returns Never.
 * @throws {DelayedError} Always, so BullMQ leaves the job delayed.
 */
async function sleepUntil(job: Job<UploadFinishJob>, at: number, token: string | undefined): Promise<never> {
  await job.moveToDelayed(at, token);
  throw new DelayedError();
}

/**
 * Ask the ingest Worker to create the up_ instance. A repeat meets the first.
 * @param data - The queued finish.
 * @returns Nothing once the instance exists.
 * @throws {UploadHttpError} When the Worker refuses or fails.
 */
async function createInstance(data: UploadFinishJob): Promise<void> {
  await startUploadFinishAtIngest(
    env.INGEST_BASE_URL,
    { uploadId: data.uploadId, token: data.token, parts: data.parts },
    env.INGEST_SHARED_SECRET,
    { ...data.run, deadlineAt: data.deadlineAt } as Parameters<typeof startUploadFinishAtIngest>[3],
  );
}

/**
 * Create the instance and sleep until the next check; a refusal for parts or
 * receipts that do not match voids the grant, any other failure waits locally.
 * @param job - The job.
 * @param token - The job's lock token.
 * @param now - Epoch ms.
 * @returns Nothing once the grant is voided.
 * @throws {DelayedError} When the job sleeps.
 */
async function createThenSleep(job: Job<UploadFinishJob>, token: string | undefined, now: number): Promise<void> {
  const { storageKey, deadlineAt } = job.data;
  try {
    await createInstance(job.data);
  } catch (err) {
    if (err instanceof UploadHttpError && (err.status === 400 || err.status === 409)) {
      await registerMeasured({ storageKey, status: "refused", reason: err.code ?? INGEST_REFUSED_UNNAMED });
      return;
    }
    logger.warn({ err, key: storageKey }, "upload_finish_create_failed");
    return await sleepUntil(job, resumeAtFor("local", deadlineAt, now), token);
  }
  return await sleepUntil(job, resumeAtFor("remote", deadlineAt, now), token);
}

/**
 * Run one pickup of a finish.
 * @param job - The queued finish.
 * @param token - The job's lock token.
 * @returns Nothing once the grant is settled.
 * @throws {DelayedError} When the job goes back to sleep.
 * @throws {Error} When the ledger cannot be read or written, so the queue
 *   tries again.
 */
export async function runUploadFinish(job: Job<UploadFinishJob>, token?: string): Promise<void> {
  const { storageKey, deadlineAt } = job.data;
  const grant = await uploadGrantRepo.findGrantByKey(storageKey);
  if (grant === null || grant.consumedAt !== null || grant.voidedAt !== null) return;

  const now = Date.now();
  if (now < deadlineAt - getNodeTaskConfig().final_check_lead_ms) {
    await createThenSleep(job, token, now);
    return;
  }

  const instanceId = await workflowInstanceId("up", storageKey);
  const pastDeadline = now >= deadlineAt;
  const voidAtDeadline = (): Promise<unknown> => registerMeasured({ storageKey, status: "failed", reason: INGEST_NO_ANSWER });
  const read = await readRemoteWithRetries(() =>
    readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId),
  );
  if (!read.ok) {
    logger.warn({ err: read.err, key: storageKey, instanceId }, "upload_finish_read_failed");
    if (pastDeadline) {
      await voidAtDeadline();
      return;
    }
    return await sleepUntil(job, now + getWorkerConfig().poll_interval, token);
  }
  const instance = read.value;

  if (!instance.found) {
    if (pastDeadline) {
      logger.error({ key: storageKey, instanceId }, "upload_finish_instance_missing");
      await voidAtDeadline();
      return;
    }
    await createThenSleep(job, token, now);
    return;
  }
  if (instance.status === "complete") {
    const parsed = completionMessageSchema.safeParse(instance.output);
    if (parsed.success) {
      await registerMeasured(measuredFromMessage(parsed.data, instance.output as Record<string, unknown>), { instanceId });
      return;
    }
    logger.error({ key: storageKey, instanceId }, "upload_finish_output_unreadable");
    await voidAtDeadline();
    return;
  }
  if (pastDeadline) {
    await voidAtDeadline();
    return;
  }
  if (instance.status === "errored" || instance.status === "terminated") {
    try {
      await restartWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
    } catch (err) {
      // The next check reads it again.
      logger.warn({ err, key: storageKey, instanceId }, "upload_finish_restart_failed");
    }
  }
  await sleepUntil(job, now + getWorkerConfig().poll_interval, token);
}
