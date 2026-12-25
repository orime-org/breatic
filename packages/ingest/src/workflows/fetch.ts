// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ft_ instance: pulling a link into storage (inner#2072 design 4.6, F10).
 *
 * Our url-ingest task (a canvas paste), our worker storing the link a model
 * run or a planned video tool's model step returned, or a server process (an
 * Agent saving a link) creates it through `POST /workflows/ft`. It pulls the
 * link into a multipart upload, finishes and measures the object the way an
 * upload is, and writes the `fetch_finished` message: to the shared outbox,
 * where the pull loop registers it or, when it carries `stepOutput`, writes it
 * on that model step, or to the Agent turn's inbox. A link that cannot be stored is
 * refused at once, with the reason the old route answered in its status.
 *
 * The run is shared by every platform (inner#2181 design 4.6); the Workflow
 * class `workflows/fetch-workflow.ts` is only its Cloudflare shell.
 */

import type { WorkflowEvent, WorkflowStep } from "@ingest/platform/cloudflare/runtime-types.js";

import type { CompletionWaiter, HalfWidthRoll, MediaLimits, ModelStepOutput, UploadTicketPayload } from "@breatic/shared";
import { pullIntoUpload } from "@ingest/fetch-into-upload.js";
import { finishUpload } from "@ingest/stored-finish.js";
import {
  announceStep,
  conclusionOf,
  failedError,
  isAudio,
  measureStep,
  refusedError,
  retention,
  startPeaksStep,
  STEP_RETRIES,
  untilDeadline,
  type MessageBody,
  type RunEnv,
} from "@ingest/workflows/steps.js";

/** What the creator hands the instance. */
export interface FetchParams {
  /** The verified upload ticket: the key, the part layout and the type. */
  upload: UploadTicketPayload;
  /** The https link. */
  url: string;
  /** When the task this pull serves runs out, in epoch ms. */
  deadlineAt: number;
  /** The task budget (`default_budget_ms`) the waveform read it starts is held to from its own start. */
  budgetMs: number;
  /** Where a cut frame goes, when the caller wants one. */
  coverKey?: string;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits: MediaLimits | null;
  /** Store the picture rolled half its width, where an upright copy goes (inner#1696). */
  rollHalfWidth?: HalfWidthRoll;
  /** An Agent turn's inbox; absent for a canvas paste, which the pull loop registers. */
  waiter?: CompletionWaiter;
  /** The planned tool's model step this pull lands on, written back unchanged into the message. */
  stepOutput?: ModelStepOutput;
  /** How long the outbox keeps its message unacknowledged. */
  retentionMs?: number;
}

/**
 * Run an ft_ instance.
 * @param env - The bindings and the platform's outboxes and tasks.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns The message body written, which Workflows keeps as the output.
 * @throws {Error} When the message cannot be written, so the instance errors
 *   and its creator, reading that at its final check, settles the work as
 *   failed.
 */
export async function runFetch(
  env: RunEnv,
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
    ...(params.stepOutput !== undefined && { stepOutput: params.stepOutput }),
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
    const finished = await step.do(
      "finish",
      { retries: STEP_RETRIES, timeout: untilDeadline(params.deadlineAt) },
      async () => {
        const outcome = await finishUpload(env, {
          storageKey,
          uploadId: pulled.uploadId,
          contentType: pulled.contentType,
          parts: pulled.parts,
          deadlineAt: params.deadlineAt,
          limits: params.limits,
          ...(params.rollHalfWidth !== undefined && { rollHalfWidth: params.rollHalfWidth }),
        });
        if (outcome.ok) return { ...outcome.measurements, storageKey };
        throw outcome.code === "unsupported_type" ? refusedError(outcome.code) : failedError(outcome.code);
      },
    );
    const report = await measureStep(step, env, {
      report: finished,
      deadlineAt: params.deadlineAt,
      ...(params.coverKey !== undefined && { coverKey: params.coverKey }),
    });
    body = { ...about, status: "done", report };
  } catch (err) {
    body = { ...about, ...conclusionOf(err, "fetch_failed") };
  }
  await announceStep(step, env, { instanceId, body, ...retention(params) });
  const report = body.report as { contentType: string } | undefined;
  if (body.status === "done" && report !== undefined && isAudio(report.contentType)) {
    await startPeaksStep(step, env, { storageKey, contentType: report.contentType, budgetMs: params.budgetMs });
  }
  return body;
}
