// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The durable facts of one long-media job, shared by every platform
 * (inner#2181 design 4.4). Every method runs as one asynchronous transaction
 * through a `LongMediaTransactions` runner: the Cloudflare one over the job's
 * Durable Object SQLite (`platform/cloudflare/long-media-transactions.ts`),
 * another platform's over the same SQLite database kept wherever it stores
 * one. The SQL is written once,
 * with `?` placeholders and `INSERT OR IGNORE`, and every statement names the
 * job by `job_id`.
 */

import {
  computeLongMediaInputsDigest,
  readLongMediaJobRequest,
  readLongMediaPlanRequest,
  readLongMediaProbeReport,
  type LongMediaJobRequest,
  type LongMediaPlanRequest,
  type LongMediaProbeReport,
} from "@breatic/shared";
import type { LongMediaDelivery, LongMediaFacts } from "@ingest/jobs/long-media-announcer.js";
import {
  transitionLongMediaSegment,
  type LongMediaSegmentEvent,
  type LongMediaSegmentMeasurement,
  type LongMediaSegmentPlan,
  type LongMediaSegmentStatus,
} from "@ingest/jobs/long-media-segment.js";
import {
  transitionLongMediaAttempt,
  type LongMediaAttemptEffect,
  type LongMediaAttemptEvent,
  type LongMediaAttemptState,
} from "@ingest/jobs/long-media-attempt.js";
import {
  transitionLongMediaJob,
  type LongMediaJobEffect,
  type LongMediaJobEvent,
  type LongMediaJobPhase,
  type LongMediaJobState,
} from "@ingest/jobs/long-media-transition.js";

/** A value bound to one `?`. */
export type LongMediaSqlValue = string | number | null;

/** The steps of one job a caller runs inside one transaction of it (`LongMediaJobStore.within`). */
export interface LongMediaJobSteps {
  tx: LongMediaTx;
  report(): Promise<LongMediaJobSnapshot | null>;
  readSegments(): Promise<LongMediaSegmentSnapshot[]>;
  applySegmentEvent(segmentId: string, expectedVersion: number, event: LongMediaSegmentEvent): Promise<LongMediaSegmentEventResult>;
  latestAttempt(): Promise<LongMediaAttemptState | null>;
  startAttempt(attemptId: string, now: number): Promise<LongMediaAttemptTransitionResult | null>;
  markPlannedSegmentsEncoding(
    maxConcurrentSegments: number,
    onMarked?: (tx: LongMediaTx, marked: LongMediaSegmentSnapshot[], now: number) => Promise<void>,
  ): Promise<LongMediaSegmentSnapshot[]>;
  applyAttemptEvent(event: LongMediaAttemptEvent, now: number): Promise<LongMediaAttemptTransitionResult | null>;
  transition(event: LongMediaJobEvent, now: number): Promise<LongMediaTransitionResult | null>;
  releaseStoppedContainer(now: number): Promise<void>;
}

/** The statements one transaction body may run. */
export interface LongMediaTx {
  /** Every row the statement answers. */
  all<T>(sql: string, ...params: LongMediaSqlValue[]): Promise<T[]>;
  /** The first row the statement answers, or undefined. */
  one<T>(sql: string, ...params: LongMediaSqlValue[]): Promise<T | undefined>;
  /** Run a write; answers how many rows it changed. */
  run(sql: string, ...params: LongMediaSqlValue[]): Promise<number>;
}

/** Runs one job's transaction bodies, one at a time, each committed whole or not at all. */
export interface LongMediaTransactions {
  transaction<T>(jobId: string, body: (tx: LongMediaTx) => Promise<T>): Promise<T>;
}

const JOB_TABLE = `
  CREATE TABLE IF NOT EXISTS long_media_jobs (
    job_id TEXT PRIMARY KEY NOT NULL,
    operation_id TEXT NOT NULL,
    source_index INTEGER NOT NULL,
    request_digest TEXT NOT NULL,
    request_json TEXT NOT NULL,
    phase TEXT NOT NULL,
    version INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL,
    terminal_intent TEXT,
    active_container INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )
`;

const CANCELLED_BEFORE_SUBMIT_TABLE = `
  CREATE TABLE IF NOT EXISTS long_media_cancelled_before_submit (
    job_id TEXT PRIMARY KEY NOT NULL,
    cancelled_at INTEGER NOT NULL
  )
`;

const EFFECT_TABLE = `
  CREATE TABLE IF NOT EXISTS long_media_effects (
    job_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    effect TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY (job_id, revision, effect)
  )
`;

const ATTEMPT_TABLES = `
  CREATE TABLE IF NOT EXISTS long_media_attempts (
    job_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    attempt_id TEXT NOT NULL,
    phase TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (job_id, epoch),
    UNIQUE (job_id, attempt_id)
  );
  CREATE TABLE IF NOT EXISTS long_media_attempt_effects (
    job_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    attempt_id TEXT NOT NULL,
    effect TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY (job_id, epoch, effect)
  )
`;

const PROBE_TABLE = `
  CREATE TABLE IF NOT EXISTS long_media_probe_facts (
    job_id TEXT PRIMARY KEY NOT NULL,
    epoch INTEGER NOT NULL,
    attempt_id TEXT NOT NULL,
    report_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )
`;

/** Where each job's completion messages go (inner#2072), kept outside the digested request. */
const DELIVERY_TABLE = `
  CREATE TABLE IF NOT EXISTS long_media_deliveries (
    job_id TEXT PRIMARY KEY,
    waiter_json TEXT NOT NULL,
    retention_ms INTEGER
  )
`;

const SEGMENT_TABLES = `
  CREATE TABLE IF NOT EXISTS long_media_segment_plans (
    job_id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL,
    required_inputs_json TEXT NOT NULL DEFAULT '[]',
    required_inputs_digest TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS long_media_plan_mutations (
    job_id TEXT NOT NULL,
    mutation_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    revision INTEGER NOT NULL,
    PRIMARY KEY (job_id, mutation_id)
  );
  CREATE TABLE IF NOT EXISTS long_media_segments (
    job_id TEXT NOT NULL,
    segment_id TEXT NOT NULL,
    parent_id TEXT,
    media_input_id TEXT NOT NULL,
    descriptor_json TEXT NOT NULL,
    core_start_us TEXT NOT NULL,
    core_end_us TEXT NOT NULL,
    decode_start_us TEXT NOT NULL,
    decode_end_us TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'prepare',
    candidate_id TEXT,
    grant_id TEXT,
    storage_key TEXT,
    status TEXT NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (job_id, segment_id)
  );
  CREATE TABLE IF NOT EXISTS long_media_write_permits (
    job_id TEXT NOT NULL,
    candidate_id TEXT NOT NULL,
    segment_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY (job_id, candidate_id),
    UNIQUE (job_id, grant_id),
    UNIQUE (job_id, storage_key)
  );
  CREATE TABLE IF NOT EXISTS long_media_segment_measurements (
    job_id TEXT NOT NULL,
    segment_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    content_type TEXT NOT NULL,
    PRIMARY KEY (job_id, segment_id)
  )
`;

/**
 * The SQLite schema of a job's tables, in creation order. The Cloudflare
 * objects run these when they start; another platform runs them when it
 * creates a job's database.
 */
export const LONG_MEDIA_SQLITE_SCHEMA: readonly string[] = [
  JOB_TABLE,
  CANCELLED_BEFORE_SUBMIT_TABLE,
  EFFECT_TABLE,
  ATTEMPT_TABLES,
  PROBE_TABLE,
  SEGMENT_TABLES,
  DELIVERY_TABLE,
];

/** The durable summary returned to the Node worker. */
export interface LongMediaJobSnapshot {
  jobId: string;
  operationId: string;
  sourceIndex: number;
  phase: LongMediaJobPhase;
  version: number;
  deadlineAt: number;
  terminalIntent: LongMediaJobState["terminalIntent"];
}

/** Result of accepting or replaying one durable job identity. */
export type LongMediaJobSubmitResult =
  | { kind: "accepted" | "replayed"; snapshot: LongMediaJobSnapshot }
  | { kind: "conflict" }
  | { kind: "expired" }
  | { kind: "cancelled" };

/** Cancellation acknowledged before its matching submit request reached the Durable Object. */
export interface LongMediaPreSubmitCancellation {
  jobId: string;
  phase: "cancelled";
  beforeSubmit: true;
}

/** Result of attempting to commit current-attempt source probe facts. */
export type LongMediaProbeApplyResult =
  | { kind: "accepted" | "replayed"; report: LongMediaProbeReport; lifecycle: LongMediaTransitionResult }
  | { kind: "stale" | "conflict" | "not-probing" };

/** Result of a fenced probe failure report. */
export type LongMediaProbeFailureApplyResult =
  | { kind: "accepted"; lifecycle: LongMediaTransitionResult }
  | { kind: "stale" | "not-probing" };

/** The committed lifecycle snapshot and requested effects. */
export interface LongMediaTransitionResult {
  snapshot: LongMediaJobSnapshot;
  effects: LongMediaJobEffect[];
}

/** A lifecycle effect tied to the revision that requested it. */
export interface LongMediaJobEffectRecord {
  revision: number;
  effect: LongMediaJobEffect;
}

/** One committed attempt state and the external actions it requested. */
export interface LongMediaAttemptTransitionResult {
  state: LongMediaAttemptState;
  effects: LongMediaAttemptEffect[];
}

/** An effect together with the attempt identity that owns it. */
export interface LongMediaAttemptEffectRecord {
  epoch: number;
  attemptId: string;
  effect: LongMediaAttemptEffect;
}

/** A segment leaf together with its durable transition version. */
export interface LongMediaSegmentSnapshot extends LongMediaSegmentPlan {
  grantId: string | null;
  storageKey: string | null;
  measured: LongMediaSegmentMeasurement | null;
  status: LongMediaSegmentStatus;
  version: number;
}

/** Exact durable authorization for a Container segment output write. */
export interface LongMediaSegmentWritePermit {
  segmentId: string;
  storageKey: string;
  expectedVersion: number;
  maxBytes: number;
  mediaKind: "audio" | "video";
}

/** Result of seeding the initial complete source-time plan. */
export type LongMediaSegmentPlanResult =
  | { kind: "accepted" | "replayed"; revision: number }
  | { kind: "stale" | "invalid" };

/** Result of applying one idempotent, versioned plan mutation. */
export type LongMediaPlanMutationResult =
  | { kind: "accepted" | "replayed"; revision: number; complete: boolean }
  | { kind: "stale" | "conflict" | "invalid" };

/** Result of applying an expected-version segment lifecycle event. */
export type LongMediaSegmentEventResult =
  | { kind: "accepted"; status: LongMediaSegmentStatus; version: number }
  | { kind: "stale" | "invalid" };

/** One row of the job table. */
interface LongMediaJobRow {
  job_id: string;
  operation_id: string;
  source_index: number;
  request_digest: string;
  request_json: string;
  phase: string;
  version: number;
  deadline_at: number;
  terminal_intent: string | null;
  active_container: number;
}

/** One recoverable side effect still waiting to be performed. */
interface LongMediaEffectRow {
  revision: number;
  effect: string;
}

/** One persisted Container attempt. */
interface LongMediaAttemptRow {
  job_id: string;
  epoch: number;
  attempt_id: string;
  phase: string;
}

/** One unacknowledged action for a specific attempt. */
interface LongMediaAttemptEffectRow {
  epoch: number;
  attempt_id: string;
  effect: string;
}

/** A persisted authoritative probe report for one immutable job source. */
interface LongMediaProbeRow {
  job_id: string;
  epoch: number;
  attempt_id: string;
  report_json: string;
}

/** One durable plan mutation receipt. */
interface LongMediaPlanMutationRow {
  mutation_id: string;
  payload_digest: string;
  revision: number;
}

/** One persisted logical media leaf. */
interface LongMediaSegmentRow {
  segment_id: string;
  parent_id: string | null;
  media_input_id: string;
  descriptor_json: string;
  core_start_us: string;
  core_end_us: string;
  decode_start_us: string;
  decode_end_us: string;
  mode: string;
  candidate_id: string | null;
  grant_id: string | null;
  storage_key: string | null;
  status: string;
  version: number;
}

/** The job header statement every body starts from. */
const SELECT_JOB = "SELECT * FROM long_media_jobs WHERE job_id = ?";
/** The newest attempt of the job. */
const SELECT_LATEST_ATTEMPT = "SELECT * FROM long_media_attempts WHERE job_id = ? ORDER BY epoch DESC LIMIT 1";

/** The durable SQL facts of one long-media job. */
export class LongMediaJobStore {
  private readonly transactions: LongMediaTransactions;

  /** The job every statement names. */
  readonly jobId: string;

  /**
   * Bind a store to one job.
   * @param transactions - Runs the job's transaction bodies.
   * @param jobId - The job.
   */
  constructor(transactions: LongMediaTransactions, jobId: string) {
    this.transactions = transactions;
    this.jobId = jobId;
  }

  /**
   * Run one body as this job's transaction.
   * @param body - The body.
   * @returns What the body answers.
   * @throws {Error} Whatever the body throws, after the transaction rolled back.
   */
  private tx<T>(body: (tx: LongMediaTx) => Promise<T>): Promise<T> {
    return this.transactions.transaction(this.jobId, body);
  }

  /**
   * Read the job header inside a transaction.
   * @param tx - The transaction.
   * @returns The row, or undefined without a job.
   */
  private jobIn(tx: LongMediaTx): Promise<LongMediaJobRow | undefined> {
    return tx.one<LongMediaJobRow>(SELECT_JOB, this.jobId);
  }

  /**
   * Delete this job's pre-submit cancellation marker after its absolute deadline.
   * @returns Nothing after its tombstone row is removed.
   */
  async expirePreSubmitCancellation(): Promise<void> {
    await this.tx((tx) => tx.run("DELETE FROM long_media_cancelled_before_submit WHERE job_id = ?", this.jobId));
  }

  /**
   * What a completion message is computed from: the job's phase, whether its
   * container runs, and a fingerprint over everything the waiter acts on.
   * @returns The facts, or null without a job.
   */
  announcementFacts(): Promise<LongMediaFacts | null> {
    return this.tx((tx) => this.announcementFactsIn(tx));
  }

  /**
   * {@link LongMediaJobStore.announcementFacts} inside a transaction already
   * open, so a message can be computed and written with the state it reports.
   * @param tx - The job's transaction.
   * @returns The facts, or null without a job.
   */
  async announcementFactsIn(tx: LongMediaTx): Promise<LongMediaFacts | null> {
    const row = await this.jobIn(tx);
    if (row === undefined) return null;
    const state = stateOf(row);
    const delivered = await tx.one<{ waiter_json: string; retention_ms: number | null }>(
      "SELECT waiter_json, retention_ms FROM long_media_deliveries WHERE job_id = ?",
      row.job_id,
    );
    const segments = (await this.readSegmentsIn(tx)).map((segment) => `${segment.id}:${segment.status}`).sort();
    const attempt = await this.latestAttemptIn(tx);
    return {
      jobId: row.job_id,
      phase: state.phase,
      activeContainer: state.activeContainer,
      fingerprint: JSON.stringify([state.version, state.phase, state.activeContainer, segments, attempt?.attemptId ?? null, attempt?.phase ?? null]),
      delivery: delivered === undefined
        ? null
        : {
            waiter: JSON.parse(delivered.waiter_json) as LongMediaDelivery["waiter"],
            ...(delivered.retention_ms !== null && { retentionMs: delivered.retention_ms }),
          },
    };
  }

  /**
   * Create or replay a job whose identity is bound to its immutable digest,
   * and record where its completion messages go in the same transaction; a
   * replay under a new waiter (an Agent turn in a restarted process) points
   * them at the new one.
   * @param request - The validated job request.
   * @param delivery - The waiter and the retention.
   * @returns The durable job summary and whether this was a replay.
   * @throws {Error} When the stored request identity is corrupt.
   */
  async submit(request: LongMediaJobRequest, delivery: LongMediaDelivery): Promise<LongMediaJobSubmitResult> {
    const now = Date.now();
    const result = await this.tx(async (tx): Promise<{
      row: LongMediaJobRow | null;
      replayed: boolean;
      cancelled?: boolean;
      expired?: boolean;
    }> => {
      const held = await tx.one<LongMediaJobRow>(SELECT_JOB, request.jobId);
      let row: LongMediaJobRow;
      let replayed = false;
      if (held !== undefined) {
        if (held.request_digest !== request.requestDigest) return { row: null, replayed: false };
        row = held;
        replayed = true;
      } else {
        const cancelled = await tx.one(
          "SELECT job_id FROM long_media_cancelled_before_submit WHERE job_id = ?",
          request.jobId,
        );
        if (cancelled !== undefined) return { row: null, replayed: false, cancelled: true };
        if (request.deadlineAt <= now) return { row: null, replayed: false, expired: true };

        const state: LongMediaJobState = {
          phase: "accepted",
          version: 0,
          deadlineAt: request.deadlineAt,
          terminalIntent: null,
          activeContainer: false,
        };
        await tx.run(
          `INSERT INTO long_media_jobs (
          job_id, operation_id, source_index, request_digest, request_json,
          phase, version, deadline_at, terminal_intent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          request.jobId,
          request.operationId,
          request.sourceIndex,
          request.requestDigest,
          JSON.stringify(request),
          state.phase,
          state.version,
          state.deadlineAt,
          state.terminalIntent,
          now,
          now,
        );
        const created = await tx.one<LongMediaJobRow>(SELECT_JOB, request.jobId);
        if (created === undefined) throw new Error("The long-media job row was not written.");
        row = created;
      }
      await tx.run(
        `INSERT INTO long_media_deliveries (job_id, waiter_json, retention_ms) VALUES (?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET waiter_json = excluded.waiter_json, retention_ms = excluded.retention_ms`,
        request.jobId,
        JSON.stringify(delivery.waiter),
        delivery.retentionMs ?? null,
      );
      return { row, replayed };
    });

    if (result.row === null) {
      if (result.cancelled === true) return { kind: "cancelled" };
      return { kind: result.expired === true ? "expired" : "conflict" };
    }
    return { kind: result.replayed ? "replayed" : "accepted", snapshot: snapshotOf(result.row) };
  }

  /**
   * Cancel the job, or persist a tombstone so a late submit cannot start it.
   * @param now - The cancellation time in epoch milliseconds.
   * @param deadlineAt - Until when a late submit stays refused.
   * @returns The job transition or a before-submit cancellation marker.
   * @throws {Error} When the job disappears during the transition.
   */
  cancel(now: number, deadlineAt: number): Promise<LongMediaTransitionResult | LongMediaPreSubmitCancellation> {
    return this.tx(async (tx) => {
      const row = await this.jobIn(tx);
      if (row !== undefined) {
        const transition = await this.transitionIn(tx, { type: "cancel" }, now);
        if (transition === null) throw new Error("The long-media job disappeared during cancellation.");
        return transition;
      }
      if (deadlineAt > now) {
        await tx.run(
          "INSERT OR IGNORE INTO long_media_cancelled_before_submit (job_id, cancelled_at) VALUES (?, ?)",
          this.jobId,
          now,
        );
      }
      return { jobId: this.jobId, phase: "cancelled" as const, beforeSubmit: true as const };
    });
  }

  /**
   * Read the job summary.
   * @returns The durable summary or null if the job has not been submitted.
   * @throws {Error} When its stored state is invalid.
   */
  report(): Promise<LongMediaJobSnapshot | null> {
    return this.tx(async (tx) => {
      const row = await this.jobIn(tx);
      return row === undefined ? null : snapshotOf(row);
    });
  }

  /**
   * Read and verify the immutable request held by this job.
   * @returns The request, or null when no job exists.
   * @throws {Error} When its stored identity is corrupt.
   */
  request(): Promise<LongMediaJobRequest | null> {
    return this.tx(async (tx) => {
      const row = await this.jobIn(tx);
      if (row === undefined) return null;
      const request = readLongMediaJobRequest(JSON.parse(row.request_json) as unknown);
      if (request.jobId !== row.job_id || request.requestDigest !== row.request_digest) {
        throw new Error("The long media job durable identity is inconsistent");
      }
      return request;
    });
  }

  /**
   * Read and revalidate the accepted probe report for this job.
   * @returns The report, or null until a probe report has been persisted.
   * @throws {Error} When the persisted report does not match its source.
   */
  probeReport(): Promise<LongMediaProbeReport | null> {
    return this.tx(async (tx) => {
      const job = await this.jobIn(tx);
      if (job === undefined) return null;
      const row = await tx.one<LongMediaProbeRow>("SELECT * FROM long_media_probe_facts WHERE job_id = ?", job.job_id);
      if (row === undefined) return null;
      const report = readLongMediaProbeReport(JSON.parse(row.report_json) as unknown);
      const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
      if (report.sourceFingerprint !== request.source.sha256) {
        throw new Error("The persisted long media probe report does not match its source.");
      }
      return report;
    });
  }

  /**
   * Atomically persist the initial segment plan when it covers every measured input.
   * @param segments - The proposed plan.
   * @param expectedRevision - The manifest revision observed by the planner.
   * @returns The accepted revision or a stale/invalid result.
   */
  seedSegmentPlan(
    segments: readonly LongMediaSegmentPlan[],
    expectedRevision: number,
  ): Promise<LongMediaSegmentPlanResult> {
    return this.tx(async (tx): Promise<LongMediaSegmentPlanResult> => {
      const job = await this.jobIn(tx);
      const jobState = job === undefined ? null : stateOf(job);
      if (job === undefined || jobState?.phase !== "planning" || Date.now() >= jobState.deadlineAt) return { kind: "stale" };
      const prior = await tx.one<{ revision: number }>(
        "SELECT revision FROM long_media_segment_plans WHERE job_id = ?",
        job.job_id,
      );
      if (prior !== undefined) {
        const rows = await tx.all<LongMediaSegmentRow>(
          "SELECT * FROM long_media_segments WHERE job_id = ? ORDER BY media_input_id, core_start_us",
          job.job_id,
        );
        return sameSegmentPlan(rows, segments) ? { kind: "replayed", revision: prior.revision } : { kind: "stale" };
      }
      if (expectedRevision !== 0) return { kind: "stale" };
      const probe = await tx.one<LongMediaProbeRow>(
        "SELECT * FROM long_media_probe_facts WHERE job_id = ?",
        job.job_id,
      );
      if (probe === undefined) return { kind: "invalid" };
      const report = readLongMediaProbeReport(JSON.parse(probe.report_json) as unknown);
      const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
      if (!isCompleteLongMediaPlan(segments, report, request.limitsSnapshot.maxActiveLeaves)) return { kind: "invalid" };

      await tx.run("INSERT INTO long_media_segment_plans (job_id, revision) VALUES (?, 1)", job.job_id);
      for (const segment of segments) {
        await tx.run(
          `INSERT INTO long_media_segments (
            job_id, segment_id, media_input_id, descriptor_json, core_start_us, core_end_us,
            decode_start_us, decode_end_us, status, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', 0)`,
          job.job_id,
          segment.id,
          segment.mediaInputId,
          JSON.stringify(segment.descriptor),
          segment.core.startUs,
          segment.core.endUs,
          segment.decode.startUs,
          segment.decode.endUs,
        );
      }
      return { kind: "accepted", revision: 1 };
    });
  }

  /**
   * Apply one idempotent plan mutation for a single probed media input.
   * @param value - The untrusted plan mutation.
   * @returns The accepted revision, replay, or rejection.
   * @throws {Error} When durable probe facts are corrupt.
   */
  async applyLongMediaPlan(value: unknown): Promise<LongMediaPlanMutationResult> {
    const plan = readLongMediaPlanRequest(value);
    const planDigest = await digestPlanPayload(plan);
    const facts = await this.tx(async (tx) => {
      const job = await this.jobIn(tx);
      if (job === undefined) return null;
      const probe = await tx.one<LongMediaProbeRow>("SELECT * FROM long_media_probe_facts WHERE job_id = ?", job.job_id);
      return { job, probe };
    });
    if (facts === null) return { kind: "stale" };
    const { job, probe } = facts;
    if (probe === undefined) return { kind: "invalid" };
    const report = readLongMediaProbeReport(JSON.parse(probe.report_json) as unknown);
    const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
    const requiredInputsDigest = await computeLongMediaInputsDigest(
      request.source.sha256,
      request.profileVersion,
      report.mediaInputs,
    );
    if (plan.requiredMediaInputsDigest !== requiredInputsDigest ||
        JSON.stringify(plan.requiredMediaInputs) !== JSON.stringify(report.mediaInputs)) return { kind: "invalid" };

    return this.tx(async (tx): Promise<LongMediaPlanMutationResult> => {
      const currentJob = await tx.one<LongMediaJobRow>(SELECT_JOB, job.job_id);
      if (currentJob === undefined) return { kind: "stale" };
      const state = stateOf(currentJob);
      if (state.phase !== "planning" || Date.now() >= state.deadlineAt) return { kind: "stale" };
      const duplicate = await tx.one<LongMediaPlanMutationRow>(
        "SELECT * FROM long_media_plan_mutations WHERE job_id = ? AND mutation_id = ?",
        job.job_id, plan.mutationId,
      );
      if (duplicate !== undefined) {
        return duplicate.payload_digest === planDigest
          ? { kind: "replayed", revision: duplicate.revision, complete: await this.rootPlanCompleteIn(tx) }
          : { kind: "conflict" };
      }
      const manifest = await tx.one<{ revision: number; required_inputs_json: string; required_inputs_digest: string }>(
        "SELECT * FROM long_media_segment_plans WHERE job_id = ?", job.job_id,
      );
      const revision = manifest?.revision ?? 0;
      if (plan.expectedVersion !== revision) return { kind: "stale" };
      if (manifest !== undefined && (manifest.required_inputs_json !== JSON.stringify(plan.requiredMediaInputs) ||
          manifest.required_inputs_digest !== plan.requiredMediaInputsDigest)) return { kind: "conflict" };
      const input = report.mediaInputs.find((item) => item.mediaInputId === plan.mediaInputId);
      if (input === undefined) return { kind: "invalid" };
      const parent = plan.parentId === null ? undefined : await tx.one<LongMediaSegmentRow>(
        "SELECT * FROM long_media_segments WHERE job_id = ? AND segment_id = ?",
        job.job_id, plan.parentId,
      );
      if (plan.parentId !== null && (parent === undefined || parent.media_input_id !== plan.mediaInputId ||
          readLongMediaSegmentStatus(parent.status) !== "oversize")) return { kind: "conflict" };
      if (plan.parentId === null) {
        const existing = await tx.all<LongMediaSegmentRow>(
          "SELECT * FROM long_media_segments WHERE job_id = ? AND media_input_id = ?",
          job.job_id, plan.mediaInputId,
        );
        if (existing.length > 0) return { kind: "conflict" };
      }
      const intervals = [...plan.intervals].sort((left, right) => BigInt(left.core.startUs) < BigInt(right.core.startUs) ? -1 : 1);
      const targetRange = parent === undefined
        ? input.sourceRange
        : { startUs: parent.core_start_us, endUs: parent.core_end_us };
      if (!intervalsCoverRange(intervals, targetRange.startUs, targetRange.endUs)) return { kind: "invalid" };
      if (intervals.some((item) => BigInt(item.decode.startUs) < BigInt(input.sourceRange.startUs) ||
          BigInt(item.decode.endUs) > BigInt(input.sourceRange.endUs))) return { kind: "invalid" };
      const existingIds = new Set((await tx.all<LongMediaSegmentRow>(
        "SELECT * FROM long_media_segments WHERE job_id = ?", job.job_id,
      )).map((row) => row.segment_id));
      const existingPermits = await tx.all<{ candidate_id: string; grant_id: string; storage_key: string }>(
        "SELECT candidate_id, grant_id, storage_key FROM long_media_write_permits WHERE job_id = ?", job.job_id,
      );
      if (plan.intervals.some((item) => {
        const grant = plan.grants.find((candidate) => candidate.segmentId === item.id);
        return existingIds.has(item.id) || (item.mode === "prepare" && (grant === undefined || existingPermits.some((permit) =>
          permit.candidate_id === grant.candidateId || permit.grant_id === grant.grantId || permit.storage_key === grant.storageKey)));
      })) return { kind: "conflict" };
      const counted = await tx.one<{ count: number }>(
        "SELECT COUNT(*) AS count FROM long_media_segments WHERE job_id = ? AND status != 'superseded'", job.job_id,
      );
      const count = counted?.count ?? 0;
      if (count - (parent === undefined ? 0 : 1) + intervals.length > request.limitsSnapshot.maxActiveLeaves) return { kind: "invalid" };
      if (manifest === undefined) {
        await tx.run(
          "INSERT INTO long_media_segment_plans (job_id, revision, required_inputs_json, required_inputs_digest) VALUES (?, 0, ?, ?)",
          job.job_id, JSON.stringify(plan.requiredMediaInputs), plan.requiredMediaInputsDigest,
        );
      }
      if (parent !== undefined) {
        const superseded = transitionLongMediaSegment(readLongMediaSegmentStatus(parent.status), { type: "split" });
        if (superseded !== "superseded") return { kind: "conflict" };
        await tx.run(
          "UPDATE long_media_segments SET status = ?, version = version + 1 WHERE job_id = ? AND segment_id = ? AND version = ?",
          superseded, job.job_id, parent.segment_id, parent.version,
        );
      }
      for (const item of intervals) {
        const grant = plan.grants.find((candidate) => candidate.segmentId === item.id);
        if (item.mode === "prepare" && grant === undefined) return { kind: "invalid" };
        await tx.run(
          `INSERT INTO long_media_segments (
            job_id, segment_id, parent_id, media_input_id, descriptor_json, core_start_us, core_end_us,
            decode_start_us, decode_end_us, mode, candidate_id, grant_id, storage_key, status, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          job.job_id, item.id, plan.parentId, item.mediaInputId, JSON.stringify(item.descriptor), item.core.startUs,
          item.core.endUs, item.decode.startUs, item.decode.endUs, item.mode,
          grant?.candidateId ?? null, grant?.grantId ?? null, grant?.storageKey ?? null,
          item.mode === "adopt" ? "ready" : "planned", 0,
        );
        if (grant !== undefined) {
          await tx.run(
            "INSERT INTO long_media_write_permits (job_id, candidate_id, segment_id, grant_id, storage_key, status) VALUES (?, ?, ?, ?, ?, 'pending')",
            job.job_id, grant.candidateId, item.id, grant.grantId, grant.storageKey,
          );
        }
      }
      const nextRevision = revision + 1;
      await tx.run("UPDATE long_media_segment_plans SET revision = ? WHERE job_id = ?", nextRevision, job.job_id);
      await tx.run(
        "INSERT INTO long_media_plan_mutations (job_id, mutation_id, payload_digest, revision) VALUES (?, ?, ?, ?)",
        job.job_id, plan.mutationId, planDigest, nextRevision,
      );
      return { kind: "accepted", revision: nextRevision, complete: await this.rootPlanCompleteIn(tx) };
    });
  }

  /**
   * Check whether every frozen input has contiguous root coverage.
   * @param tx - The transaction.
   * @returns Whether all required input ranges have planned leaves.
   */
  private async rootPlanCompleteIn(tx: LongMediaTx): Promise<boolean> {
    const manifest = await tx.one<{ required_inputs_json: string }>(
      "SELECT required_inputs_json FROM long_media_segment_plans WHERE job_id = ?", this.jobId,
    );
    if (manifest === undefined) return false;
    const requiredInputs = JSON.parse(manifest.required_inputs_json) as LongMediaPlanRequest["requiredMediaInputs"];
    for (const input of requiredInputs) {
      const rows = await tx.all<LongMediaSegmentRow>(
        "SELECT * FROM long_media_segments WHERE job_id = ? AND media_input_id = ? AND status != 'superseded' ORDER BY core_start_us",
        this.jobId, input.mediaInputId,
      );
      if (!intervalsCoverRange(rows.map((row) => ({ core: { startUs: row.core_start_us, endUs: row.core_end_us } })),
        input.sourceRange.startUs, input.sourceRange.endUs)) return false;
    }
    return true;
  }

  /**
   * Read planned leaves in stable source order.
   * @returns The plan with current states.
   */
  readSegments(): Promise<LongMediaSegmentSnapshot[]> {
    return this.tx((tx) => this.readSegmentsIn(tx));
  }

  /**
   * Read planned leaves in stable source order, inside a transaction.
   * @param tx - The transaction.
   * @returns The plan with current states.
   */
  private async readSegmentsIn(tx: LongMediaTx): Promise<LongMediaSegmentSnapshot[]> {
    const job = await tx.one<{ job_id: string }>("SELECT job_id FROM long_media_jobs WHERE job_id = ?", this.jobId);
    if (job === undefined) return [];
    const rows = await tx.all<LongMediaSegmentRow>(
      "SELECT * FROM long_media_segments WHERE job_id = ? ORDER BY media_input_id, core_start_us",
      job.job_id,
    );
    const measurements = await tx.all<{ segment_id: string; sha256: string; size_bytes: number; content_type: string }>(
      "SELECT segment_id, sha256, size_bytes, content_type FROM long_media_segment_measurements WHERE job_id = ?",
      job.job_id,
    );
    const bySegment = new Map(measurements.map((row) => [row.segment_id, row]));
    return rows.map((row) => {
      const measured = bySegment.get(row.segment_id);
      return ({
        id: row.segment_id,
        mediaInputId: row.media_input_id,
        descriptor: JSON.parse(row.descriptor_json) as Record<string, unknown>,
        core: { startUs: row.core_start_us, endUs: row.core_end_us },
        decode: { startUs: row.decode_start_us, endUs: row.decode_end_us },
        grantId: row.grant_id,
        storageKey: row.storage_key,
        measured: measured === undefined ? null : {
          sha256: measured.sha256,
          sizeBytes: measured.size_bytes,
          contentType: measured.content_type,
        },
        status: readLongMediaSegmentStatus(row.status),
        version: row.version,
      });
    });
  }

  /**
   * Move grant-backed planned or paused segments into encoding up to the
   * frozen limit, as one transaction so concurrent callers never exceed it.
   * @param maxConcurrentSegments - The frozen encoder concurrency ceiling.
   * @param onMarked - Runs inside the same transaction once segments are marked, with them and the time (a platform that tracks container attempts itself registers them there; Cloudflare passes none).
   * @returns The segments whose output requests may be sent to the Container.
   */
  markPlannedSegmentsEncoding(
    maxConcurrentSegments: number,
    onMarked?: (tx: LongMediaTx, marked: LongMediaSegmentSnapshot[], now: number) => Promise<void>,
  ): Promise<LongMediaSegmentSnapshot[]> {
    return this.tx((tx) => this.markPlannedSegmentsEncodingIn(tx, maxConcurrentSegments, onMarked));
  }

  /**
   * Mark segments encoding inside the caller's transaction (`markPlannedSegmentsEncoding`).
   * @param tx - The transaction.
   * @param maxConcurrentSegments - The frozen encoder concurrency ceiling.
   * @param onMarked - Runs once segments are marked, with them and the time.
   * @returns The segments marked.
   */
  private async markPlannedSegmentsEncodingIn(
    tx: LongMediaTx,
    maxConcurrentSegments: number,
    onMarked?: (tx: LongMediaTx, marked: LongMediaSegmentSnapshot[], now: number) => Promise<void>,
  ): Promise<LongMediaSegmentSnapshot[]> {
    const started: LongMediaSegmentSnapshot[] = [];
    const activeCount = (await this.readSegmentsIn(tx)).filter((segment) => segment.status === "encoding").length;
    let available = Math.max(0, maxConcurrentSegments - activeCount);
    if (available === 0) return started;
    for (const segment of await this.readSegmentsIn(tx)) {
      if (available === 0) break;
      if (segment.storageKey === null || (segment.status !== "planned" && segment.status !== "paused")) continue;
      let current = segment;
      if (current.status === "paused") {
        const resumed = await this.applySegmentEventIn(tx, current.id, current.version, { type: "resume", checkpoint: "planned" });
        if (resumed.kind !== "accepted") continue;
        current = (await this.readSegmentsIn(tx)).find((item) => item.id === segment.id) ?? current;
      }
      if (current.status !== "planned") continue;
      const result = await this.applySegmentEventIn(tx, current.id, current.version, { type: "run" });
      if (result.kind !== "accepted") continue;
      const encoding = (await this.readSegmentsIn(tx)).find((item) => item.id === segment.id);
      if (encoding !== undefined && encoding.status === "encoding") {
        started.push(encoding);
        available -= 1;
      }
    }
    if (onMarked !== undefined && started.length > 0) await onMarked(tx, started, Date.now());
    return started;
  }

  /**
   * Read a pending exact-key write authorization for one running segment.
   * @param storageKey - The candidate output key named by the Container.
   * @returns Its current write permit, or null when the key is not authorized.
   * @throws {Error} When the persisted segment has an invalid media kind.
   */
  segmentWritePermit(storageKey: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.tx(async (tx) => {
      const job = await this.jobIn(tx);
      if (job === undefined) return null;
      const state = stateOf(job);
      if ((state.phase !== "planning" && state.phase !== "running") || Date.now() >= state.deadlineAt) return null;
      const row = await tx.one<LongMediaSegmentRow>(
        `SELECT segment.* FROM long_media_segments AS segment
         JOIN long_media_write_permits AS permit
           ON permit.job_id = segment.job_id AND permit.segment_id = segment.segment_id
         WHERE segment.job_id = ? AND segment.storage_key = ?
           AND segment.status = 'encoding' AND permit.status = 'pending'`,
        job.job_id,
        storageKey,
      );
      if (row === undefined) return null;
      const descriptor = JSON.parse(row.descriptor_json) as Record<string, unknown>;
      if (descriptor.mediaKind !== "audio" && descriptor.mediaKind !== "video") {
        throw new Error("The persisted long media segment has an invalid media kind");
      }
      const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
      return {
        segmentId: row.segment_id,
        storageKey: row.storage_key ?? storageKey,
        expectedVersion: row.version,
        maxBytes: request.limitsSnapshot.maxSegmentBytes,
        mediaKind: descriptor.mediaKind,
      };
    });
  }

  /**
   * Atomically claim one pending output permit so concurrent PUTs cannot race on its key.
   * @param storageKey - The exact authorized output key.
   * @returns The grant only to the caller that changed it from pending to writing.
   * @throws {Error} When the persisted segment has an invalid media kind.
   */
  claimSegmentWritePermit(storageKey: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.tx(async (tx) => {
      const job = await this.jobIn(tx);
      if (job === undefined) return null;
      const state = stateOf(job);
      if ((state.phase !== "planning" && state.phase !== "running") || Date.now() >= state.deadlineAt) return null;
      const row = await tx.one<LongMediaSegmentRow>(
        `SELECT segment.* FROM long_media_segments AS segment
         JOIN long_media_write_permits AS permit
           ON permit.job_id = segment.job_id AND permit.segment_id = segment.segment_id
         WHERE segment.job_id = ? AND segment.storage_key = ?
           AND segment.status = 'encoding' AND permit.status = 'pending'`,
        job.job_id, storageKey,
      );
      if (row === undefined || row.storage_key === null) return null;
      const descriptor = JSON.parse(row.descriptor_json) as Record<string, unknown>;
      if (descriptor.mediaKind !== "audio" && descriptor.mediaKind !== "video") {
        throw new Error("The persisted long media segment has an invalid media kind");
      }
      const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
      const changed = await tx.run(
        `UPDATE long_media_write_permits SET status = 'writing'
         WHERE job_id = ? AND segment_id = ? AND status = 'pending'`,
        job.job_id, row.segment_id,
      );
      return changed === 1 ? {
        segmentId: row.segment_id,
        storageKey: row.storage_key,
        expectedVersion: row.version,
        maxBytes: request.limitsSnapshot.maxSegmentBytes,
        mediaKind: descriptor.mediaKind,
      } : null;
    });
  }

  /**
   * Reclaim one interrupted segment's output authority for durable-state inspection.
   * @param segmentId - The encoding segment identity.
   * @returns Its exact permit when the live job still owns the segment.
   * @throws {Error} When persisted job or segment data is invalid.
   */
  prepareSegmentWriteRecovery(segmentId: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.tx(async (tx) => {
      const job = await this.jobIn(tx);
      const row = await tx.one<LongMediaSegmentRow>(
        "SELECT * FROM long_media_segments WHERE job_id = ? AND segment_id = ? AND status = 'encoding'",
        this.jobId,
        segmentId,
      );
      if (job === undefined || row === undefined || row.storage_key === null) return null;
      const state = stateOf(job);
      if ((state.phase !== "planning" && state.phase !== "running") || state.terminalIntent !== null) return null;
      const descriptor = JSON.parse(row.descriptor_json) as Record<string, unknown>;
      if (descriptor.mediaKind !== "audio" && descriptor.mediaKind !== "video") {
        throw new Error("The persisted long media segment has an invalid media kind");
      }
      const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
      const changed = await tx.run(
        `UPDATE long_media_write_permits SET status = 'writing'
         WHERE job_id = ? AND segment_id = ? AND status IN ('pending', 'writing')`,
        job.job_id,
        segmentId,
      );
      if (changed !== 1) return null;
      return {
        segmentId,
        storageKey: row.storage_key,
        expectedVersion: row.version,
        maxBytes: request.limitsSnapshot.maxSegmentBytes,
        mediaKind: descriptor.mediaKind,
      };
    });
  }

  /**
   * Compare-and-set one segment event in a transaction.
   * @param segmentId - The durable segment identity.
   * @param expectedVersion - The version the caller observed.
   * @param event - The lifecycle event.
   * @returns The committed state or a stale/invalid result.
   */
  applySegmentEvent(
    segmentId: string,
    expectedVersion: number,
    event: LongMediaSegmentEvent,
  ): Promise<LongMediaSegmentEventResult> {
    return this.tx((tx) => this.applySegmentEventIn(tx, segmentId, expectedVersion, event));
  }

  /**
   * Compare-and-set one segment event inside the caller's transaction.
   * @param tx - The transaction.
   * @param segmentId - The durable segment identity.
   * @param expectedVersion - The version the caller observed.
   * @param event - The lifecycle event.
   * @returns The committed state or a stale/invalid result.
   */
  private async applySegmentEventIn(
    tx: LongMediaTx,
    segmentId: string,
    expectedVersion: number,
    event: LongMediaSegmentEvent,
  ): Promise<LongMediaSegmentEventResult> {
    const job = await this.jobIn(tx);
    const row = await tx.one<LongMediaSegmentRow>(
      "SELECT * FROM long_media_segments WHERE job_id = ? AND segment_id = ?",
      this.jobId,
      segmentId,
    );
    if (job === undefined || row === undefined || row.version !== expectedVersion) return { kind: "stale" };
    const jobState = stateOf(job);
    if ((jobState.phase !== "planning" && jobState.phase !== "running") || Date.now() >= jobState.deadlineAt) {
      return { kind: "stale" };
    }
    const current = readLongMediaSegmentStatus(row.status);
    if (event.type === "measured") {
      const permit = await tx.one<{ status: string }>(
        "SELECT status FROM long_media_write_permits WHERE job_id = ? AND segment_id = ?",
        job.job_id,
        segmentId,
      );
      if (permit?.status !== "writing") return { kind: "invalid" };
    }
    if (event.type === "measured" && (!/^[a-f0-9]{64}$/u.test(event.measured.sha256) ||
        !Number.isSafeInteger(event.measured.sizeBytes) || event.measured.sizeBytes < 1 ||
        !/^(audio|video)\/[a-z0-9.+-]+$/u.test(event.measured.contentType))) return { kind: "invalid" };
    const next = transitionLongMediaSegment(current, event);
    if (next === current) return { kind: "invalid" };
    await tx.run(
      "UPDATE long_media_segments SET status = ?, version = version + 1 WHERE job_id = ? AND segment_id = ? AND version = ?",
      next,
      job.job_id,
      segmentId,
      expectedVersion,
    );
    if (event.type === "measured") {
      await tx.run(
        `INSERT INTO long_media_segment_measurements (job_id, segment_id, sha256, size_bytes, content_type)
           VALUES (?, ?, ?, ?, ?)`,
        job.job_id, segmentId, event.measured.sha256, event.measured.sizeBytes, event.measured.contentType,
      );
      await tx.run(
        "UPDATE long_media_write_permits SET status = 'written' WHERE job_id = ? AND segment_id = ? AND status = 'writing'",
        job.job_id,
        segmentId,
      );
    }
    if (event.type === "transient") {
      await tx.run(
        `UPDATE long_media_write_permits SET status = 'pending'
           WHERE job_id = ? AND segment_id = ? AND status = 'writing'`,
        job.job_id,
        segmentId,
      );
    }
    return { kind: "accepted", status: next, version: expectedVersion + 1 };
  }

  /**
   * Apply a callback to one segment at its current persisted revision, read
   * and written in one transaction.
   * @param segmentId - The durable segment identity.
   * @param event - The lifecycle event.
   * @returns The committed state or stale/invalid result.
   */
  applyCurrentSegmentEvent(segmentId: string, event: LongMediaSegmentEvent): Promise<LongMediaSegmentEventResult> {
    return this.tx(async (tx) => {
      const segment = (await this.readSegmentsIn(tx)).find((item) => item.id === segmentId);
      return segment === undefined
        ? { kind: "stale" as const }
        : this.applySegmentEventIn(tx, segmentId, segment.version, event);
    });
  }

  /**
   * Apply one event and atomically record its requested external effects.
   * @param event - The lifecycle event.
   * @param now - The event's epoch milliseconds.
   * @returns The committed state and effects, or null when no job exists.
   * @throws {RangeError} When the lifecycle revision cannot advance safely.
   */
  transition(event: LongMediaJobEvent, now: number): Promise<LongMediaTransitionResult | null> {
    return this.tx((tx) => this.transitionIn(tx, event, now));
  }

  /**
   * Apply one lifecycle event inside the caller's transaction.
   * @param tx - The transaction.
   * @param event - The lifecycle event.
   * @param now - The event's epoch milliseconds.
   * @returns The committed state and effects, or null when no job exists.
   * @throws {RangeError} When the lifecycle revision cannot advance safely.
   */
  private async transitionIn(tx: LongMediaTx, event: LongMediaJobEvent, now: number): Promise<LongMediaTransitionResult | null> {
    const row = await this.jobIn(tx);
    if (row === undefined) return null;
    const current = stateOf(row);
    let validatedEvent = event;
    if (event.type === "planAck") {
      const plan = await tx.one<{ revision: number }>(
        "SELECT revision FROM long_media_segment_plans WHERE job_id = ?",
        row.job_id,
      );
      if (plan === undefined || !(await this.rootPlanCompleteIn(tx))) return null;
      const runnable = await tx.one<{ count: number }>(
        `SELECT COUNT(*) AS count FROM long_media_segments
           WHERE job_id = ? AND status IN ('planned', 'encoding', 'oversize', 'stored', 'paused')`,
        row.job_id,
      );
      if ((runnable?.count ?? 0) === 0) return null;
      validatedEvent = { type: "planAck", hasRunnableSegments: true };
    }
    const next = transitionLongMediaJob(current, validatedEvent, now);
    await persistLifecycle(tx, row, next, now);
    return lifecycleResult(row, next);
  }

  /**
   * Read all unacknowledged external effects for this job.
   * @returns Pending effects in insertion order.
   * @throws {Error} When a persisted effect name is invalid.
   */
  async pendingEffects(): Promise<LongMediaJobEffect[]> {
    return (await this.pendingEffectRecords()).map((record) => record.effect);
  }

  /**
   * Read pending lifecycle effects with their durable revisions.
   * @returns Pending effects in revision order.
   * @throws {Error} When a persisted effect name is invalid.
   */
  pendingEffectRecords(): Promise<LongMediaJobEffectRecord[]> {
    return this.tx(async (tx) => {
      const rows = await tx.all<LongMediaEffectRow>(
        "SELECT revision, effect FROM long_media_effects WHERE job_id = ? AND status = 'pending' ORDER BY revision, effect",
        this.jobId,
      );
      return rows.map((row) => ({ revision: row.revision, effect: readEffect(row.effect) }));
    });
  }

  /**
   * Acknowledge one lifecycle side effect after the platform action completes.
   * @param revision - The exact job revision that emitted the effect.
   * @param effect - The action that completed.
   * @returns Whether a pending effect was acknowledged.
   */
  acknowledgeEffect(revision: number, effect: LongMediaJobEffect): Promise<boolean> {
    return this.tx(async (tx) => {
      const changed = await tx.run(
        "UPDATE long_media_effects SET status = 'done' WHERE job_id = ? AND revision = ? AND effect = ? AND status = 'pending'",
        this.jobId,
        revision,
        effect,
      );
      return changed > 0;
    });
  }

  /**
   * Persist a new attempt and its start effect before Container startup.
   * @param attemptId - Stable id allocated for this attempt.
   * @param now - The allocation time in epoch milliseconds.
   * @returns The new attempt or null when the job is stopped, expired, or busy.
   */
  startAttempt(attemptId: string, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    return this.tx((tx) => this.startAttemptIn(tx, attemptId, now));
  }

  /**
   * Start a new attempt inside the caller's transaction (`startAttempt`).
   * @param tx - The transaction.
   * @param attemptId - The new attempt's identity.
   * @param now - The start time in epoch milliseconds.
   * @returns The started attempt and its effects, or null when the job cannot run or an attempt is live.
   */
  private async startAttemptIn(tx: LongMediaTx, attemptId: string, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    const job = await this.jobIn(tx);
    if (job === undefined || !jobCanRun(job, now)) return null;
    const held = await tx.one<LongMediaAttemptRow>(SELECT_LATEST_ATTEMPT, this.jobId);
    if (held !== undefined && !isAttemptTerminal(readAttemptPhase(held.phase))) return null;
    const epoch = (held?.epoch ?? 0) + 1;
    const queued: LongMediaAttemptState = { attemptId, epoch, phase: "queued" };
    const transition = transitionLongMediaAttempt(queued, { type: "start" });
    await tx.run(
      "INSERT INTO long_media_attempts (job_id, epoch, attempt_id, phase, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      job.job_id,
      epoch,
      attemptId,
      transition.state.phase,
      now,
      now,
    );
    for (const effect of transition.effects) {
      await tx.run(
        "INSERT INTO long_media_attempt_effects (job_id, epoch, attempt_id, effect, status) VALUES (?, ?, ?, ?, 'pending')",
        job.job_id,
        epoch,
        attemptId,
        effect,
      );
    }
    return transition;
  }

  /**
   * Apply a fenced event to the newest attempt and persist its effects.
   * @param event - The incoming attempt event.
   * @param now - The event time in epoch milliseconds.
   * @returns The committed attempt and effects, or null when no attempt exists.
   */
  applyAttemptEvent(event: LongMediaAttemptEvent, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    return this.tx((tx) => applyAttemptEventIn(tx, this.jobId, event, now));
  }

  /**
   * Read pending start and destroy actions with their fencing identity.
   * @returns Pending actions in attempt order.
   * @throws {Error} When a persisted action name is invalid.
   */
  pendingAttemptEffects(): Promise<LongMediaAttemptEffectRecord[]> {
    return this.tx(async (tx) => {
      const rows = await tx.all<LongMediaAttemptEffectRow>(
        "SELECT epoch, attempt_id, effect FROM long_media_attempt_effects WHERE job_id = ? AND status = 'pending' ORDER BY epoch, effect",
        this.jobId,
      );
      return rows.map((row) => ({ epoch: row.epoch, attemptId: row.attempt_id, effect: readAttemptEffect(row.effect) }));
    });
  }

  /**
   * Acknowledge one platform action for its exact attempt fence.
   * @param epoch - The attempt epoch.
   * @param attemptId - The attempt identity.
   * @param effect - The action that completed.
   * @returns Whether a pending effect was acknowledged.
   */
  acknowledgeAttemptEffect(epoch: number, attemptId: string, effect: LongMediaAttemptEffect): Promise<boolean> {
    return this.tx(async (tx) => {
      const changed = await tx.run(
        "UPDATE long_media_attempt_effects SET status = 'done' WHERE job_id = ? AND epoch = ? AND attempt_id = ? AND effect = ? AND status = 'pending'",
        this.jobId,
        epoch,
        attemptId,
        effect,
      );
      return changed > 0;
    });
  }

  /**
   * Release the job's container after the platform stopped it, in one
   * transaction: the newest attempt is stopped and gone with its destroy
   * acknowledged, the job's pending stop effects are acknowledged, and the job
   * reads stopped. One commit writes one completion message about the final
   * state, and no request lands between the steps.
   * @param now - The stop time in epoch milliseconds.
   * @returns Nothing.
   */
  releaseStoppedContainer(now: number): Promise<void> {
    return this.tx((tx) => this.releaseStoppedContainerIn(tx, now));
  }

  /**
   * Release the job's container inside the caller's transaction (`releaseStoppedContainer`).
   * @param tx - The transaction.
   * @param now - The stop time in epoch milliseconds.
   * @returns Nothing.
   */
  private async releaseStoppedContainerIn(tx: LongMediaTx, now: number): Promise<void> {
    const attempt = await this.latestAttemptIn(tx);
    if (attempt !== null) {
      await applyAttemptEventIn(tx, this.jobId, { type: "stop" }, now);
      await applyAttemptEventIn(tx, this.jobId, { type: "gone", attemptId: attempt.attemptId, epoch: attempt.epoch }, now);
      await tx.run(
        "UPDATE long_media_attempt_effects SET status = 'done' WHERE job_id = ? AND epoch = ? AND attempt_id = ? AND effect = 'destroy' AND status = 'pending'",
        this.jobId,
        attempt.epoch,
        attempt.attemptId,
      );
    }
    await tx.run(
      "UPDATE long_media_effects SET status = 'done' WHERE job_id = ? AND status = 'pending' AND effect IN ('stopContainer', 'checkContainerStopped')",
      this.jobId,
    );
    await this.transitionIn(tx, { type: "stopped" }, now);
  }

  /**
   * Run several steps of this job as one transaction: the store's own steps,
   * handed over that transaction, so what one step read stands for the next.
   * @param body - The steps.
   * @returns What the body answers.
   * @throws {Error} Whatever the body throws, after the transaction rolled back.
   */
  within<T>(body: (steps: LongMediaJobSteps) => Promise<T>): Promise<T> {
    return this.tx((tx) =>
      body({
        tx,
        report: async () => {
          const row = await this.jobIn(tx);
          return row === undefined ? null : snapshotOf(row);
        },
        readSegments: () => this.readSegmentsIn(tx),
        applySegmentEvent: (segmentId, expectedVersion, event) => this.applySegmentEventIn(tx, segmentId, expectedVersion, event),
        latestAttempt: () => this.latestAttemptIn(tx),
        startAttempt: (attemptId, now) => this.startAttemptIn(tx, attemptId, now),
        markPlannedSegmentsEncoding: (limit, onMarked) => this.markPlannedSegmentsEncodingIn(tx, limit, onMarked),
        applyAttemptEvent: (event, now) => applyAttemptEventIn(tx, this.jobId, event, now),
        transition: (event, now) => this.transitionIn(tx, event, now),
        releaseStoppedContainer: (now) => this.releaseStoppedContainerIn(tx, now),
      }),
    );
  }

  /**
   * Apply `stop` to the job's newest attempt in one transaction, only while
   * it is still the attempt the stop was decided for: a stop names no
   * attempt, so a newer one started meanwhile is left running.
   * @param attemptId - The attempt the stop was decided for.
   * @param now - The event time in epoch milliseconds.
   * @returns Whether the stop was applied.
   */
  stopAttempt(attemptId: string, now: number): Promise<boolean> {
    return this.tx(async (tx) => {
      if ((await this.latestAttemptIn(tx))?.attemptId !== attemptId) return false;
      await applyAttemptEventIn(tx, this.jobId, { type: "stop" }, now);
      return true;
    });
  }

  /**
   * Read the newest attempt so a platform stop can close its fence.
   * @returns The attempt, or null when the job has never started a Container.
   */
  latestAttempt(): Promise<LongMediaAttemptState | null> {
    return this.tx((tx) => this.latestAttemptIn(tx));
  }

  /**
   * Read the newest attempt inside a transaction.
   * @param tx - The transaction.
   * @returns The attempt, or null when the job has never started a Container.
   */
  private async latestAttemptIn(tx: LongMediaTx): Promise<LongMediaAttemptState | null> {
    const row = await tx.one<LongMediaAttemptRow>(SELECT_LATEST_ATTEMPT, this.jobId);
    return row === undefined ? null : attemptStateOf(row);
  }

  /**
   * Validate and atomically accept current-attempt source probe facts.
   * @param attemptId - The producing attempt identity.
   * @param epoch - The producing attempt epoch.
   * @param value - The untrusted container report.
   * @param now - The event time in epoch milliseconds.
   * @returns The accepted report and lifecycle transition or a fenced rejection.
   * @throws {Error} When the report or persisted source identity is malformed.
   */
  applyProbeReport(attemptId: string, epoch: number, value: unknown, now: number): Promise<LongMediaProbeApplyResult> {
    const report = readLongMediaProbeReport(value);
    const reportJson = JSON.stringify(report);
    return this.tx(async (tx): Promise<LongMediaProbeApplyResult> => {
      const job = await this.jobIn(tx);
      const attempt = await tx.one<LongMediaAttemptRow>(SELECT_LATEST_ATTEMPT, this.jobId);
      if (job === undefined || attempt === undefined || attempt.attempt_id !== attemptId || attempt.epoch !== epoch ||
          readAttemptPhase(attempt.phase) !== "running") return { kind: "stale" };

      const request = readLongMediaJobRequest(JSON.parse(job.request_json) as unknown);
      if (report.sourceFingerprint.toLowerCase() !== request.source.sha256.toLowerCase()) return { kind: "conflict" };
      const held = await tx.one<LongMediaProbeRow>(
        "SELECT * FROM long_media_probe_facts WHERE job_id = ?",
        job.job_id,
      );
      if (held !== undefined) {
        return held.epoch === epoch && held.attempt_id === attemptId && held.report_json === reportJson
          ? { kind: "replayed", report, lifecycle: currentLifecycle(job) }
          : { kind: "conflict" };
      }

      const current = stateOf(job);
      const transition = transitionLongMediaJob(current, { type: "probeOk" }, now);
      if (current.phase !== "probing" || transition.state.phase !== "planning" || transition.state.version === current.version) {
        return { kind: "not-probing" };
      }
      await tx.run(
        "INSERT INTO long_media_probe_facts (job_id, epoch, attempt_id, report_json, created_at) VALUES (?, ?, ?, ?, ?)",
        job.job_id,
        epoch,
        attemptId,
        reportJson,
        now,
      );
      await persistLifecycle(tx, job, transition, now);
      return {
        kind: "accepted",
        report,
        lifecycle: lifecycleResult(job, transition),
      };
    });
  }

  /**
   * Atomically fence a probe failure, terminate its job and request shutdown.
   * @param attemptId - The producing attempt identity.
   * @param epoch - The attempt epoch.
   * @param now - The event time in epoch milliseconds.
   * @returns The fenced failure result.
   */
  applyProbeFailure(attemptId: string, epoch: number, now: number): Promise<LongMediaProbeFailureApplyResult> {
    return this.tx(async (tx): Promise<LongMediaProbeFailureApplyResult> => {
      const job = await this.jobIn(tx);
      const attempt = await tx.one<LongMediaAttemptRow>(SELECT_LATEST_ATTEMPT, this.jobId);
      if (job === undefined || attempt === undefined || attempt.attempt_id !== attemptId || attempt.epoch !== epoch ||
          readAttemptPhase(attempt.phase) !== "running") return { kind: "stale" };
      const current = stateOf(job);
      if (current.phase !== "probing") return { kind: "not-probing" };

      const attemptTransition = transitionLongMediaAttempt(attemptStateOf(attempt), { type: "failure", attemptId, epoch });
      if (attemptTransition.state.phase !== attempt.phase) {
        await tx.run(
          "UPDATE long_media_attempts SET phase = ?, updated_at = ? WHERE job_id = ? AND epoch = ? AND attempt_id = ?",
          attemptTransition.state.phase,
          now,
          job.job_id,
          epoch,
          attemptId,
        );
      }
      for (const effect of attemptTransition.effects) {
        await tx.run(
          "INSERT OR IGNORE INTO long_media_attempt_effects (job_id, epoch, attempt_id, effect, status) VALUES (?, ?, ?, ?, 'pending')",
          job.job_id,
          epoch,
          attemptId,
          effect,
        );
      }

      const lifecycle = transitionLongMediaJob(current, { type: "fatal" }, now);
      await persistLifecycle(tx, job, lifecycle, now);
      return { kind: "accepted", lifecycle: lifecycleResult(job, lifecycle) };
    });
  }
}

/**
 * Validate whether the parent job can create or restart an attempt.
 * @param row - The persisted job header.
 * @param now - The current time.
 * @returns Whether media work remains authorized.
 */
function jobCanRun(row: LongMediaJobRow, now: number): boolean {
  return now < row.deadline_at && row.terminal_intent === null && !["stopping", "done", "failed", "cancelled", "expired"].includes(row.phase);
}

/**
 * Read the typed state for a persisted attempt.
 * @param row - The persisted attempt row.
 * @returns The validated state.
 * @throws {Error} When the phase is invalid.
 */
function attemptStateOf(row: LongMediaAttemptRow): LongMediaAttemptState {
  return { attemptId: row.attempt_id, epoch: row.epoch, phase: readAttemptPhase(row.phase) };
}

/**
 * Validate a persisted attempt phase.
 * @param value - The SQL value.
 * @returns A known phase.
 * @throws {Error} When the phase is unknown.
 */
function readAttemptPhase(value: string): LongMediaAttemptState["phase"] {
  const phases: readonly LongMediaAttemptState["phase"][] = ["queued", "starting", "running", "stopping", "stopped", "lost"];
  if (!phases.includes(value as LongMediaAttemptState["phase"])) throw new Error("The long media attempt phase is invalid");
  return value as LongMediaAttemptState["phase"];
}

/**
 * Tell whether an attempt has no active Container process.
 * @param phase - The attempt phase.
 * @returns Whether another epoch may be allocated.
 */
function isAttemptTerminal(phase: LongMediaAttemptState["phase"]): boolean {
  return phase === "stopped" || phase === "lost";
}

/**
 * Validate a persisted Container action.
 * @param value - The SQL value.
 * @returns A known action.
 * @throws {Error} When the action is unknown.
 */
function readAttemptEffect(value: string): LongMediaAttemptEffect {
  if (value === "start" || value === "destroy") return value;
  throw new Error("The long media attempt effect is invalid");
}

/**
 * Validate a persisted effect name.
 * @param value - The SQL value.
 * @returns A known long media effect.
 * @throws {Error} When the effect name is unknown.
 */
function readEffect(value: string): LongMediaJobEffect {
  const effects: readonly LongMediaJobEffect[] = [
    "startProbe", "startMediaAttempt", "stopContainer", "checkContainerStopped", "revokePermits", "cancelDeadline",
  ];
  if (!effects.includes(value as LongMediaJobEffect)) throw new Error("The long media effect is invalid");
  return value as LongMediaJobEffect;
}

/**
 * Persist one lifecycle reducer result and its retryable effects.
 * @param tx - The transaction.
 * @param row - The previous job row.
 * @param transition - The computed lifecycle transition.
 * @param now - The update time in epoch milliseconds.
 * @returns Nothing.
 */
async function persistLifecycle(
  tx: LongMediaTx,
  row: LongMediaJobRow,
  transition: ReturnType<typeof transitionLongMediaJob>,
  now: number,
): Promise<void> {
  if (transition.state.version !== row.version) {
    await tx.run(
      "UPDATE long_media_jobs SET phase = ?, version = ?, terminal_intent = ?, active_container = ?, updated_at = ? WHERE job_id = ?",
      transition.state.phase,
      transition.state.version,
      transition.state.terminalIntent,
      transition.state.activeContainer ? 1 : 0,
      now,
      row.job_id,
    );
  }
  for (const effect of transition.effects) {
    await tx.run(
      "INSERT OR IGNORE INTO long_media_effects (job_id, revision, effect, status) VALUES (?, ?, ?, 'pending')",
      row.job_id,
      transition.state.version,
      effect,
    );
  }
  // The attempt stops in the same commit as the decision to stop its
  // container: a completion message can bring the next run before the
  // platform reports the stop, and that run must see a dying container.
  if (transition.effects.includes("stopContainer")) await applyAttemptEventIn(tx, row.job_id, { type: "stop" }, now);
}

/**
 * Apply a fenced event to the newest attempt and persist its effects, inside
 * the caller's transaction.
 * @param tx - The transaction.
 * @param jobId - The job.
 * @param event - The incoming attempt event.
 * @param now - The event time in epoch milliseconds.
 * @returns The committed attempt and effects, or null when no attempt exists.
 */
async function applyAttemptEventIn(
  tx: LongMediaTx,
  jobId: string,
  event: LongMediaAttemptEvent,
  now: number,
): Promise<LongMediaAttemptTransitionResult | null> {
  const job = await tx.one<LongMediaJobRow>(SELECT_JOB, jobId);
  const row = await tx.one<LongMediaAttemptRow>(SELECT_LATEST_ATTEMPT, jobId);
  if (job === undefined || row === undefined) return null;
  const current = attemptStateOf(row);
  const effectiveEvent = event.type === "restart"
    ? { ...event, jobLive: event.jobLive && jobCanRun(job, now) }
    : event;
  const transition = transitionLongMediaAttempt(current, effectiveEvent);
  if (transition.state.epoch !== current.epoch) {
    await tx.run(
      "INSERT INTO long_media_attempts (job_id, epoch, attempt_id, phase, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      job.job_id,
      transition.state.epoch,
      transition.state.attemptId,
      transition.state.phase,
      now,
      now,
    );
  } else if (transition.state.phase !== current.phase) {
    await tx.run(
      "UPDATE long_media_attempts SET phase = ?, updated_at = ? WHERE job_id = ? AND epoch = ? AND attempt_id = ?",
      transition.state.phase,
      now,
      job.job_id,
      current.epoch,
      current.attemptId,
    );
  }
  for (const effect of transition.effects) {
    await tx.run(
      "INSERT OR IGNORE INTO long_media_attempt_effects (job_id, epoch, attempt_id, effect, status) VALUES (?, ?, ?, ?, 'pending')",
      job.job_id,
      transition.state.epoch,
      transition.state.attemptId,
      effect,
    );
  }
  return transition;
}

/**
 * Build the public lifecycle result for one reducer transition.
 * @param row - The prior persisted job row.
 * @param transition - The computed lifecycle transition.
 * @returns The next durable summary and requested effects.
 */
function lifecycleResult(
  row: LongMediaJobRow,
  transition: ReturnType<typeof transitionLongMediaJob>,
): LongMediaTransitionResult {
  return {
    snapshot: {
      jobId: row.job_id,
      operationId: row.operation_id,
      sourceIndex: row.source_index,
      phase: transition.state.phase,
      version: transition.state.version,
      deadlineAt: transition.state.deadlineAt,
      terminalIntent: transition.state.terminalIntent,
    },
    effects: transition.effects,
  };
}

/**
 * Read the unchanged lifecycle result for an idempotent probe replay.
 * @param row - The persisted job row.
 * @returns Its current summary without new effects.
 * @throws {Error} When the durable phase or request record is invalid.
 */
function currentLifecycle(row: LongMediaJobRow): LongMediaTransitionResult {
  return { snapshot: snapshotOf(row), effects: [] };
}

/**
 * Convert a durable job header into lifecycle reducer state.
 * @param row - The stored job row.
 * @returns The reducer state.
 * @throws {Error} When a persisted state value is invalid.
 */
function stateOf(row: LongMediaJobRow): LongMediaJobState {
  if (row.active_container !== 0 && row.active_container !== 1) {
    throw new Error("The long media active container flag is invalid");
  }
  return {
    phase: readPhase(row.phase),
    version: row.version,
    deadlineAt: row.deadline_at,
    terminalIntent: readTerminalIntent(row.terminal_intent),
    activeContainer: row.active_container === 1,
  };
}

/**
 * Hash the parsed mutation for durable idempotency checks.
 * @param plan - The validated mutation.
 * @returns The lowercase SHA-256 digest.
 * @throws {DOMException} When the runtime cannot compute SHA-256.
 */
async function digestPlanPayload(plan: LongMediaPlanRequest): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(plan));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Check that intervals form exact contiguous coverage of one source range.
 * @param intervals - Ordered or unordered intervals to check.
 * @param startUs - Trusted range start.
 * @param endUs - Trusted range end.
 * @returns Whether coverage is complete without gaps or overlap.
 */
function intervalsCoverRange(
  intervals: readonly { core: { startUs: string; endUs: string } }[],
  startUs: string,
  endUs: string,
): boolean {
  const ordered = [...intervals].toSorted((left, right) =>
    BigInt(left.core.startUs) < BigInt(right.core.startUs) ? -1 : 1);
  let cursor = BigInt(startUs);
  for (const interval of ordered) {
    const start = BigInt(interval.core.startUs);
    const end = BigInt(interval.core.endUs);
    if (start !== cursor || end <= start) return false;
    cursor = end;
  }
  return cursor === BigInt(endUs);
}

/**
 * Verify that planned leaves exactly and contiguously cover every probed input.
 * @param segments - The proposed segment rows.
 * @param report - The persisted probe authority.
 * @param maxActiveLeaves - The operation-wide leaf ceiling.
 * @returns Whether the plan is complete, bounded, and tied to measured descriptors.
 */
function isCompleteLongMediaPlan(
  segments: readonly LongMediaSegmentPlan[],
  report: LongMediaProbeReport,
  maxActiveLeaves: number,
): boolean {
  if (segments.length === 0 || segments.length > maxActiveLeaves) return false;
  const ids = new Set<string>();
  for (const segment of segments) {
    if (segment.id.length === 0 || ids.has(segment.id)) return false;
    ids.add(segment.id);
    if (!/^(0|-?[1-9]\d*)$/.test(segment.core.startUs) || !/^(0|-?[1-9]\d*)$/.test(segment.core.endUs) ||
        !/^(0|-?[1-9]\d*)$/.test(segment.decode.startUs) || !/^(0|-?[1-9]\d*)$/.test(segment.decode.endUs)) return false;
    const coreStart = BigInt(segment.core.startUs);
    const coreEnd = BigInt(segment.core.endUs);
    if (BigInt(segment.decode.startUs) > coreStart || coreStart >= coreEnd || coreEnd > BigInt(segment.decode.endUs)) return false;
  }

  return report.mediaInputs.every((input) => {
    const leaves = segments.filter((segment) => segment.mediaInputId === input.mediaInputId)
      .toSorted((left, right) => BigInt(left.core.startUs) < BigInt(right.core.startUs) ? -1 : 1);
    if (leaves.length === 0) return false;
    let cursor = BigInt(input.sourceRange.startUs);
    for (const leaf of leaves) {
      if (JSON.stringify(leaf.descriptor) !== JSON.stringify(input.descriptor) || BigInt(leaf.core.startUs) !== cursor ||
          BigInt(leaf.decode.startUs) < BigInt(input.sourceRange.startUs) ||
          BigInt(leaf.decode.endUs) > BigInt(input.sourceRange.endUs)) return false;
      cursor = BigInt(leaf.core.endUs);
    }
    return cursor === BigInt(input.sourceRange.endUs);
  }) && segments.every((segment) => report.mediaInputs.some((input) => input.mediaInputId === segment.mediaInputId));
}

/**
 * Compare a durable plan with the exact request being replayed.
 * @param rows - The persisted leaves.
 * @param segments - The replayed plan.
 * @returns Whether both plans contain the same ordered leaf facts.
 */
function sameSegmentPlan(rows: readonly LongMediaSegmentRow[], segments: readonly LongMediaSegmentPlan[]): boolean {
  if (rows.length !== segments.length) return false;
  return rows.every((row, index) => {
    const segment = segments[index];
    return segment !== undefined && row.segment_id === segment.id && row.media_input_id === segment.mediaInputId &&
      row.descriptor_json === JSON.stringify(segment.descriptor) && row.core_start_us === segment.core.startUs &&
      row.core_end_us === segment.core.endUs && row.decode_start_us === segment.decode.startUs &&
      row.decode_end_us === segment.decode.endUs;
  });
}

/**
 * Read a persisted segment lifecycle state.
 * @param value - The SQL value.
 * @returns The recognized lifecycle state.
 * @throws {Error} When the durable value is unknown.
 */
function readLongMediaSegmentStatus(value: string): LongMediaSegmentStatus {
  if (value === "planned" || value === "encoding" || value === "oversize" || value === "stored" || value === "ready" ||
      value === "superseded" || value === "paused" || value === "failed") return value;
  throw new Error("The long media segment state is invalid");
}

/**
 * Convert a persisted row into its validated public summary.
 * @param row - The stored job row.
 * @returns The minimal job summary.
 * @throws {Error} When the durable phase or request record is invalid.
 */
function snapshotOf(row: LongMediaJobRow): LongMediaJobSnapshot {
  const phase = readPhase(row.phase);
  const terminalIntent = readTerminalIntent(row.terminal_intent);
  const request = readLongMediaJobRequest(JSON.parse(row.request_json));
  if (request.jobId !== row.job_id || request.requestDigest !== row.request_digest) {
    throw new Error("The long media job durable identity is inconsistent");
  }
  return {
    jobId: row.job_id,
    operationId: row.operation_id,
    sourceIndex: row.source_index,
    phase,
    version: row.version,
    deadlineAt: row.deadline_at,
    terminalIntent,
  };
}

/**
 * Read one persisted lifecycle phase.
 * @param value - The database value.
 * @returns A known phase.
 * @throws {Error} When the phase is not part of the protocol.
 */
function readPhase(value: string): LongMediaJobPhase {
  const phases: readonly LongMediaJobPhase[] = [
    "accepted", "probing", "planning", "running", "stopping", "done", "failed", "cancelled", "expired",
  ];
  if (!phases.includes(value as LongMediaJobPhase)) throw new Error("The long media job phase is invalid");
  return value as LongMediaJobPhase;
}

/**
 * Read a persisted terminal intent.
 * @param value - The database value.
 * @returns The intent, or null while the job remains live.
 * @throws {Error} When the intent is unknown.
 */
function readTerminalIntent(value: string | null): LongMediaJobState["terminalIntent"] {
  if (value === null) return null;
  if (value === "failed" || value === "cancelled" || value === "expired") return value;
  throw new Error("The long media job terminal intent is invalid");
}

/** A plan's answer, saying whether the job's container still runs once it is applied. */
export type LongMediaPlanAnswer = LongMediaPlanMutationResult & { containerRunning?: boolean };

/**
 * Whether a plan replaces an oversize segment with its halves.
 * @param value - The plan as submitted.
 * @returns True for a split.
 */
export function isSplitPlan(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { parentId?: unknown }).parentId != null;
}

/**
 * Add whether the container runs to a plan's answer, so the planner posts
 * /run at once when it does not and waits for the stopped message when it does.
 * @param result - The plan's result.
 * @param facts - The job as it stands.
 * @returns The answer.
 */
export function withContainerState(result: LongMediaPlanMutationResult, facts: LongMediaFacts | null): LongMediaPlanAnswer {
  return result.kind === "accepted" || result.kind === "replayed"
    ? { ...result, containerRunning: facts?.activeContainer ?? false }
    : result;
}
