// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Asking a web-animation job to stop (#1532 design 4.8). The server calls it when the user cancels, and the worker
 * service sends it again from the execution's own pickup.
 */

import { env } from "@breatic/core";
import { httpRequest, untilDeadlineIfAhead } from "@breatic/shared";
import {
  readWebAnimationJobAnswer,
  WEB_ANIMATION_CONTAINER_CLASS,
  type WebAnimationJobAnswer,
  type WebAnimationJobCancel,
} from "@breatic/shared/web-animation-job";

/**
 * Ask a job to stop; with no job yet, the Worker keeps a pre-submit cancel marker until `deadlineAt`.
 * @param jobId - The job.
 * @param body - The cancel body.
 * @param endsAt - When its last report is due; the call is bounded by it.
 * @returns The answer.
 * @throws {WebAnimationJobError} When the Worker answers anything but a report, 404, 501 or 503.
 */
export async function cancelWebAnimationJob(jobId: string, body: WebAnimationJobCancel, endsAt: number): Promise<WebAnimationJobAnswer> {
  const res = await httpRequest(
    `${env.INGEST_BASE_URL}/jobs/${WEB_ANIMATION_CONTAINER_CLASS}/${encodeURIComponent(jobId)}/cancel`,
    {
      method: "POST",
      headers: { "x-ingest-secret": env.INGEST_SHARED_SECRET, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    { replaySafe: true, ...untilDeadlineIfAhead(endsAt) },
  );
  return readWebAnimationJobAnswer(res, "cancel");
}
