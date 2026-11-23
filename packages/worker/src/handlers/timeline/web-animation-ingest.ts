// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The ingest Worker's web-animation submit and read routes, as the worker calls them (inner#1711 design §3.7, §6;
 * #1532 design 4.8). The cancel call and the call both send, `askWebAnimationJob`, live in `@breatic/domain`, where the
 * server cancels too.
 */

import { env } from "@breatic/core";
import { askWebAnimationJob } from "@breatic/domain";
import {
  WEB_ANIMATION_CONTAINER_CLASS,
  WebAnimationJobError,
  type WebAnimationJobAnswer,
  type WebAnimationJobRequest,
} from "@breatic/shared/web-animation-job";

/**
 * Submit a job; submitting the same id again answers the job that holds it. A job cancelled before any submit
 * answers 410, read here as that cancel's report.
 * @param request - The job.
 * @param endsAt - When its last report is due.
 * @returns The answer.
 * @throws {WebAnimationJobError} On any other refusal.
 */
export async function submitWebAnimationJob(request: WebAnimationJobRequest, endsAt: number): Promise<WebAnimationJobAnswer> {
  try {
    return await askWebAnimationJob("submit", `${env.INGEST_BASE_URL}/jobs`, { method: "POST", body: JSON.stringify(request) }, endsAt);
  } catch (err) {
    if (!(err instanceof WebAnimationJobError && err.status === 410)) throw err;
    return {
      kind: "report",
      report: { state: "cancelled_before_submit", phase: null, steps: [], calls: [], container: null, outputs: [], failureReason: null },
    };
  }
}

/**
 * Read a job's report.
 * @param jobId - The job.
 * @param endsAt - When its last report is due.
 * @returns The answer.
 * @throws {WebAnimationJobError} On any other refusal.
 */
export async function readWebAnimationJob(jobId: string, endsAt: number): Promise<WebAnimationJobAnswer> {
  return askWebAnimationJob(
    "read",
    `${env.INGEST_BASE_URL}/jobs/${WEB_ANIMATION_CONTAINER_CLASS}/${encodeURIComponent(jobId)}`,
    { method: "GET" },
    endsAt,
  );
}
