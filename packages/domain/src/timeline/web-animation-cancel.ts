// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Asking a web-animation job to stop (#1532 design 4.8). The server calls it once when the user cancels; the worker
 * calls it once after a call about a running job still failed and the row was failed, except a submit answered 503,
 * which started no container.
 */

import { env } from "@breatic/core";
import { WEB_ANIMATION_CONTAINER_CLASS, type WebAnimationJobAnswer, type WebAnimationJobCancel } from "@breatic/shared/web-animation-job";

import { askWebAnimationJob } from "@domain/timeline/web-animation-ask.js";

/**
 * Ask a job to stop; with no job yet, the Worker keeps a pre-submit cancel marker until `deadlineAt`.
 * @param jobId - The job.
 * @param body - The cancel body.
 * @param endsAt - When its last report is due; the call is bounded by it.
 * @returns The answer.
 * @throws {WebAnimationJobError} When the Worker answers anything but a report, 404 or 501 (503 when the container
 *   could not start).
 * @throws {unknown} The transport's own failure when no delivery produced a response.
 */
export async function cancelWebAnimationJob(jobId: string, body: WebAnimationJobCancel, endsAt: number): Promise<WebAnimationJobAnswer> {
  return askWebAnimationJob(
    "cancel",
    `${env.INGEST_BASE_URL}/jobs/${WEB_ANIMATION_CONTAINER_CLASS}/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST", body: JSON.stringify(body) },
    endsAt,
  );
}
