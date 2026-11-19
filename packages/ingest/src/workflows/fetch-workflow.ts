// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The ft_ instance: pulling a link into storage (#1532 design 4.6, F10).
 *
 * Our url-ingest task (a canvas paste) or a server process (an Agent saving a
 * link) creates it through `POST /workflows/ft`. It pulls the link into a
 * multipart upload, finishes the object the way an upload is finished, and
 * writes the `fetch_finished` message: to the shared outbox for the pull loop
 * to register, or to the Agent turn's inbox. A link that cannot be stored is
 * refused at once, with the reason the old route answered in its status.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import type { CompletionWaiter, MediaLimits, UploadTicketPayload } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { pullIntoUpload } from "@ingest/fetch-into-upload.js";
import { finishUpload } from "@ingest/stored-finish.js";
import {
  announceStep,
  conclusionOf,
  failedError,
  isAudio,
  refusedError,
  startPeaksStep,
  untilDeadline,
  type MessageBody,
} from "@ingest/workflows/steps.js";
import { retention } from "@ingest/workflows/upload-finish-workflow.js";

/** What the creator hands the instance. */
export interface FetchParams {
  /** The verified upload ticket: the key, the part layout and the type. */
  upload: UploadTicketPayload;
  /** The https link. */
  url: string;
  /** When the task this pull serves runs out, in epoch ms. */
  deadlineAt: number;
  /** Where a cut frame goes, when the caller wants one. */
  coverKey?: string;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits: MediaLimits | null;
  /** An Agent turn's inbox; absent for a canvas paste, which the pull loop registers. */
  waiter?: CompletionWaiter;
  /** How long the outbox keeps its message unacknowledged. */
  retentionMs?: number;
}

/** How many times `finish` is tried again, matching the queue's `job_attempts` of 3. */
const FINISH_RETRIES = 2;

/**
 * Run an ft_ instance.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns The message body written, which Workflows keeps as the output.
 * @throws {Error} When the message cannot be written, so the instance errors
 *   and its creator restarts it from `announce`.
 */
export async function runFetch(
  env: Env,
  event: Readonly<WorkflowEvent<FetchParams>>,
  step: WorkflowStep,
): Promise<MessageBody> {
  const params = event.payload;
  const instanceId = event.instanceId;
  const storageKey = params.upload.storageKey;
  const about = {
    kind: "fetch_finished",
    objectId: storageKey,
    source: instanceId,
    ...(params.waiter !== undefined && { waiter: params.waiter }),
  };
  let body: MessageBody;
  try {
    const pulled = await step.do(
      "fetch",
      { retries: { limit: 0, delay: "1 second" }, timeout: untilDeadline(params.deadlineAt) },
      async () => {
        const outcome = await pullIntoUpload(env, params.upload, params.url);
        if (outcome.ok) return { uploadId: outcome.uploadId, contentType: outcome.contentType, parts: outcome.parts };
        throw outcome.refused ? refusedError(outcome.code) : failedError(outcome.code);
      },
    );
    const report = await step.do(
      "finish",
      { retries: { limit: FINISH_RETRIES, delay: "5 seconds", backoff: "exponential" }, timeout: untilDeadline(params.deadlineAt) },
      async () => {
        const outcome = await finishUpload(env, {
          storageKey,
          uploadId: pulled.uploadId,
          contentType: pulled.contentType,
          parts: pulled.parts,
          deadlineAt: params.deadlineAt,
          limits: params.limits,
          ...(params.coverKey !== undefined && { coverKey: params.coverKey }),
        });
        if (outcome.ok) return { ...outcome.measurements, storageKey };
        throw outcome.code === "unsupported_type" ? refusedError(outcome.code) : failedError(outcome.code);
      },
    );
    body = { ...about, status: "done", report };
  } catch (err) {
    body = { ...about, ...conclusionOf(err, "fetch_failed") };
  }
  await announceStep(step, env, { instanceId, body, ...retention(params) });
  const report = body.report as { contentType: string } | undefined;
  if (body.status === "done" && report !== undefined && isAudio(report.contentType)) {
    await startPeaksStep(step, env, { storageKey, contentType: report.contentType, deadlineAt: params.deadlineAt });
  }
  return body;
}

/** The ft_ Workflow class wrangler binds as `FETCH_WORKFLOW`. */
export class FetchWorkflow extends WorkflowEntrypoint<Env, FetchParams> {
  /**
   * Run one instance.
   * @param event - Its params and id.
   * @param step - The step API.
   * @returns The message body.
   */
  async run(event: Readonly<WorkflowEvent<FetchParams>>, step: WorkflowStep): Promise<MessageBody> {
    return runFetch(this.env, event, step);
  }
}
