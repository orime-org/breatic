// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The up_ instance: finishing a browser upload (inner#2072 design 4.6, F10).
 *
 * Our upload-finish task creates it through `POST /uploads/{uploadId}/complete`
 * and sleeps; the instance assembles and hashes the object, measures it in a
 * step of its own whose failure leaves the upload done (inner#2379), and
 * writes the `upload_finished` message the worker service's pull loop
 * registers. A model run's inline output is finished here too, its messages
 * naming the generation job as their waiter (design 4.7). Everything after that first message (the deferred media read of
 * an avatar or a cover, the waveform of an audio object) is best effort: it
 * never changes the conclusion, so the instance always ends done once the
 * first message is written.
 *
 * The run is shared by every platform (inner#2181 design 4.6); the Workflow
 * class `workflows/upload-finish-workflow.ts` is only its Cloudflare shell.
 */

import type { WorkflowEvent, WorkflowStep } from "@ingest/platform/cloudflare/runtime-types.js";

import type { CompletionWaiter, HalfWidthRoll, MediaLimits } from "@breatic/shared";
import { noteFailure } from "@ingest/error-monitoring.js";
import { finishUpload, measureMedia } from "@ingest/stored-finish.js";
import type { RecordedPart } from "@ingest/stored-object.js";
import {
  announceStep,
  conclusionOf,
  deadlineStep,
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
  /**
   * The task budget (`default_budget_ms`, inner#1367). The work after the
   * first message has no task row behind it, so the deferred media read and
   * the waveform read are each held to their own start plus this.
   */
  budgetMs: number;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits: MediaLimits | null;
  /** Store the picture rolled half its width, where an upright copy goes (inner#1696). */
  rollHalfWidth?: HalfWidthRoll;
  /** An avatar or a cover: its numbers are read after the first message. */
  deferMediaRead: boolean;
  /** How long the outbox keeps its messages unacknowledged. */
  retentionMs?: number;
  /** The queue job a model run's output wakes; absent for a browser upload, which nobody waits on. */
  waiter?: CompletionWaiter;
}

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
 * @param env - The bindings and the platform's outboxes and tasks.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns The last message body written, which Workflows keeps as the output.
 * @throws {Error} When the first message cannot be written, so the instance
 *   errors and its task, reading that at its final check, voids the grant.
 */
export async function runUploadFinish(
  env: RunEnv,
  event: Readonly<WorkflowEvent<UploadFinishParams>>,
  step: WorkflowStep,
): Promise<MessageBody> {
  const params = event.payload;
  const instanceId = event.instanceId;
  const named = params.waiter === undefined ? {} : { waiter: params.waiter };
  const about = { kind: "upload_finished", objectId: params.storageKey, source: instanceId, ...named };
  let first: MessageBody;
  try {
    const finished = await step.do(
      "finish",
      { retries: STEP_RETRIES, timeout: untilDeadline(params.deadlineAt) },
      async () => {
        const outcome = await finishUpload(env, {
          storageKey: params.storageKey,
          uploadId: params.uploadId,
          contentType: params.contentType,
          parts: params.parts,
          deadlineAt: params.deadlineAt,
          limits: params.limits,
          ...(params.rollHalfWidth !== undefined && { rollHalfWidth: params.rollHalfWidth }),
        });
        if (outcome.ok) return { ...outcome.measurements, storageKey: params.storageKey };
        throw isRefusal(outcome.code) ? refusedError(outcome.code) : failedError(outcome.code);
      },
    );
    const report = params.deferMediaRead
      ? finished
      : await measureStep(step, env, {
        report: finished,
        deadlineAt: params.deadlineAt,
        ...(params.coverKey !== undefined && { coverKey: params.coverKey }),
      });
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
      const deadlineAt = await deadlineStep(step, "media-read-deadline", params.budgetMs);
      const read = await step.do("media-read", { retries: STEP_RETRIES, timeout: untilDeadline(deadlineAt) }, async () =>
        measureMedia(env, { storageKey: params.storageKey, contentType: report.contentType, deadlineAt }),
      );
      const second: MessageBody = {
        kind: "upload_media",
        objectId: params.storageKey,
        source: instanceId,
        ...named,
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
      budgetMs: params.budgetMs,
    });
  }
  return last;
}
