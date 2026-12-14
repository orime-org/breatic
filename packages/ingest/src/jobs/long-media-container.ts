// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Container } from "@cloudflare/containers";
import { DurableObject } from "cloudflare:workers";
import type { StopParams } from "@cloudflare/containers";
import {
  acceptLongMediaProbeReport,
  acceptLongMediaSegmentReport,
  LONG_MEDIA_REPORT_HOST,
  LONG_MEDIA_SEGMENT_OUTPUT_HOST,
  LONG_MEDIA_SEGMENT_REPORT_HOST,
  serveLongMediaSource,
  writeLongMediaSegment,
} from "@ingest/jobs/long-media-routes.js";
import { mediaObjectUrl, MEDIA_OBJECT_HOST } from "@ingest/media-object-route.js";
import { LONG_MEDIA_PROBE_PATH, LONG_MEDIA_SEGMENT_PATH, PROBE_PORT } from "@ingest/probe-answer.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import type { CompletionOutbox } from "@ingest/completions/completion-outbox.js";
import { ANNOUNCE_RETRY_SECONDS } from "@ingest/completions/source-announcer.js";
import {
  LongMediaAnnouncer,
  announcingStore,
  type LongMediaDelivery,
} from "@ingest/jobs/long-media-announcer.js";
import { hashStoredObject, sniffStoredObject } from "@ingest/stored-object.js";
import type { LongMediaJobRequest, LongMediaProbeReport } from "@breatic/shared";
import type { LongMediaSegmentPlan, LongMediaSegmentEvent } from "@ingest/jobs/long-media-segment.js";
import { longMediaSegmentContainerRequest } from "@ingest/jobs/long-media-segment-request.js";
import type { LongMediaAttemptEffect, LongMediaAttemptEvent } from "@ingest/jobs/long-media-attempt.js";
import type { LongMediaJobEvent, LongMediaJobEffect } from "@ingest/jobs/long-media-transition.js";
import {
  LONG_MEDIA_SQLITE_SCHEMA,
  LongMediaJobStore,
  type LongMediaAttemptEffectRecord,
  type LongMediaAttemptTransitionResult,
  type LongMediaJobSnapshot,
  type LongMediaJobSubmitResult,
  type LongMediaPreSubmitCancellation,
  type LongMediaProbeApplyResult,
  type LongMediaProbeFailureApplyResult,
  type LongMediaSegmentEventResult,
  type LongMediaSegmentPlanResult,
  type LongMediaSegmentSnapshot,
  type LongMediaSegmentWritePermit,
  type LongMediaTransitionResult,
} from "@ingest/jobs/long-media-store.js";
import { cloudflareLongMediaTransactions } from "@ingest/platform/cloudflare/long-media-transactions.js";
import { isSplitPlan, withContainerState, type LongMediaPlanAnswer } from "@ingest/jobs/long-media-store.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";

export type {
  LongMediaAttemptEffectRecord,
  LongMediaAttemptTransitionResult,
  LongMediaJobEffectRecord,
  LongMediaJobSnapshot,
  LongMediaJobSubmitResult,
  LongMediaPlanMutationResult,
  LongMediaPreSubmitCancellation,
  LongMediaProbeApplyResult,
  LongMediaProbeFailureApplyResult,
  LongMediaSegmentEventResult,
  LongMediaSegmentPlanResult,
  LongMediaSegmentSnapshot,
  LongMediaSegmentWritePermit,
  LongMediaTransitionResult,
} from "@ingest/jobs/long-media-store.js";

/** The container bindings needed by one long media Durable Object. */
export interface LongMediaEnv {
  BUCKET: R2Bucket;
  LONG_MEDIA: DurableObjectNamespace<LongMediaContainer>;
  /** Where a job's completion messages go (inner#2072). */
  COMPLETIONS: DurableObjectNamespace<CompletionOutbox>;
}

/** State storage accepted by both the container DO and its workerd protocol test DO. */
type LongMediaState = ConstructorParameters<typeof Container<LongMediaEnv>>[0];

const PRE_SUBMIT_CANCELLATION_KEY = "longMediaPreSubmitCancellation";

interface LongMediaPreSubmitCancellationDeadline {
  jobId: string;
  deadlineAt: number;
}

/** Finds the store of the one job an object holds. */
type JobStores = (jobId?: string) => LongMediaJobStore;

/**
 * Create the object's job tables and find the store of the job it holds. An
 * object is named after its job, but it learns the job's id only from a call
 * that carries it or from the row a submit wrote; without either the store is
 * bound to no job, and every read answers as for a job never submitted.
 * @param ctx - The Durable Object state.
 * @returns The finder, which keeps the store once the job row stands.
 */
function jobStoresOf(ctx: LongMediaState): JobStores {
  for (const ddl of LONG_MEDIA_SQLITE_SCHEMA) ctx.storage.sql.exec(ddl);
  const transactions = cloudflareLongMediaTransactions(ctx.storage);
  let held: LongMediaJobStore | null = null;
  return (jobId) => {
    if (jobId !== undefined) return held?.jobId === jobId ? held : new LongMediaJobStore(transactions, jobId);
    if (held !== null) return held;
    const row = ctx.storage.sql.exec<{ job_id: string }>("SELECT job_id FROM long_media_jobs LIMIT 1").toArray()[0];
    if (row === undefined) return new LongMediaJobStore(transactions, "");
    held = new LongMediaJobStore(transactions, row.job_id);
    return held;
  };
}

/** A Durable Object holding one long media job and its Container. */
export class LongMediaContainer extends Container<LongMediaEnv> {
  private readonly stores: JobStores;

  private readonly announcer: LongMediaAnnouncer;

  defaultPort = PROBE_PORT;

  enableInternet = false;

  interceptHttps = true;

  /**
   * Initialize the durable job tables.
   * @param ctx - The Durable Object state.
   * @param env - The bound R2 resources.
   */
  constructor(ctx: LongMediaState, env: LongMediaEnv) {
    super(ctx, env);
    this.stores = jobStoresOf(ctx);
    this.announcer = new LongMediaAnnouncer(
      ctx,
      env,
      ctx.id.toString(),
      () => this.stores().announcementFacts(),
      async () => {
        await this.schedule(ANNOUNCE_RETRY_SECONDS, "retryAnnounce");
      },
    );
  }

  /**
   * The job's store, comparing the job with its last message after each call.
   * @param jobId - The job, when the call names it.
   * @returns The store.
   */
  private jobStore(jobId?: string): LongMediaJobStore {
    return announcingStore(this.stores(jobId), () => this.announcer.poke());
  }

  /**
   * Create or replay a job whose identity is bound to its immutable digest.
   * @param request - The validated job request.
   * @param delivery - Where its completion messages go.
   * @returns The durable job summary and whether this was a replay.
   * @throws {Error} When the stored request identity is corrupt.
   */
  async submit(request: LongMediaJobRequest, delivery: LongMediaDelivery): Promise<LongMediaJobSubmitResult> {
    const result = await this.jobStore(request.jobId).submit(request, delivery);
    // The job's own deadline (inner#2072 design 4.5): a job still under way then
    // is ended and its waiter told.
    if (result.kind === "accepted") await this.schedule(new Date(request.deadlineAt), "expireJob");
    return result;
  }

  /**
   * End a job its deadline reached, as a cancel ends one.
   * @returns Nothing.
   */
  async expireJob(): Promise<void> {
    const jobs = this.jobStore();
    const transition = await jobs.transition({ type: "deadline" }, Date.now());
    if (transition === null) return;
    if (transition.effects.includes("stopContainer")) {
      await this.destroy();
    } else if (transition.snapshot.phase === "stopping") {
      await jobs.transition({ type: "stopped" }, Date.now());
    }
  }

  /**
   * Try a completion message whose write failed again.
   * @returns Nothing.
   */
  async retryAnnounce(): Promise<void> {
    await this.announcer.retry();
  }

  /**
   * Read this Worker's Durable Object job summary.
   * @returns The durable summary or null if the job has not been submitted.
   * @throws {Error} When its stored state is invalid.
   */
  report(): Promise<LongMediaJobSnapshot | null> {
    return this.jobStore().report();
  }

  /**
   * Read the validated source probe facts needed by the Node planner.
   * @returns The report, or null until the current source probe is accepted.
   */
  probeReport(): Promise<LongMediaProbeReport | null> {
    return this.jobStore().probeReport();
  }

  /**
   * Apply one lifecycle event to this durable job.
   * @param event - The lifecycle event.
   * @param now - The event's epoch milliseconds.
   * @returns The committed state and effects, or null if no job exists.
   * @throws {RangeError} When the lifecycle revision cannot advance safely.
   */
  transition(event: LongMediaJobEvent, now: number): Promise<LongMediaTransitionResult | null> {
    return this.jobStore().transition(event, now);
  }

  /**
   * Cancel this durable job and stop its active Container before returning.
   * @param jobId - The immutable Durable Object identity from the route.
   * @param deadlineAt - Until when a late submit stays refused.
   * @returns The latest job state or a marker for cancellation before submit.
   * @throws {Error} When the job disappears during cancellation or its durable state is missing.
   */
  async cancel(jobId: string, deadlineAt: number): Promise<LongMediaJobSnapshot | LongMediaPreSubmitCancellation> {
    const now = Date.now();
    const jobs = this.jobStore(jobId);
    const transition = await jobs.cancel(now, deadlineAt);
    if ("beforeSubmit" in transition) {
      if (deadlineAt > now) {
        const marker = { jobId, deadlineAt };
        await this.ctx.storage.put(PRE_SUBMIT_CANCELLATION_KEY, marker);
        try {
          this.deleteSchedules("expirePreSubmitCancellation");
          await this.schedule(new Date(deadlineAt), "expirePreSubmitCancellation", marker);
        } catch (err) {
          await this.ctx.storage.setAlarm(deadlineAt);
          throw err;
        }
      }
      return transition;
    }
    if (transition.effects.includes("stopContainer")) {
      await this.destroy();
    } else if (transition.snapshot.phase === "stopping") {
      await jobs.transition({ type: "stopped" }, Date.now());
    }
    const snapshot = await jobs.report();
    if (snapshot === null) throw new Error("The cancelled long-media job is missing its durable state.");
    return snapshot;
  }

  /**
   * Remove a pre-submit cancellation after its exact deadline.
   * @param payload - The tombstoned job identity and its absolute deadline.
   * @returns Nothing after its tombstone is removed or the callback is safely rescheduled.
   */
  async expirePreSubmitCancellation(payload: { jobId: string; deadlineAt: number }): Promise<void> {
    if (Date.now() < payload.deadlineAt) {
      await this.schedule(
        new Date(Math.ceil(payload.deadlineAt / 1_000) * 1_000),
        "expirePreSubmitCancellation",
        payload,
      );
      return;
    }
    await this.schedule(new Date(Date.now() + 60_000), "expirePreSubmitCancellation", payload);
    await this.jobStore(payload.jobId).expirePreSubmitCancellation();
    this.deleteSchedules("expirePreSubmitCancellation");
  }

  /**
   * Reconcile the durable cancellation deadline after Container alarm processing.
   * @param alarmProps - Cloudflare's alarm retry metadata.
   * @returns Nothing after the marker is cleaned or its alarm is restored.
   */
  override async alarm(alarmProps?: Parameters<Container<LongMediaEnv>["alarm"]>[0]): Promise<void> {
    try {
      await super.alarm(alarmProps);
    } finally {
      const marker = await this.ctx.storage.get<LongMediaPreSubmitCancellationDeadline>(PRE_SUBMIT_CANCELLATION_KEY);
      if (marker !== undefined) {
        if (Date.now() >= marker.deadlineAt) {
          await this.jobStore(marker.jobId).expirePreSubmitCancellation();
          this.deleteSchedules("expirePreSubmitCancellation");
          await this.ctx.storage.delete(PRE_SUBMIT_CANCELLATION_KEY);
        } else {
          const schedules = await this.listSchedules<LongMediaPreSubmitCancellationDeadline>(
            "expirePreSubmitCancellation",
          );
          if (!schedules.some((schedule) => schedule.payload?.jobId === marker.jobId)) {
            await this.schedule(
              new Date(Math.ceil(marker.deadlineAt / 1_000) * 1_000),
              "expirePreSubmitCancellation",
              marker,
            );
          } else {
            const alarmAt = await this.ctx.storage.getAlarm();
            if (alarmAt === null || alarmAt === undefined) {
              await this.ctx.storage.setAlarm(Math.ceil(marker.deadlineAt / 1_000) * 1_000);
            }
          }
        }
      }
    }
  }

  /**
   * List effect records that have not been acknowledged.
   * @returns Pending effects in insertion order.
   */
  pendingEffects(): Promise<LongMediaJobEffect[]> {
    return this.jobStore().pendingEffects();
  }

  /**
   * Acknowledge a lifecycle action after its platform effect completes.
   * @param revision - The revision that requested the action.
   * @param effect - The completed effect.
   * @returns Whether the effect was pending.
   */
  acknowledgeEffect(revision: number, effect: LongMediaJobEffect): Promise<boolean> {
    return this.jobStore().acknowledgeEffect(revision, effect);
  }

  /**
   * Start a new durable Container attempt when the job is live and idle.
   * @param attemptId - Stable id allocated by the caller for this attempt.
   * @param now - The allocation time in epoch milliseconds.
   * @returns The queued attempt and start effect, or null when the job cannot run.
   */
  startAttempt(attemptId: string, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    return this.jobStore().startAttempt(attemptId, now);
  }

  /**
   * Apply a durable event to the current Container attempt.
   * @param event - The incoming attempt event.
   * @param now - The event time in epoch milliseconds.
   * @returns The committed attempt and effects, or null when there is no attempt.
   */
  applyAttemptEvent(event: LongMediaAttemptEvent, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    return this.jobStore().applyAttemptEvent(event, now);
  }

  /**
   * List unacknowledged Container actions for the current job.
   * @returns Pending actions in insertion order.
   */
  pendingAttemptEffects(): Promise<LongMediaAttemptEffectRecord[]> {
    return this.jobStore().pendingAttemptEffects();
  }

  /**
   * Acknowledge a Container action after its platform effect completes.
   * @param epoch - The attempt epoch.
   * @param attemptId - The attempt identity.
   * @param effect - The completed effect.
   * @returns Whether the effect was pending.
   */
  acknowledgeAttemptEffect(epoch: number, attemptId: string, effect: LongMediaAttemptEffect): Promise<boolean> {
    return this.jobStore().acknowledgeAttemptEffect(epoch, attemptId, effect);
  }

  /**
   * Apply one versioned, per-input plan mutation and its exact write grants.
   * @param value - The untrusted Node plan mutation.
   * @returns The persisted revision or a replay/conflict result.
   */
  async applyLongMediaPlan(value: unknown): Promise<LongMediaPlanAnswer> {
    const jobs = this.jobStore();
    const result = await jobs.applyLongMediaPlan(value);
    if (result.kind === "accepted" && isSplitPlan(value)) {
      // A split while segments encode stops the container first (inner#2072 design
      // 4.5): the stopped message wakes the waiter, which runs the job again.
      const transition = await jobs.transition({ type: "needNode" }, Date.now());
      if (transition?.effects.includes("stopContainer")) await this.destroy();
    }
    return withContainerState(result, await jobs.announcementFacts());
  }

  /**
   * Persist the first source-time plan after checking its complete probe coverage.
   * @param segments - The proposed required-input leaves.
   * @param expectedRevision - The manifest revision the planner observed.
   * @returns The accepted plan revision or a stale/invalid result.
   */
  seedSegmentPlan(segments: readonly LongMediaSegmentPlan[], expectedRevision: number): Promise<LongMediaSegmentPlanResult> {
    return this.jobStore().seedSegmentPlan(segments, expectedRevision);
  }

  /**
   * Read the durable segment leaves in stable source order.
   * @returns The persisted plan and each leaf's current lifecycle state.
   */
  readSegments(): Promise<LongMediaSegmentSnapshot[]> {
    return this.jobStore().readSegments();
  }

  /**
   * Read a pending exact-key write authorization for one running segment.
   * @param storageKey - The candidate output key named by the Container.
   * @returns Its current write permit, or null when the key is not authorized.
   */
  segmentWritePermit(storageKey: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.jobStore().segmentWritePermit(storageKey);
  }

  /**
   * Atomically consume one exact-key write grant before accepting output bytes.
   * @param storageKey - The Container-requested output key.
   * @returns The claimed grant, or null when absent, stale, or already claimed.
   */
  claimSegmentWritePermit(storageKey: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.jobStore().claimSegmentWritePermit(storageKey);
  }

  /**
   * Compare-and-set one segment lifecycle event by its expected revision.
   * @param segmentId - The durable segment id.
   * @param expectedVersion - The version the event was based on.
   * @param event - The validated event to apply.
   * @returns The new state or a stale/invalid result.
   */
  applySegmentEvent(
    segmentId: string,
    expectedVersion: number,
    event: LongMediaSegmentEvent,
  ): Promise<LongMediaSegmentEventResult> {
    return this.jobStore().applySegmentEvent(segmentId, expectedVersion, event);
  }

  /**
   * Apply a callback to one segment at its current persisted revision.
   * @param segmentId - The durable segment identity.
   * @param event - The lifecycle event.
   * @returns The committed state or stale/invalid result.
   */
  applyCurrentSegmentEvent(segmentId: string, event: LongMediaSegmentEvent): Promise<LongMediaSegmentEventResult> {
    return this.jobStore().applyCurrentSegmentEvent(segmentId, event);
  }

  /**
   * Start or continue encoding every currently planned source-time segment.
   * @returns The current job snapshot, or null when its plan is not runnable.
   * @throws {Error} When the Container or any segment request cannot be started.
   */
  async startMediaSegments(): Promise<LongMediaJobSnapshot | null> {
    const jobs = this.jobStore();
    const transition = await jobs.transition({ type: "planAck", hasRunnableSegments: true }, Date.now());
    if (transition === null || transition.snapshot.phase !== "running") return jobs.report();
    const job = await jobs.request();
    if (job === null) return null;
    const planned = (await jobs.readSegments()).some((segment) =>
      segment.storageKey !== null && (segment.status === "planned" || segment.status === "paused"));
    if (!planned) return jobs.report();

    let attempt = await jobs.latestAttempt();
    let startedRevision: number | null = null;
    const needsContainer = attempt?.phase !== "running";
    if (attempt === null || attempt.phase === "stopped" || attempt.phase === "lost") {
      const start = await jobs.startAttempt(crypto.randomUUID(), Date.now());
      if (start === null) return jobs.report();
      attempt = start.state;
      startedRevision = transition.snapshot.version;
    }
    if (attempt === null || attempt.phase === "stopping") return jobs.report();

    try {
      await this.setOutboundByHosts({
        [MEDIA_OBJECT_HOST]: {
          method: "serveLongMediaSource",
          params: { key: job.source.key, sizeBytes: job.source.sizeBytes },
        },
        [LONG_MEDIA_SEGMENT_OUTPUT_HOST]: {
          method: "writeLongMediaSegment",
          params: { jobId: job.jobId },
        },
        [LONG_MEDIA_SEGMENT_REPORT_HOST]: {
          method: "acceptLongMediaSegmentReport",
          params: { jobId: job.jobId },
        },
      });
      if (needsContainer) {
        await this.start();
        if (attempt.phase === "starting") {
          await jobs.applyAttemptEvent({
            type: "accepted",
            attemptId: attempt.attemptId,
            epoch: attempt.epoch,
          }, Date.now());
          await jobs.acknowledgeAttemptEffect(attempt.epoch, attempt.attemptId, "start");
          await jobs.transition({ type: "containerStarted" }, Date.now());
        }
      }

      const runnable = await jobs.markPlannedSegmentsEncoding(job.limitsSnapshot.maxConcurrentSegments);
      for (const segment of runnable) {
        const request = longMediaSegmentContainerRequest(job, segment, {
          output: LONG_MEDIA_SEGMENT_OUTPUT_HOST,
          report: LONG_MEDIA_SEGMENT_REPORT_HOST,
        });
        const response = await this.containerFetch(new Request(`http://long-media${LONG_MEDIA_SEGMENT_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        }), PROBE_PORT);
        await response.body?.cancel();
        if (response.status !== 202) throw new Error(`The long media segment was answered ${response.status}`);
      }
      if (startedRevision !== null) await jobs.acknowledgeEffect(startedRevision, "startMediaAttempt");
      return jobs.report();
    } catch (err) {
      await jobs.applyAttemptEvent({ type: "failure", attemptId: attempt.attemptId, epoch: attempt.epoch }, Date.now());
      await jobs.transition({ type: "fatal" }, Date.now());
      if (startedRevision !== null) await jobs.acknowledgeEffect(startedRevision, "startMediaAttempt");
      try {
        await this.destroy();
      } catch (stopError) {
        noteFailure("ingest_long_media_segment_cleanup_failed", { jobId: job.jobId }, stopError);
      }
      noteFailure("ingest_long_media_segment_container_start_failed", { jobId: job.jobId }, err);
      throw err;
    }
  }

  /**
   * Validate and atomically persist probe facts from the current Container attempt.
   * @param attemptId - The Container attempt that produced the report.
   * @param epoch - The attempt fencing epoch.
   * @param report - Untrusted decoded probe output.
   * @param now - The event time in epoch milliseconds.
   * @returns The persisted report and lifecycle transition, or the rejection reason.
   * @throws {Error} When the probe report is malformed or durable state is corrupt.
   */
  async applyProbeReport(attemptId: string, epoch: number, report: unknown, now: number): Promise<LongMediaProbeApplyResult> {
    const result = await this.jobStore().applyProbeReport(attemptId, epoch, report, now);
    if (result.kind === "accepted" && result.lifecycle.effects.includes("stopContainer")) {
      await this.destroy();
    }
    return result;
  }

  /**
   * Persist a failed probe and stop the Container for that attempt.
   * @param attemptId - The producing attempt identity.
   * @param epoch - The attempt epoch.
   * @param now - The event time in epoch milliseconds.
   * @returns The fenced failure result.
   */
  async applyProbeFailure(attemptId: string, epoch: number, now: number): Promise<LongMediaProbeFailureApplyResult> {
    const result = await this.jobStore().applyProbeFailure(attemptId, epoch, now);
    if (result.kind === "accepted" && result.lifecycle.effects.includes("stopContainer")) {
      await this.destroy();
    }
    return result;
  }

  /**
   * Start the current durable job's source probe in its Cloudflare Container.
   * @returns The latest job summary, or null when no job exists.
   * @throws {Error} When the source, Container or probe request cannot be started.
   */
  async startProbe(): Promise<LongMediaJobSnapshot | null> {
    const jobs = this.jobStore();
    let snapshot = await jobs.report();
    const request = await jobs.request();
    if (snapshot === null || request === null) return null;
    let startRevision: number | null = null;
    if (snapshot.phase === "accepted") {
      startRevision = (await jobs.transition({ type: "start" }, Date.now()))?.snapshot.version ?? null;
      snapshot = await jobs.report();
    }
    if (snapshot === null || snapshot.phase !== "probing") return snapshot;
    const now = Date.now();
    const started = await jobs.startAttempt(crypto.randomUUID(), now);
    if (started === null) return jobs.report();

    try {
      await this.setOutboundByHosts({
        [MEDIA_OBJECT_HOST]: {
          method: "serveLongMediaSource",
          params: { key: request.source.key, sizeBytes: request.source.sizeBytes },
        },
        [LONG_MEDIA_REPORT_HOST]: {
          method: "acceptLongMediaProbeReport",
          params: {
            attemptId: started.state.attemptId,
            epoch: started.state.epoch,
            sourceFingerprint: request.source.sha256,
            profileVersion: request.profileVersion,
          },
        },
      });
      await this.start();
      await jobs.applyAttemptEvent({
        type: "accepted",
        attemptId: started.state.attemptId,
        epoch: started.state.epoch,
      }, Date.now());
      await jobs.acknowledgeAttemptEffect(started.state.epoch, started.state.attemptId, "start");
      await jobs.transition({ type: "containerStarted" }, Date.now());
      const response = await this.containerFetch(new Request(`http://long-media${LONG_MEDIA_PROBE_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          objectUrl: mediaObjectUrl(request.source.key),
          reportUrl: `http://${LONG_MEDIA_REPORT_HOST}/probe-report`,
          deadlineAt: request.deadlineAt,
        }),
      }), PROBE_PORT);
      await response.body?.cancel();
      if (response.status !== 202) throw new Error(`The long media probe was answered ${response.status}`);
      if (startRevision !== null) await jobs.acknowledgeEffect(startRevision, "startProbe");
      return jobs.report();
    } catch (err) {
      await jobs.applyAttemptEvent({
        type: "failure",
        attemptId: started.state.attemptId,
        epoch: started.state.epoch,
      }, Date.now());
      await jobs.transition({ type: "fatal" }, Date.now());
      await jobs.acknowledgeAttemptEffect(started.state.epoch, started.state.attemptId, "start");
      if (startRevision !== null) await jobs.acknowledgeEffect(startRevision, "startProbe");
      try {
        await this.destroy();
      } catch (stopError) {
        noteFailure("ingest_long_media_probe_cleanup_failed", { jobId: request.jobId }, stopError);
      }
      noteFailure("ingest_long_media_probe_container_start_failed", { jobId: request.jobId }, err);
      throw err;
    }
  }

  /**
   * Release the persisted container lease after the runtime stops.
   * @param _params - The platform's stop information.
   * @returns Nothing.
   */
  override async onStop(_params: StopParams): Promise<void> {
    // Close the routes before the attempt reads stopped: that change wakes the
    // waiter, whose next run sets the routes of a new container.
    await this.setOutboundByHosts({});
    const jobs = this.jobStore();
    const snapshot = await jobs.report();
    if (snapshot !== null && (snapshot.phase === "planning" || snapshot.phase === "running") &&
      snapshot.terminalIntent === null) {
      await this.recoverInterruptedSegments(jobs, snapshot.jobId);
    }
    await jobs.releaseStoppedContainer(Date.now());
  }

  /**
   * Reconcile segment writes interrupted by a Container stop.
   * @param jobs - The job's store.
   * @param jobId - The live durable job identity.
   * @returns Nothing after completed objects are measured and unfinished writes are retryable.
   * @throws {Error} When R2 or durable state cannot be reconciled.
   */
  private async recoverInterruptedSegments(jobs: LongMediaJobStore, jobId: string): Promise<void> {
    for (const segment of await jobs.readSegments()) {
      if (segment.status !== "encoding" || segment.storageKey === null) continue;
      const permit = await jobs.prepareSegmentWriteRecovery(segment.id);
      if (permit === null) continue;
      const stored = await this.env.BUCKET.head(permit.storageKey);
      if (stored === null) {
        await jobs.applyCurrentSegmentEvent(segment.id, { type: "transient" });
        continue;
      }
      const contentType = await sniffStoredObject(cloudflareObjectStore(this.env.BUCKET), permit.storageKey);
      if (!contentType.startsWith(`${permit.mediaKind}/`) || stored.size > permit.maxBytes) {
        noteFailure("ingest_long_media_segment_recovery_invalid", { jobId, segmentId: segment.id });
        await jobs.applyCurrentSegmentEvent(segment.id, { type: "fatal" });
        continue;
      }
      const measured = {
        sha256: await hashStoredObject(cloudflareObjectStore(this.env.BUCKET), permit.storageKey),
        sizeBytes: stored.size,
        contentType,
      };
      await jobs.applyCurrentSegmentEvent(segment.id, { type: "measured", measured });
    }
  }
}

/** A non-container Durable Object used to exercise the protocol in workerd. */
export class LongMediaJobTestObject extends DurableObject<LongMediaEnv> {
  private readonly stores: JobStores;

  private readonly announcer: LongMediaAnnouncer;

  /**
   * Initialize the protocol test object.
   * @param ctx - The Durable Object state.
   * @param env - The bound R2 resources.
   */
  constructor(ctx: LongMediaState, env: LongMediaEnv) {
    super(ctx, env);
    this.stores = jobStoresOf(ctx);
    this.announcer = new LongMediaAnnouncer(
      ctx,
      env,
      ctx.id.toString(),
      () => this.stores().announcementFacts(),
      // The protocol test object writes once; a failed write is written down by the announcer.
      async () => undefined,
    );
  }

  /**
   * The job's store, comparing the job with its last message after each call.
   * @param jobId - The job, when the call names it.
   * @returns The store.
   */
  private jobStore(jobId?: string): LongMediaJobStore {
    return announcingStore(this.stores(jobId), () => this.announcer.poke());
  }

  /**
   * Create or replay a job whose identity is bound to its immutable digest.
   * @param request - The validated job request.
   * @param delivery - Where its completion messages go.
   * @returns The durable job summary and whether this was a replay.
   * @throws {Error} When the stored request identity is corrupt.
   */
  async submit(request: LongMediaJobRequest, delivery: LongMediaDelivery): Promise<LongMediaJobSubmitResult> {
    const result = await this.jobStore(request.jobId).submit(request, delivery);
    if (result.kind === "accepted") await this.armAlarm(request.deadlineAt);
    return result;
  }

  /**
   * Point the alarm at the earlier of what it already waits for and a time.
   * @param at - Epoch ms.
   * @returns Nothing.
   */
  private async armAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  /**
   * Read this Worker's Durable Object job summary.
   * @returns The durable summary or null if the job has not been submitted.
   * @throws {Error} When its stored state is invalid.
   */
  report(): Promise<LongMediaJobSnapshot | null> {
    return this.jobStore().report();
  }

  /**
   * Read the validated source probe facts needed by the Node planner.
   * @returns The report, or null until the current source probe is accepted.
   */
  probeReport(): Promise<LongMediaProbeReport | null> {
    return this.jobStore().probeReport();
  }

  /**
   * Apply one lifecycle event to this durable job.
   * @param event - The lifecycle event.
   * @param now - The event's epoch milliseconds.
   * @returns The committed state and effects, or null if no job exists.
   * @throws {RangeError} When the lifecycle revision cannot advance safely.
   */
  transition(event: LongMediaJobEvent, now: number): Promise<LongMediaTransitionResult | null> {
    return this.jobStore().transition(event, now);
  }

  /**
   * List effect records that have not been acknowledged.
   * @returns Pending effects in insertion order.
   */
  pendingEffects(): Promise<LongMediaJobEffect[]> {
    return this.jobStore().pendingEffects();
  }

  /**
   * Acknowledge a lifecycle action after its platform effect completes.
   * @param revision - The revision that requested the action.
   * @param effect - The completed effect.
   * @returns Whether the effect was pending.
   */
  acknowledgeEffect(revision: number, effect: LongMediaJobEffect): Promise<boolean> {
    return this.jobStore().acknowledgeEffect(revision, effect);
  }

  /**
   * Start a new durable Container attempt when the job is live and idle.
   * @param attemptId - Stable id allocated by the caller for this attempt.
   * @param now - The allocation time in epoch milliseconds.
   * @returns The queued attempt and start effect, or null when the job cannot run.
   */
  startAttempt(attemptId: string, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    return this.jobStore().startAttempt(attemptId, now);
  }

  /**
   * Apply a durable event to the current Container attempt.
   * @param event - The incoming attempt event.
   * @param now - The event time in epoch milliseconds.
   * @returns The committed attempt and effects, or null when there is no attempt.
   */
  applyAttemptEvent(event: LongMediaAttemptEvent, now: number): Promise<LongMediaAttemptTransitionResult | null> {
    return this.jobStore().applyAttemptEvent(event, now);
  }

  /**
   * List unacknowledged Container actions for the current job.
   * @returns Pending actions in insertion order.
   */
  pendingAttemptEffects(): Promise<LongMediaAttemptEffectRecord[]> {
    return this.jobStore().pendingAttemptEffects();
  }

  /**
   * Acknowledge a Container action after its platform effect completes.
   * @param epoch - The attempt epoch.
   * @param attemptId - The attempt identity.
   * @param effect - The completed effect.
   * @returns Whether the effect was pending.
   */
  acknowledgeAttemptEffect(epoch: number, attemptId: string, effect: LongMediaAttemptEffect): Promise<boolean> {
    return this.jobStore().acknowledgeAttemptEffect(epoch, attemptId, effect);
  }

  /**
   * Apply one versioned, per-input plan mutation and its exact write grants.
   * @param value - The untrusted Node plan mutation.
   * @returns The persisted revision or a replay/conflict result.
   */
  async applyLongMediaPlan(value: unknown): Promise<LongMediaPlanAnswer> {
    const jobs = this.jobStore();
    const result = await jobs.applyLongMediaPlan(value);
    if (result.kind === "accepted" && isSplitPlan(value)) {
      const transition = await jobs.transition({ type: "needNode" }, Date.now());
      // No platform container runs here, so the stop it asks for is at once.
      if (transition?.effects.includes("stopContainer")) await jobs.transition({ type: "stopped" }, Date.now());
    }
    return withContainerState(result, await jobs.announcementFacts());
  }

  /**
   * Persist the first source-time plan after checking its complete probe coverage.
   * @param segments - The proposed required-input leaves.
   * @param expectedRevision - The manifest revision the planner observed.
   * @returns The accepted plan revision or a stale/invalid result.
   */
  seedSegmentPlan(segments: readonly LongMediaSegmentPlan[], expectedRevision: number): Promise<LongMediaSegmentPlanResult> {
    return this.jobStore().seedSegmentPlan(segments, expectedRevision);
  }

  /**
   * Read the durable segment leaves in stable source order.
   * @returns The persisted plan and each leaf's current lifecycle state.
   */
  readSegments(): Promise<LongMediaSegmentSnapshot[]> {
    return this.jobStore().readSegments();
  }

  /**
   * Move grant-backed planned or paused segments into encoding up to the job limit.
   * @returns The segments whose output requests may be sent to the Container.
   */
  async markPlannedSegmentsEncoding(): Promise<LongMediaSegmentSnapshot[]> {
    const jobs = this.jobStore();
    const job = await jobs.request();
    if (job === null) return [];
    return jobs.markPlannedSegmentsEncoding(job.limitsSnapshot.maxConcurrentSegments);
  }

  /**
   * Read a pending exact-key write authorization for one running segment.
   * @param storageKey - The candidate output key named by the Container.
   * @returns Its current write permit, or null when the key is not authorized.
   */
  segmentWritePermit(storageKey: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.jobStore().segmentWritePermit(storageKey);
  }

  /**
   * Atomically claim one pending output permit so concurrent PUTs cannot race on its key.
   * @param storageKey - The exact authorized output key.
   * @returns The grant only to the caller that changed it from pending to writing.
   */
  claimSegmentWritePermit(storageKey: string): Promise<LongMediaSegmentWritePermit | null> {
    return this.jobStore().claimSegmentWritePermit(storageKey);
  }

  /**
   * Compare-and-set one segment lifecycle event by its expected revision.
   * @param segmentId - The durable segment id.
   * @param expectedVersion - The version the event was based on.
   * @param event - The validated event to apply.
   * @returns The new state or a stale/invalid result.
   */
  applySegmentEvent(
    segmentId: string,
    expectedVersion: number,
    event: LongMediaSegmentEvent,
  ): Promise<LongMediaSegmentEventResult> {
    return this.jobStore().applySegmentEvent(segmentId, expectedVersion, event);
  }

  /**
   * Apply a callback to one segment at its current persisted revision.
   * @param segmentId - The durable segment identity.
   * @param event - The lifecycle event.
   * @returns The committed state or stale/invalid result.
   */
  applyCurrentSegmentEvent(segmentId: string, event: LongMediaSegmentEvent): Promise<LongMediaSegmentEventResult> {
    return this.jobStore().applyCurrentSegmentEvent(segmentId, event);
  }

  /**
   * Validate and atomically persist probe facts from the current Container attempt.
   * @param attemptId - The Container attempt that produced the report.
   * @param epoch - The attempt fencing epoch.
   * @param report - Untrusted decoded probe output.
   * @param now - The event time in epoch milliseconds.
   * @returns The persisted report and lifecycle transition, or the rejection reason.
   * @throws {Error} When the probe report is malformed or durable state is corrupt.
   */
  applyProbeReport(attemptId: string, epoch: number, report: unknown, now: number): Promise<LongMediaProbeApplyResult> {
    return this.jobStore().applyProbeReport(attemptId, epoch, report, now);
  }

  /**
   * Persist a probe failure in the protocol test object.
   * @param attemptId - The producing attempt identity.
   * @param epoch - The attempt epoch.
   * @param now - The event time in epoch milliseconds.
   * @returns The fenced failure result.
   */
  applyProbeFailure(attemptId: string, epoch: number, now: number): Promise<LongMediaProbeFailureApplyResult> {
    return this.jobStore().applyProbeFailure(attemptId, epoch, now);
  }

  /**
   * Cancel this protocol test job without starting a platform Container.
   * @param jobId - The immutable Durable Object identity from the route.
   * @param deadlineAt - Until when a late submit stays refused.
   * @returns The latest job state or a marker for cancellation before submit.
   * @throws {Error} When the job disappears during cancellation or its durable state is missing.
   */
  async cancel(jobId: string, deadlineAt: number): Promise<LongMediaJobSnapshot | LongMediaPreSubmitCancellation> {
    const now = Date.now();
    const jobs = this.jobStore(jobId);
    const transition = await jobs.cancel(now, deadlineAt);
    if ("beforeSubmit" in transition && deadlineAt > now) {
      await this.ctx.storage.put("cancelledBeforeSubmitJobId", jobId);
      await this.ctx.storage.put("cancelledBeforeSubmitDeadlineAt", deadlineAt);
      await this.ctx.storage.setAlarm(deadlineAt);
    }
    if ("beforeSubmit" in transition) return transition;
    if (transition.snapshot.phase === "stopping") await jobs.transition({ type: "stopped" }, Date.now());
    const snapshot = await jobs.report();
    if (snapshot === null) throw new Error("The cancelled long-media job is missing its durable state.");
    return snapshot;
  }

  /**
   * Clear the protocol test object's tombstone after its alarm deadline.
   * @returns Nothing after that marker and its stored alarm key are removed.
   */
  override async alarm(): Promise<void> {
    const jobs = this.jobStore();
    const job = await jobs.report();
    if (job !== null && Date.now() >= job.deadlineAt) {
      const transition = await jobs.transition({ type: "deadline" }, Date.now());
      if (transition?.snapshot.phase === "stopping") await jobs.transition({ type: "stopped" }, Date.now());
    }
    const jobId = await this.ctx.storage.get<string>("cancelledBeforeSubmitJobId");
    const deadlineAt = await this.ctx.storage.get<number>("cancelledBeforeSubmitDeadlineAt");
    if (jobId !== undefined && deadlineAt !== undefined && Date.now() < deadlineAt) {
      await this.ctx.storage.setAlarm(deadlineAt);
      return;
    }
    if (jobId !== undefined) await this.jobStore(jobId).expirePreSubmitCancellation();
    await this.ctx.storage.delete("cancelledBeforeSubmitJobId");
    await this.ctx.storage.delete("cancelledBeforeSubmitDeadlineAt");
  }

  /**
   * Mark a submitted job as ready to probe without starting an image in protocol tests.
   * @returns The state transition created for the probe.
   */
  startProbe(): Promise<LongMediaTransitionResult | null> {
    return this.jobStore().transition({ type: "start" }, Date.now());
  }

  /**
   * Exercise the durable segment-run transition without launching a platform Container.
   * @returns The updated job snapshot, or null when no complete plan is runnable.
   */
  async startMediaSegments(): Promise<LongMediaJobSnapshot | null> {
    const jobs = this.jobStore();
    const transition = await jobs.transition({ type: "planAck", hasRunnableSegments: true }, Date.now());
    if (transition === null || transition.snapshot.phase !== "running") return jobs.report();
    await this.markPlannedSegmentsEncoding();
    return jobs.report();
  }
}

LongMediaContainer.outboundHandlers = {
  acceptLongMediaProbeReport,
  acceptLongMediaSegmentReport,
  serveLongMediaSource,
  writeLongMediaSegment,
};
