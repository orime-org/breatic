// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The up_ instance: finishing a browser upload (#1532 design 4.6, F10).
 *
 * Our upload-finish task creates it through `POST /uploads/{uploadId}/complete`
 * and sleeps; the instance assembles, hashes and measures the object, and
 * writes the `upload_finished` message the worker service's pull loop
 * registers. Everything after that first message (the deferred media read of
 * an avatar or a cover, the waveform of an audio object) is best effort: it
 * never changes the conclusion, so the instance always ends done once the
 * first message is written.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import type { MediaLimits } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { finishUpload, readDeferredMedia } from "@ingest/stored-finish.js";
import type { RecordedPart } from "@ingest/stored-object.js";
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

/** What our upload-finish task hands the instance. */
export interface UploadFinishParams {
  storageKey: string;
  uploadId: string;
  /** What the ticket signed for these bytes. */
  contentType: string;
  parts: RecordedPart[];
  /** Where a cut frame goes, when the caller wants one. */
  coverKey?: string;
  /** When the upload's task runs out, in epoch ms. */
  deadlineAt: number;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits: MediaLimits | null;
  /** An avatar or a cover: its numbers are read after the first message. */
  deferMediaRead: boolean;
  /** How long the outbox keeps its messages unacknowledged. */
  retentionMs?: number;
}

/** How many times `finish` is tried again, matching the queue's `job_attempts` of 3. */
const FINISH_RETRIES = 2;

/**
 * The refusals of a finish that no retry changes.
 * @param code - The finish's failure code.
 * @returns Whether it is one.
 */
function isRefusal(code: string): boolean {
  return code === "unsupported_type";
}

/**
 * Run an up_ instance.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns The last message body written, which Workflows keeps as the output.
 * @throws {Error} When the first message cannot be written, so the instance
 *   errors and its task restarts it from `announce`.
 */
export async function runUploadFinish(
  env: Env,
  event: Readonly<WorkflowEvent<UploadFinishParams>>,
  step: WorkflowStep,
): Promise<MessageBody> {
  const params = event.payload;
  const instanceId = event.instanceId;
  const about = { kind: "upload_finished", objectId: params.storageKey, source: instanceId };
  let first: MessageBody;
  try {
    const report = await step.do(
      "finish",
      { retries: { limit: FINISH_RETRIES, delay: "5 seconds", backoff: "exponential" }, timeout: untilDeadline(params.deadlineAt) },
      async () => {
        const outcome = await finishUpload(env, {
          storageKey: params.storageKey,
          uploadId: params.uploadId,
          contentType: params.contentType,
          parts: params.parts,
          deadlineAt: params.deadlineAt,
          limits: params.limits,
          deferMediaRead: params.deferMediaRead,
          ...(params.coverKey !== undefined && { coverKey: params.coverKey }),
        });
        if (outcome.ok) return { ...outcome.measurements, storageKey: params.storageKey };
        throw isRefusal(outcome.code) ? refusedError(outcome.code) : failedError(outcome.code);
      },
    );
    first = { ...about, status: "done", report };
  } catch (err) {
    first = { ...about, ...conclusionOf(err, "finish_failed") };
  }
  await announceStep(step, env, { instanceId, body: first, ...retention(params) });
  if (first.status !== "done") return first;

  const report = first.report as { contentType: string };
  let last = first;
  if (params.deferMediaRead) {
    try {
      const read = await step.do("media-read", { timeout: untilDeadline(params.deadlineAt) }, async () =>
        readDeferredMedia(env, {
          storageKey: params.storageKey,
          contentType: report.contentType,
          deadlineAt: params.deadlineAt,
        }),
      );
      const second: MessageBody = {
        kind: "upload_media",
        objectId: params.storageKey,
        source: instanceId,
        status: "done",
        report: first.report,
        media: read.media,
      };
      await announceStep(step, env, { instanceId, body: second, suffix: "-2", ...retention(params) });
      last = second;
    } catch (err) {
      noteFailure("ingest_deferred_media_read_failed", { storageKey: params.storageKey, instanceId }, err);
    }
  }
  if (isAudio(report.contentType)) {
    await startPeaksStep(step, env, {
      storageKey: params.storageKey,
      contentType: report.contentType,
      deadlineAt: params.deadlineAt,
    });
  }
  return last;
}

/**
 * The retention a message is written with, when the task named one.
 * @param params - The instance's params.
 * @param params.retentionMs - The retention.
 * @returns The field to spread.
 */
export function retention(params: { retentionMs?: number }): { retentionMs?: number } {
  return params.retentionMs === undefined ? {} : { retentionMs: params.retentionMs };
}

/** The up_ Workflow class wrangler binds as `UPLOAD_FINISH_WORKFLOW`. */
export class UploadFinishWorkflow extends WorkflowEntrypoint<Env, UploadFinishParams> {
  /**
   * Run one instance.
   * @param event - Its params and id.
   * @param step - The step API.
   * @returns The last message body.
   */
  async run(event: Readonly<WorkflowEvent<UploadFinishParams>>, step: WorkflowStep): Promise<MessageBody> {
    return runUploadFinish(this.env, event, step);
  }
}
