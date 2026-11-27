// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Running the finish the upload route queued, the way the worker and its up_
 * instance do (inner#2072 design 4.2, 4.6), for integration tests that drive the
 * route with the ingest Worker stood in by a stubbed `fetch`.
 *
 * The finish creates the up_ instance through the real client, so the stub
 * sees the same create request the upload-finish task sends. What the stub
 * answers stands for how the instance ended, and becomes the completion
 * message the pull loop registers through `settleMeasuredUpload`:
 *   - a 2xx JSON body is what the instance measured: `done` with that report,
 *     registered as the message schema reads it, and voided with
 *     `INGEST_NO_ANSWER` when it does not, as the task's final check voids an
 *     unreadable output;
 *   - a refusal for good (a 4xx that is not 408 or 429) is what the task
 *     registers when the create is refused: `refused` with the named code;
 *   - any other non-2xx is the instance's finish step failing: `failed` with
 *     the named code;
 *   - no answer at all leaves no instance, so the task voids the grant at
 *     its deadline: `failed` with `INGEST_NO_ANSWER`.
 */

import { createQueue, env } from "@breatic/core";
import {
  measuredFromMessage,
  settleMeasuredUpload,
  UPLOAD_FINISH_QUEUE,
  type MeasuredUpload,
  type UploadFinishJob,
  type UploadFinishResult,
} from "@breatic/domain";
import {
  completionMessageSchema,
  INGEST_NO_ANSWER,
  INGEST_REFUSED_UNNAMED,
  signSessionToken,
  startUploadFinishAtIngest,
  UploadHttpError,
  workflowInstanceId,
} from "@breatic/shared";
import type { Hono } from "hono";

let queue: ReturnType<typeof createQueue> | undefined;

/**
 * Create the up_ instance for `job` and read how the stubbed Worker says it ended.
 * @param job - What the route queued.
 * @returns The conclusion its completion message carries.
 * @throws {never} Never; every failure is a conclusion.
 */
async function concludeInstance(job: UploadFinishJob): Promise<MeasuredUpload> {
  const { storageKey } = job;
  const worker = globalThis.fetch;
  let measured: unknown;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await worker(input, init);
    if (res.ok) measured = await res.clone().json();
    return res;
  };
  try {
    await startUploadFinishAtIngest(
      env.INGEST_BASE_URL,
      { uploadId: job.uploadId, token: job.token, parts: job.parts },
      env.INGEST_SHARED_SECRET,
      { ...job.run, deadlineAt: job.deadlineAt },
    );
  } catch (err) {
    if (!(err instanceof UploadHttpError)) return { storageKey, status: "failed", reason: INGEST_NO_ANSWER };
    const forGood = err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
    return { storageKey, status: forGood ? "refused" : "failed", reason: err.code ?? INGEST_REFUSED_UNNAMED };
  } finally {
    globalThis.fetch = worker;
  }
  const report = { ...(measured as object), storageKey };
  const message = { kind: "upload_finished", objectId: storageKey, source: await workflowInstanceId("up", storageKey), status: "done", report };
  const parsed = completionMessageSchema.safeParse(message);
  if (!parsed.success) return { storageKey, status: "failed", reason: INGEST_NO_ANSWER };
  return measuredFromMessage(parsed.data);
}

/**
 * Finish one upload job: create its up_ instance and register what it concluded.
 * @param job - What the route queued, or a test built the same way.
 * @returns How it ended.
 * @throws {Error} When the ledger cannot be read or written.
 */
export async function finishJob(job: UploadFinishJob): Promise<UploadFinishResult> {
  return settleMeasuredUpload(await concludeInstance(job));
}

/**
 * Run the finish queued for `storageKey` and take its job off the queue, so a
 * later finish of the same key queues afresh.
 * @param storageKey - The upload's key, which is the job's id.
 * @returns How it ended.
 * @throws {Error} When no finish is queued for the key, or the finish threw.
 */
export async function runQueuedFinish(storageKey: string): Promise<UploadFinishResult> {
  queue ??= createQueue(UPLOAD_FINISH_QUEUE);
  const job = await queue.getJob(storageKey);
  if (job === undefined) throw new Error(`no finish queued for ${storageKey}`);
  try {
    return await finishJob(job.data as UploadFinishJob);
  } finally {
    await job.remove();
  }
}

/**
 * Close the queue the helper opened.
 * @returns Nothing once it is closed.
 */
export async function closeFinishQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}

/** The multipart upload id the browser hands back; the Worker double signs any. */
const ROUTE_UPLOAD_ID = "r2-upload-id-route-finish";

/**
 * Finish an upload the way the browser and the worker do: the browser hands
 * its parts to `POST /assets/uploads/:id/complete`, which queues the finish,
 * and the queued finish creates the up_ instance and registers what it
 * concluded, as the pull loop does. The ingest Worker is stood in by a
 * stubbed `fetch` answering `answer` (see the file comment).
 * @param app - The server app.
 * @param cookie - The uploader's session cookie.
 * @param storageKey - The upload's key.
 * @param answer - What the Worker measured over the stored bytes.
 * @param contentType - The type the ticket signed.
 * @returns How the finish ended.
 * @throws {Error} When the route did not queue a finish, or the finish threw.
 */
export async function finishThroughRoute(
  app: Hono,
  cookie: string,
  storageKey: string,
  answer: Record<string, unknown>,
  contentType = "image/jpeg",
): Promise<UploadFinishResult> {
  const original = globalThis.fetch;
  globalThis.fetch = async (): Promise<Response> =>
    new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const token = await signSessionToken(
      { storageKey, uploadId: ROUTE_UPLOAD_ID, contentType, expiresAt: Date.now() + 900_000, partSize: 5 * 1024 * 1024, totalParts: 1 },
      env.INGEST_SHARED_SECRET,
    );
    const res = await app.request(`/api/v1/assets/uploads/${ROUTE_UPLOAD_ID}/complete`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-upload-token": token, cookie },
      body: JSON.stringify({ parts: [{ partNumber: 1, etag: "etag-1" }] }),
    });
    if (res.status !== 202) throw new Error(`the finish route answered ${res.status}`);
    return await runQueuedFinish(storageKey);
  } finally {
    globalThis.fetch = original;
  }
}
