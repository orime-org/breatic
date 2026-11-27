// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Asking a web-animation job to stop (inner#2072 design 4.8). The server calls it once when the user cancels; the worker
 * calls it once after a call about a running job still failed and the row was failed, except a submit answered 503,
 * which started no container.
 */

import { env } from "@breatic/core";
import { WEB_ANIMATION_CONTAINER_CLASS, WebAnimationJobError, type WebAnimationJobCancel } from "@breatic/shared/web-animation-job";

import { sendWebAnimationJobCall } from "@domain/timeline/web-animation-ask.js";

/**
 * Ask a job to stop; with no job yet, the Worker keeps a pre-submit cancel marker until `deadlineAt`. Its report is
 * not read: no caller acts on it, and each container class answers its own report shape.
 * @param jobId - The job.
 * @param body - The cancel body.
 * @param endsAt - When its last report is due; the call is bounded by it.
 * @param containerClass - The class the job runs on: the creation container, or an export's render container.
 * @returns Nothing once the Worker took the cancel, held no such job (404) or has the feature off (501).
 * @throws {WebAnimationJobError} When the Worker answers anything else.
 * @throws {unknown} The transport's own failure when no delivery produced a response.
 */
export async function cancelWebAnimationJob(
  jobId: string,
  body: WebAnimationJobCancel,
  endsAt: number,
  containerClass: string = WEB_ANIMATION_CONTAINER_CLASS,
): Promise<void> {
  const res = await sendWebAnimationJobCall(
    `${env.INGEST_BASE_URL}/jobs/${containerClass}/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST", body: JSON.stringify(body) },
    endsAt,
  );
  // The body is not read; dropping it frees the connection.
  await res.body?.cancel().catch(() => undefined);
  if (!res.ok && res.status !== 404 && res.status !== 501) throw new WebAnimationJobError(res.status, `cancel ${containerClass}`);
}
