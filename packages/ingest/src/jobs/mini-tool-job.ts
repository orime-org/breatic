// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A mini-tool job's record as every platform holds it (inner#888 §8; inner#2181
 * design 4.2, the shared logic): the record a submit starts, the run body the
 * container is handed, what its outbound access lets it touch, how a container
 * report changes the record, the report our worker reads and the message its
 * end writes. The Cloudflare class keeps the record in its Durable Object
 * (`mini-tool-container.ts`); another platform keeps it in its own store.
 */

import { miniToolPlanAccess, readMiniToolPlanJobReport, type MiniToolJobReport, type MiniToolJobRequest, type MiniToolPlanJobRequest, type MiniToolPlanJobReport } from "@breatic/shared";

import { canonicalMiniToolValue } from "@shared/mini-tools/canonical-value.js";
import { mediaObjectUrl } from "@ingest/media-object-route.js";
import type { ContainerReportBody, MediaOfOutput, PlanContainerReportBody } from "@ingest/jobs/container-report.js";
import type { JobObjectAccess } from "@ingest/jobs/job-objects.js";
import type { PlannedStartFacts, StoredMiniToolJob as JobRecord } from "@ingest/jobs/job-record.js";
import { JOB_REPORT_HOST } from "@ingest/jobs/mini-tool-classes.js";
import type { JobEvent, JobState } from "@ingest/jobs/transition.js";

/** Initial absence of observations does not assert zero consumption or that a VM never ran. */
export const NO_START_FACTS: PlannedStartFacts = { startRequested: false, startResolved: false, runningObserved: false, runDispatchAttempted: false, runAcknowledged: false };

/**
 * What one outbound handler is told about its job: its object access and the budget an audio output's waveform read is
 * held to. A planned job has none: its outputs are video, pictures and counts, never audio.
 */
export type JobObjects = JobObjectAccess & { budgetMs?: number };

/**
 * Identify a validated versioned request without promoting a legacy payload.
 * @param request - The accepted request.
 * @returns Whether this is the planned protocol lane.
 * @throws {never} Never.
 */
export function isPlan(request: MiniToolJobRequest | MiniToolPlanJobRequest): request is MiniToolPlanJobRequest {
  return "schemaVersion" in request && request.schemaVersion === 2;
}

/**
 * Add an attempt capability to a URL emitted only by this object's code.
 * @param url - The internal intercepted URL.
 * @param attemptId - The current immutable attempt.
 * @returns Its attempt-bound URL.
 * @throws {never} Never.
 */
export function attemptUrl(url: string, attemptId: string): string {
  return `${url}?attempt=${encodeURIComponent(attemptId)}`;
}

/**
 * The report a job gives.
 * @param record - The job.
 * @returns Its report.
 */
export function reportOf(record: JobRecord): MiniToolJobReport | MiniToolPlanJobReport {
  const { state, request } = record;
  const usage =
    state.endedAt === null ? null : { wallMs: state.endedAt - state.startedAt, cpuUsec: record.cpuUsec };
  if (isPlan(request)) {
    if (state.phase === "starting" || state.phase === "running") return { schemaVersion: 2, state: state.phase };
    const outputs = request.outputs.filter((output) => record.written[output.storageKey] !== undefined).map((output) => {
      const written = record.written[output.storageKey]!;
      const media = record.media[output.storageKey];
      const cover = output.coverKey === undefined ? undefined : record.written[output.coverKey];
      return {
        outputIndex: output.outputIndex, storageKey: output.storageKey, ...written,
        width: media?.width ?? null, height: media?.height ?? null, durationSeconds: media?.durationSeconds ?? null,
        upright: null,
        cover: cover === undefined || output.coverKey === undefined ? null : {
          storageKey: output.coverKey, ...cover, width: media?.cover?.width ?? null, height: media?.cover?.height ?? null,
        },
        ...(media?.packing === undefined ? {} : { packing: media.packing }),
      };
    });
    const measured = record.reported === undefined ? null : usage;
    const count = record.reported !== undefined && "count" in record.reported ? record.reported.count : undefined;
    return readMiniToolPlanJobReport(request, state.phase === "done" && measured !== null
      ? { schemaVersion: 2, state: "done", outputs, usage: measured, ...(count === undefined ? {} : { count }) }
      : { schemaVersion: 2, state: "failed", reason: state.reason ?? "tool_failed", outputs, usage: measured });
  }
  if (state.phase === "starting" || state.phase === "running") return { state: state.phase };
  // A job whose container never started reports no usage, as a planned job with no report does.
  if (state.phase === "failed" || usage === null) return { state: "failed", reason: state.reason ?? "tool_failed", usage: record.neverStarted === true ? null : usage };
  return {
    state: "done",
    usage,
    outputs: request.outputs.map((output) => {
      const written = record.written[output.storageKey]!;
      const media = record.media[output.storageKey];
      const cover = output.coverKey === undefined ? undefined : record.written[output.coverKey];
      return {
        storageKey: output.storageKey,
        ...written,
        width: media?.width ?? null,
        height: media?.height ?? null,
        durationSeconds: media?.durationSeconds ?? null,
        cover:
          cover === undefined || output.coverKey === undefined
            ? null
            : { storageKey: output.coverKey, ...cover, width: media?.cover?.width ?? null, height: media?.cover?.height ?? null },
      };
    }),
  };
}

/**
 * The record a new submit starts, and whether it has already ended (its deadline passed before it started).
 * @param request - The job.
 * @param now - The clock.
 * @param attemptId - The start's attempt.
 * @returns The record.
 */
export function newJob(request: MiniToolJobRequest | MiniToolPlanJobRequest, now: number, attemptId: string): JobRecord {
  const state: JobState = {
    phase: "starting",
    attemptId,
    outputs: request.outputs.map((output) => output.storageKey),
    written: [],
    startedAt: now,
    endedAt: null,
    reason: null,
  };
  const facts = isPlan(request) ? { startFacts: { ...NO_START_FACTS } } : {};
  if (now >= request.deadlineAt) {
    return { state: { ...state, phase: "failed", endedAt: now, reason: "expired" }, request, written: {}, media: {}, cpuUsec: null, ...facts };
  }
  return { state, request, written: {}, media: {}, cpuUsec: null, ...facts };
}

/**
 * What a job's container may read and write.
 * @param request - The job.
 * @param attemptId - Its attempt.
 * @returns The access.
 */
export function jobObjectsOf(request: MiniToolJobRequest | MiniToolPlanJobRequest, attemptId: string): JobObjects {
  if (isPlan(request)) return { ...miniToolPlanAccess(request), attemptId };
  const writes: Record<string, string> = {};
  for (const output of request.outputs) {
    writes[output.storageKey] = output.contentType;
    if (output.coverKey !== undefined) writes[output.coverKey] = "image/png";
  }
  // A join reads its further clips beside the source (inner#1825 §6.4).
  return { reads: [request.input.storageKey, ...(request.extra ?? []).map((input) => input.storageKey)], writes, budgetMs: request.budgetMs };
}

/**
 * The run body a job's container is handed, its addresses on the hosts the Cloudflare outbound handlers serve.
 * @param request - The job.
 * @param attemptId - Its attempt.
 * @returns The body.
 */
export function runBodyOf(request: MiniToolJobRequest | MiniToolPlanJobRequest, attemptId: string): Record<string, unknown> {
  if (isPlan(request)) {
    return {
      schemaVersion: 2, attemptId, deadlineAt: request.deadlineAt,
      limits: request.limits,
      inputs: request.inputs.map((input) => ({ inputId: input.inputId, url: attemptUrl(mediaObjectUrl(input.storageKey), attemptId) })),
      outputs: request.outputs.map((output) => ({
        outputIndex: output.outputIndex, recipe: output.recipe, contentType: output.contentType,
        key: output.storageKey, url: attemptUrl(mediaObjectUrl(output.storageKey), attemptId),
        ...(output.coverKey === undefined ? {} : { coverUrl: attemptUrl(mediaObjectUrl(output.coverKey), attemptId) }),
      })),
      ...(request.count === undefined ? {} : { count: request.count }),
      reportUrl: attemptUrl(`http://${JOB_REPORT_HOST}/report`, attemptId),
    };
  }
  return {
    op: request.op,
    params: request.params,
    input: mediaObjectUrl(request.input.storageKey),
    extra: (request.extra ?? []).map((input) => mediaObjectUrl(input.storageKey)),
    outputs: request.outputs.map((output) => ({
      url: mediaObjectUrl(output.storageKey), key: output.storageKey,
      ...(output.coverKey !== undefined && { coverUrl: mediaObjectUrl(output.coverKey) }),
    })),
    reportUrl: `http://${JOB_REPORT_HOST}/report`,
  };
}

/**
 * A container's report on its run applied to the job's record.
 * @param record - The job.
 * @param body - What the container said.
 * @returns The record with the report kept and the event to apply, or null when the report changes nothing.
 * @throws {Error} When a planned report names another attempt, outputs the job did not declare, or differs from the one kept.
 */
export function reportedJob(record: JobRecord, body: ContainerReportBody | PlanContainerReportBody): { record: JobRecord; event: JobEvent } | null {
  let media: Record<string, MediaOfOutput>;
  if (isPlan(record.request)) {
    if (!("schemaVersion" in body) || body.attemptId !== record.state.attemptId) throw new Error("Unexpected planned report attempt");
    media = {};
    const seen = new Set<number>();
    for (const output of body.outputs) {
      const declared = record.request.outputs.find((item) => item.outputIndex === output.outputIndex);
      if (!declared || declared.storageKey !== output.storageKey || seen.has(output.outputIndex)) throw new Error("Unexpected planned report output identity");
      if (output.cover !== null && declared.coverKey === undefined) throw new Error("Unexpected planned report cover");
      seen.add(output.outputIndex);
      media[output.storageKey] = { width: output.width, height: output.height, durationSeconds: output.durationSeconds, cover: output.cover,
        ...(output.packing === undefined ? {} : { packing: output.packing }) };
    }
    if (body.ok && seen.size !== record.request.outputs.length) throw new Error("Incomplete planned report metadata");
    // A grid count reports its count exactly when it succeeded; no other job reports one (§7.17 grid_count).
    if ((body.count !== undefined) !== (body.ok && record.request.count !== undefined)) throw new Error("Unexpected planned report count");
    if (record.reported !== undefined) {
      if (canonicalMiniToolValue(record.reported) !== canonicalMiniToolValue(body)) throw new Error("Conflicting immutable container report");
      return null;
    }
    // A job already answered as ended with unknown usage keeps that answer: a late report never turns it measured.
    if (record.state.phase === "done" || record.state.phase === "failed") return null;
  } else {
    if ("schemaVersion" in body) throw new Error("Unexpected versioned report for a legacy job");
    media = body.media;
  }
  return {
    record: { ...record, media, cpuUsec: body.cpuUsec, ...(isPlan(record.request) ? { reported: body } : {}) },
    event: { type: "reported", ok: body.ok, ...(body.reason !== undefined && { reason: body.reason }) },
  };
}

/**
 * The completion message a job's end writes (inner#2072 design 4.5).
 * @param record - The ended job.
 * @param source - The source id the message names.
 * @returns The body and its retention.
 */
export function endMessageOf(record: JobRecord, source: string): { body: Record<string, unknown>; retentionMs?: number } {
  const { state, request } = record;
  return {
    body: {
      kind: "mini_tool",
      waiter: request.waiter,
      objectId: request.jobId,
      source,
      status: state.phase === "done" ? "done" : "failed",
      ...(state.phase === "failed" && state.reason !== null && { reason: state.reason }),
    },
    ...(request.retentionMs !== undefined && { retentionMs: request.retentionMs }),
  };
}
