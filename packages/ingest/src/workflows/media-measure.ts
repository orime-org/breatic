// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The md_ instance: reading a stored object's media again (inner#2379).
 *
 * An upload, a pulled link or a container's output is registered even when its
 * numbers or its cover could not be read; its rows then hold a due time, at
 * which the worker service creates this instance through `POST
 * /media-measures`. It measures as an upload does and writes an `asset_media`
 * message nobody waits on, from which the pull loop fills the rows. A read
 * that still fails after its tries writes nothing, and one that got the numbers
 * but missed the cover says so: either way the rows' next due time asks again.
 *
 * The run is shared by every platform (inner#2181 design 4.6); the Workflow
 * class `platform/cloudflare/media-measure-workflow.ts` is only its Cloudflare shell.
 */

import type { MediaMeasureStart } from "@breatic/shared";
import type { WorkflowEvent, WorkflowStep } from "@ingest/platform/cloudflare/runtime-types.js";

import { noteFailure } from "@ingest/error-monitoring.js";
import { measureMedia } from "@ingest/stored-finish.js";
import {
  announceStep,
  deadlineStep,
  isAudio,
  isLastTry,
  startPeaksStep,
  STEP_RETRIES,
  untilDeadline,
  type RunEnv,
} from "@ingest/workflows/steps.js";

/** The stored object to read. */
export type MediaMeasureParams = Omit<MediaMeasureStart, "dueAt">;

/**
 * Run an md_ instance.
 * @param env - The bindings and the platform's outboxes and tasks.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns Whether all of the media was read.
 * @throws {Error} When the message still cannot be written after its tries.
 */
export async function runMediaMeasure(
  env: RunEnv,
  event: Readonly<WorkflowEvent<MediaMeasureParams>>,
  step: WorkflowStep,
): Promise<"read" | "failed"> {
  const { budgetMs, ...object } = event.payload;
  const { storageKey } = object;
  const deadlineAt = await deadlineStep(step, "deadline", budgetMs);
  let read: Awaited<ReturnType<typeof measureMedia>>;
  try {
    read = await step.do("measure", { retries: STEP_RETRIES, timeout: untilDeadline(deadlineAt) }, (ctx) =>
      measureMedia(env, { ...object, deadlineAt, lastTry: isLastTry(ctx) }),
    );
  } catch (err) {
    noteFailure("ingest_media_measure_failed", { storageKey, instanceId: event.instanceId }, err);
    return "failed";
  }
  await announceStep(step, env, {
    instanceId: event.instanceId,
    body: { kind: "asset_media", objectId: storageKey, source: event.instanceId, status: "done", ...read },
  });
  // The upload started none when it took the sound for a film.
  if (isAudio(read.contentType)) await startPeaksStep(step, env, { storageKey, contentType: read.contentType, budgetMs });
  return read.coverMissed ? "failed" : "read";
}
