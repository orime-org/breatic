// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ingest Worker's web-animation job routes, as the worker calls them (inner#1711 design §3.7, §6; #1490 design
 * §6.1; #1532 design 4.8).
 *
 * A create or a modification runs on the creation container: its submit and read go through `askWebAnimationJob` in
 * `@breatic/domain`, where the cancel the server and this worker send lives too. Every answer but a report, 404 or 501
 * throws, a 503 to a submit included (the container could not start), and the run settles as failed on it. The Worker
 * holds no model key: each submit carries the keys sealed (inner#1953).
 *
 * An export's render jobs keep their own submit and read below, each answering a report or why there is none: no such
 * job (404) or web-animation execution is not configured on this Worker (501, a terminal answer). Every other answer
 * throws, a 503 to a submit included (the render container could not start), and the export settles as failed on it;
 * the one cancel the server or the export sends goes through `cancelWebAnimationJob` in `@breatic/domain`.
 */

import { env } from "@breatic/core";
import { askWebAnimationJob, sendWebAnimationJobCall } from "@breatic/domain";
import {
  WEB_ANIMATION_CONTAINER_CLASS,
  WEB_ANIMATION_RENDER_CONTAINER_CLASS,
  WebAnimationJobError,
  webAnimationRenderJobReportSchema,
  type WebAnimationJobAnswer,
  type WebAnimationJobRequest,
  type WebAnimationRenderJobReport,
  type WebAnimationRenderJobRequest,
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

/** What the Worker answered, with the report of the job's own kind. */
export type IngestAnswer<R> = { kind: "report"; report: R } | { kind: "missing" } | { kind: "disabled" };

/** Reads a job's report. */
interface ReportReader<R> { safeParse(value: unknown): { success: true; data: R } | { success: false } }

/**
 * Send one call and read what it answered.
 * @param route - Which call, for the error.
 * @param url - The endpoint.
 * @param init - Method and body.
 * @param endsAt - When the job's last report is due; calls before it are bounded by it.
 * @param reader - The report schema of the job's kind.
 * @returns The answer.
 * @throws {WebAnimationJobError} When the Worker answers anything but a report, 404 or 501, or a report this side cannot
 *   read.
 * @throws {unknown} The transport's own failure when no delivery produced a response.
 */
async function ask<R>(route: string, url: string, init: RequestInit, endsAt: number, reader: ReportReader<R>): Promise<IngestAnswer<R>> {
  const res = await sendWebAnimationJobCall(url, init, endsAt);
  if (res.status === 404) return { kind: "missing" };
  if (res.status === 501) return { kind: "disabled" };
  if (!res.ok) throw new WebAnimationJobError(res.status, route);
  const report = reader.safeParse(await res.json());
  if (!report.success) throw new WebAnimationJobError(res.status, `${route} (unreadable report)`);
  return { kind: "report", report: report.data };
}

/** Submit and read one job class's jobs. */
interface JobCalls<Q, R> {
  /** Submit a job; submitting the same id again answers the job that holds it. */
  submit(request: Q, endsAt: number): Promise<IngestAnswer<R>>;
  /** Read a job's report. */
  read(jobId: string, endsAt: number): Promise<IngestAnswer<R>>;
}

/**
 * The calls of one container class. A job cancelled before any submit answers its submit with 410, read here as that
 * cancel's report.
 * @param containerClass - The container class the jobs run on.
 * @param reportSchema - The report schema of the class's jobs.
 * @param cancelledBeforeSubmit - The report a 410 on submit stands for.
 * @returns The calls; each throws {@link WebAnimationJobError} on any refusal other than those {@link IngestAnswer} names.
 * @throws {never} Never.
 */
function jobCalls<Q, R>(containerClass: string, reportSchema: ReportReader<R>, cancelledBeforeSubmit: R): JobCalls<Q, R> {
  /**
   * The address of one job.
   * @param jobId - The job.
   * @returns Its route.
   * @throws {never} Never.
   */
  const jobUrl = (jobId: string): string => `${env.INGEST_BASE_URL}/jobs/${containerClass}/${encodeURIComponent(jobId)}`;
  return {
    submit: async (request, endsAt) => {
      try {
        return await ask(`submit ${containerClass}`, `${env.INGEST_BASE_URL}/jobs`, { method: "POST", body: JSON.stringify(request) }, endsAt, reportSchema);
      } catch (err) {
        if (!(err instanceof WebAnimationJobError && err.status === 410)) throw err;
        return { kind: "report", report: cancelledBeforeSubmit };
      }
    },
    read: (jobId, endsAt) => ask(`read ${containerClass}`, jobUrl(jobId), { method: "GET" }, endsAt, reportSchema),
  };
}

/** An export's render jobs. */
export const renderJobs = jobCalls<WebAnimationRenderJobRequest, WebAnimationRenderJobReport>(
  WEB_ANIMATION_RENDER_CONTAINER_CLASS,
  webAnimationRenderJobReportSchema,
  { state: "cancelled_before_submit", phase: null, progress: null, container: null, video: null, failureReason: null },
);
