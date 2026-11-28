// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The mini-tool container job protocol between our worker and the ingest
 * Worker (inner#888 §8.1). Both ends read these shapes, and they run on two
 * runtimes, so the shapes live here.
 *
 * A job is named by its id and answered by its container class: the same id
 * submitted again answers the same job, and a job is only ever read from the
 * class it was submitted to.
 */

import { z } from "zod";
import type { UntilDeadline } from "@shared/http/deadline.js";
import { containerUsageSchema, type ContainerUsage } from "@shared/upload/container-usage.js";
import { completionWaiterSchema, type CompletionWaiter } from "@shared/upload/completion-waiter.js";

import { CONTAINER_FAILURES, CONTAINER_OPS, MINI_TOOL_JOB_MAX_OUTPUTS, type ContainerFailure, type ContainerOp } from "@shared/mini-tools/types.js";
import {
  askWorker,
  ingestMeasurements,
  UploadHttpError,
  type IngestMeasurements,
} from "@shared/upload/ingest-client.js";

/** One output a job writes. */
export interface MiniToolJobOutput {
  storageKey: string;
  contentType: string;
  /** Where a video's cover goes; a cover that fails leaves the output standing. */
  coverKey?: string;
}

/** What the worker submits. */
export interface MiniToolJobRequest {
  jobId: string;
  containerClass: string;
  /** Epoch ms; the job fails when it is reached. */
  deadlineAt: number;
  /**
   * The two-hour budget (`default_budget_ms`, inner#1367) an audio output's
   * waveform read is held to from its own start, not the job's deadline.
   */
  budgetMs: number;
  op: ContainerOp;
  params: Record<string, unknown>;
  input: { storageKey: string };
  /**
   * The inputs after `input`, in order: a join's clips after the first
   * (inner#1825). A job without them reads one input, as every job queued
   * before the join does.
   */
  extra?: { storageKey: string }[];
  outputs: MiniToolJobOutput[];
  /** The queue job its completion messages wake (inner#2072). */
  waiter: CompletionWaiter;
  /** How long the ingest Worker keeps its messages unacknowledged. */
  retentionMs?: number;
}

/** What a job answers. */
export type MiniToolJobReport =
  | { state: "starting" | "running" }
  | { state: "done"; outputs: (IngestMeasurements & { storageKey: string })[]; usage: ContainerUsage }
  | { state: "failed"; reason: ContainerFailure; usage: ContainerUsage | null };

// Declared beside the container ops so zod-free code the media container bundles can read it too.
export { MINI_TOOL_JOB_MAX_OUTPUTS };

/**
 * The most inputs one container job may read after its first (inner#1825):
 * a join of `join_max_clips` clips sends all but its source here, and core
 * refuses to start with a `join_max_clips` above this plus one.
 */
export const MINI_TOOL_JOB_MAX_EXTRA_INPUTS = 19;

/**
 * The request as the ingest Worker reads it before believing it. The op's
 * params were validated against the registry by our server; here they are an
 * object and nothing more.
 */
export const miniToolJobRequestSchema = z.object({
  schemaVersion: z.never().optional(),
  jobId: z.string().min(1).max(200),
  containerClass: z.string().min(1).max(100),
  deadlineAt: z.number().int().positive(),
  budgetMs: z.number().int().positive(),
  op: z.enum(CONTAINER_OPS),
  params: z.record(z.string(), z.unknown()),
  input: z.object({ storageKey: z.string().min(1).max(500) }),
  extra: z.array(z.object({ storageKey: z.string().min(1).max(500) })).max(MINI_TOOL_JOB_MAX_EXTRA_INPUTS).optional(),
  outputs: z
    .array(
      z.object({
        storageKey: z.string().min(1).max(500),
        contentType: z.string().min(1).max(100),
        coverKey: z.string().min(1).max(500).optional(),
      }),
    )
    .min(1)
    .max(MINI_TOOL_JOB_MAX_OUTPUTS),
  waiter: completionWaiterSchema,
  retentionMs: z.number().int().positive().optional(),
});


const report = z.discriminatedUnion("state", [
  z.object({ state: z.literal("starting") }),
  z.object({ state: z.literal("running") }),
  z.object({
    state: z.literal("done"),
    outputs: z.array(ingestMeasurements.extend({ storageKey: z.string().min(1).max(500) })),
    usage: containerUsageSchema,
  }),
  z.object({ state: z.literal("failed"), reason: z.enum(CONTAINER_FAILURES), usage: containerUsageSchema.nullable() }),
]);

/**
 * Read a report.
 * @param answered - What the Worker sent.
 * @returns The report.
 * @throws {Error} When it is not one.
 */
export function readMiniToolJobReport(answered: unknown): MiniToolJobReport {
  const read = report.safeParse(answered);
  if (!read.success) throw new Error("The ingest Worker answered a job report this side cannot read");
  return read.data;
}

/**
 * Submit a job. Submitting the same id again answers the job that already
 * holds it, so a retried delivery starts nothing new.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The secret the Worker also holds.
 * @param job - The job.
 * @param bound - The task's deadline, as the signal and the time left.
 * @returns The job's report.
 * @throws {UploadHttpError} When the Worker refuses, 503 when the container could not start.
 * @throws {unknown} The transport's own failure when no delivery produced a response.
 */
export async function submitMiniToolJob(
  baseUrl: string,
  secret: string,
  job: MiniToolJobRequest,
  bound?: UntilDeadline,
): Promise<MiniToolJobReport> {
  const answered = await askWorker<unknown>(
    `${baseUrl}/jobs`,
    {
      method: "POST",
      headers: { "x-ingest-secret": secret, "content-type": "application/json" },
      body: JSON.stringify(job),
    },
    { replaySafe: true, ...(bound !== undefined && { bound }) },
  );
  return readMiniToolJobReport(answered);
}

/**
 * Read a job.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The secret the Worker also holds.
 * @param containerClass - The class it was submitted to.
 * @param jobId - Its id.
 * @param bound - The task's deadline, as the signal and the time left.
 * @returns The report, or null when that class holds no such job.
 * @throws {UploadHttpError} When the Worker refuses for any other reason.
 * @throws {unknown} The transport's own failure when no delivery produced a response.
 */
export async function readMiniToolJob(
  baseUrl: string,
  secret: string,
  containerClass: string,
  jobId: string,
  bound?: UntilDeadline,
): Promise<MiniToolJobReport | null> {
  try {
    const answered = await askWorker<unknown>(
      `${baseUrl}/jobs/${encodeURIComponent(containerClass)}/${encodeURIComponent(jobId)}`,
      { method: "GET", headers: { "x-ingest-secret": secret } },
      { replaySafe: true, ...(bound !== undefined && { bound }) },
    );
    return readMiniToolJobReport(answered);
  } catch (err) {
    if (err instanceof UploadHttpError && err.status === 404) return null;
    throw err;
  }
}
