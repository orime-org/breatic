// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The asynchronous long-media store, run on every platform (inner#2181 design
 * 4.4; TLM-03 and TLM-08 of the long-media store test spec here).
 *
 * Design 4.4 moves `LongMediaJobStore` out of the Durable Object onto an
 * asynchronous transaction runner, so every platform shares it. The interface
 * these cases fix:
 *
 * - `jobs/long-media-store.ts` exports `LongMediaJobStore`, constructed as
 *   `new LongMediaJobStore(transactions, jobId)`, with its methods
 *   asynchronous. `submit(request, delivery)` writes the delivery in the same
 *   transaction as the job (design 4.4: "提交加 setDelivery").
 * - `LongMediaTransactions` (same module) is
 *   `transaction(jobId, async (tx) => …)`; `tx` offers `all(sql, ...params)`,
 *   `one(sql, ...params)` and `run(sql, ...params)` (rows changed). SQL is
 *   written once for SQLite, with `?` placeholders and `INSERT OR IGNORE`, and
 *   runs unchanged on every platform.
 * - Cloudflare: `platform/cloudflare/long-media-transactions.ts` exports
 *   `cloudflareLongMediaTransactions(storage)` over the object's
 *   `ctx.storage.transaction(async …)` and its synchronous `sql`.
 *
 * The fixtures follow `jobs/__tests__/long-media-routes.test.ts`. This file is
 * also loaded inside workerd (the Cloudflare run), so it imports nothing that
 * only Node has.
 */

import { computeLongMediaInputsDigest, computeLongMediaJobRequestDigest, type LongMediaJobRequest, type LongMediaPlanRequest } from "@breatic/shared";
import { describe, expect, it } from "vitest";

import type { LongMediaDelivery } from "@ingest/jobs/long-media-announcer.js";
import { LongMediaJobStore, type LongMediaTransactions } from "@ingest/jobs/long-media-store.js";

/** What one branch's run hands the suite. */
export interface LongMediaStoreHarness {
  /**
   * Run with one job's transaction runner and store; on Cloudflare inside the
   * job's own Durable Object, as one request, so two calls at once are two
   * requests into the object.
   */
  withJob<T>(jobId: string, fn: (job: { transactions: LongMediaTransactions; store: LongMediaJobStore }) => Promise<T>): Promise<T>;
}

/** The source every job here reads. */
const SOURCE = { key: "media/source.mp4", sha256: "a".repeat(64), sizeBytes: 1_000_000 };
const PROFILE_VERSION = "source-file-v1";

/**
 * A long-media job request with its digest.
 * @param jobId - The job (`<operation>:source-0`).
 * @param maxConcurrentSegments - The frozen encoder ceiling.
 * @returns The request.
 */
export async function longMediaRequest(jobId: string, maxConcurrentSegments = 1): Promise<LongMediaJobRequest> {
  const payload = {
    protocolVersion: 1 as const,
    jobId,
    operationId: jobId.split(":")[0]!,
    sourceIndex: 0,
    source: SOURCE,
    profileId: "source-file-v1",
    profileVersion: PROFILE_VERSION,
    encodingProfile: {
      audioCodec: "libmp3lame",
      audioBitrate: "128k",
      videoCodec: "libx264",
      videoCrf: 23,
      videoAudioCodec: "aac",
      videoAudioBitrate: 128_000,
      videoMaxWidth: 1280,
      videoMaxHeight: 720,
      videoMaxBitrate: 2_000_000,
      videoBufferBits: 4_000_000,
    },
    limitsSnapshot: {
      maxSourceBytes: 2_147_483_648,
      maxSources: 10,
      maxSegmentBytes: 20_000_000,
      audioCoreSeconds: 300,
      videoCoreSeconds: 60,
      maxActiveLeaves: 512,
      maxConcurrentSegments,
    },
    deadlineAt: Date.now() + 60 * 60_000,
  };
  return { ...payload, requestDigest: await computeLongMediaJobRequestDigest(payload) };
}

/**
 * Where a job's completion messages go.
 * @param jobId - The job.
 * @returns The delivery.
 */
export function deliveryOf(jobId: string): LongMediaDelivery {
  return { waiter: { queue: "understand", jobId } };
}

/** The source's probe facts: one audio input of ten seconds. */
export const PROBE_REPORT = {
  version: 1 as const,
  sourceFingerprint: SOURCE.sha256,
  selectedVideoStreamIndex: null,
  streams: [{ index: 0, kind: "audio" as const, startUs: "0", endUs: "10000000" }],
  mediaInputs: [{
    mediaInputId: "source-audio-0",
    descriptor: { inputKind: "source_file" as const, mediaKind: "audio" as const },
    sourceRange: { startUs: "0", endUs: "10000000" },
  }],
};

/**
 * The complete root plan of the audio input, cut into the given ranges.
 * @param ranges - The segments' source ranges in microseconds, covering 0 to 10 s.
 * @param keyPrefix - The segments' storage keys before `-<n>.mp3`.
 * @param report - The probe report the plan answers: this file's own, or one a probe really wrote.
 * @returns The plan.
 */
export async function rootPlan(
  ranges: readonly { startUs: string; endUs: string }[],
  keyPrefix = "understand/root",
  report: { mediaInputs: typeof PROBE_REPORT.mediaInputs } = PROBE_REPORT,
): Promise<LongMediaPlanRequest> {
  const input = report.mediaInputs[0]!;
  const intervals = ranges.map(({ startUs, endUs }) => ({
    id: `${input.mediaInputId}:${startUs}:${endUs}`,
    mediaInputId: input.mediaInputId,
    descriptor: input.descriptor,
    core: { startUs, endUs },
    decode: { startUs, endUs },
    mode: "prepare" as const,
  }));
  return {
    expectedVersion: 0,
    mutationId: "root-plan-0",
    requiredMediaInputs: report.mediaInputs,
    requiredMediaInputsDigest: await computeLongMediaInputsDigest(SOURCE.sha256, PROFILE_VERSION, report.mediaInputs),
    mediaInputId: input.mediaInputId,
    parentId: null,
    intervals,
    grants: intervals.map((segment, index) => ({
      segmentId: segment.id,
      candidateId: `candidate-${index}`,
      grantId: `grant-${index}`,
      storageKey: `${keyPrefix}-${index}.mp3`,
    })),
  };
}

/**
 * Ranges that cut the ten-second input into equal segments.
 * @param count - How many.
 * @returns The ranges.
 */
export function evenRanges(count: number): { startUs: string; endUs: string }[] {
  // Whole microseconds, as the plan schema takes them: three segments of ten seconds do not divide evenly.
  const bound = (at: number): string => String(Math.round((at * 10_000_000) / count));
  return Array.from({ length: count }, (_, at) => ({ startUs: bound(at), endUs: bound(at + 1) }));
}

/**
 * Take a job through submit, probe and a complete plan to running, every
 * segment planned, as the routes and the coordinator do today.
 * @param store - The job's store.
 * @param jobId - The job.
 * @param segments - How many segments the plan cuts.
 * @param maxConcurrentSegments - The frozen encoder ceiling.
 * @param keyPrefix - The segments' storage keys.
 * @returns The plan.
 */
export async function plannedJob(store: LongMediaJobStore, jobId: string, segments = 1, maxConcurrentSegments = 1, keyPrefix?: string): Promise<LongMediaPlanRequest> {
  const submitted = await store.submit(await longMediaRequest(jobId, maxConcurrentSegments), deliveryOf(jobId));
  expect(submitted.kind).toBe("accepted");
  await store.transition({ type: "start" }, Date.now());
  const attemptId = `probe-${jobId}`;
  expect(await store.startAttempt(attemptId, Date.now())).not.toBeNull();
  await store.applyAttemptEvent({ type: "accepted", attemptId, epoch: 1 }, Date.now());
  expect(await store.applyProbeReport(attemptId, 1, PROBE_REPORT, Date.now())).toMatchObject({ kind: "accepted" });
  const plan = await rootPlan(evenRanges(segments), keyPrefix);
  expect(await store.applyLongMediaPlan(plan)).toMatchObject({ kind: "accepted", complete: true });
  expect(await store.transition({ type: "planAck", hasRunnableSegments: true }, Date.now())).toMatchObject({ snapshot: { phase: "running" } });
  return plan;
}

/**
 * A plan that replaces one oversize segment with its two halves.
 * @param parent - The segment being replaced, as the plan that made it carried it.
 * @param expectedVersion - The plan revision the caller observed.
 * @param tag - Makes the mutation, grants and keys unique to this split.
 * @returns The split plan.
 */
export async function splitPlan(
  parent: LongMediaPlanRequest["intervals"][number],
  expectedVersion: number,
  tag: string,
): Promise<LongMediaPlanRequest> {
  const input = PROBE_REPORT.mediaInputs[0]!;
  const start = BigInt(parent.core.startUs);
  const end = BigInt(parent.core.endUs);
  const middle = String(start + (end - start) / 2n);
  const intervals = [
    { startUs: parent.core.startUs, endUs: middle },
    { startUs: middle, endUs: parent.core.endUs },
  ].map(({ startUs, endUs }) => ({
    id: `${input.mediaInputId}:${startUs}:${endUs}`,
    mediaInputId: input.mediaInputId,
    descriptor: input.descriptor,
    core: { startUs, endUs },
    decode: { startUs, endUs },
    mode: "prepare" as const,
  }));
  return {
    expectedVersion,
    mutationId: `split-${tag}`,
    requiredMediaInputs: PROBE_REPORT.mediaInputs,
    requiredMediaInputsDigest: await computeLongMediaInputsDigest(SOURCE.sha256, PROFILE_VERSION, PROBE_REPORT.mediaInputs),
    mediaInputId: input.mediaInputId,
    parentId: parent.id,
    intervals,
    grants: intervals.map((segment, index) => ({
      segmentId: segment.id,
      candidateId: `candidate-${tag}-${index}`,
      grantId: `grant-${tag}-${index}`,
      storageKey: `understand/${tag}-${index}.mp3`,
    })),
  };
}

/**
 * Mark the given segment encoding and then oversize, as a Container report does.
 * @param store - The job's store.
 * @param segmentId - The segment.
 */
async function encodeOversize(store: LongMediaJobStore, segmentId: string): Promise<void> {
  const marked = await store.markPlannedSegmentsEncoding(1);
  expect(marked.map((segment) => segment.id)).toEqual([segmentId]);
  expect(await store.applyCurrentSegmentEvent(segmentId, { type: "oversize" })).toMatchObject({ kind: "accepted", status: "oversize" });
}

/**
 * The status of each segment by id.
 * @param store - The job's store.
 * @returns The statuses.
 */
async function statuses(store: LongMediaJobStore): Promise<Record<string, string>> {
  return Object.fromEntries((await store.readSegments()).map((segment) => [segment.id, segment.status]));
}

/**
 * The contract.
 * @param name - The branch.
 * @param harness - Its run.
 */
export function longMediaStoreContract(name: string, harness: () => Promise<LongMediaStoreHarness>): void {
  describe(`the long-media store on ${name}`, () => {
    it("TLM-03: the store's SQLite text (? placeholders, INSERT OR IGNORE, a ? inside a string literal) runs unchanged and answers as SQLite does", async () => {
      const h = await harness();
      const jobId = `tlm03-${crypto.randomUUID()}:source-0`;
      const answers = await h.withJob(jobId, ({ transactions }) =>
        transactions.transaction(jobId, async (tx) => {
          const insert = "INSERT OR IGNORE INTO long_media_cancelled_before_submit (job_id, cancelled_at) VALUES (?, ?)";
          const first = await tx.run(insert, jobId, 5);
          const second = await tx.run(insert, jobId, 6);
          const select = "SELECT job_id, cancelled_at, 'a?b' AS literal FROM long_media_cancelled_before_submit WHERE job_id = ? AND cancelled_at >= ? AND cancelled_at <= ?";
          const inside = await tx.all<{ job_id: string; cancelled_at: number; literal: string }>(select, jobId, 1, 9);
          const outside = await tx.all(select, jobId, 6, 9);
          const one = await tx.one<{ literal: string }>("SELECT '?' AS literal, job_id FROM long_media_cancelled_before_submit WHERE job_id = ?", jobId);
          return { first, second, inside, outside, one };
        }),
      );
      expect(answers.first).toBe(1);
      expect(answers.second).toBe(0);
      expect(answers.inside).toEqual([{ job_id: jobId, cancelled_at: 5, literal: "a?b" }]);
      expect(answers.outside).toEqual([]);
      expect(answers.one).toMatchObject({ literal: "?", job_id: jobId });
    });

    it("TLM-08: two claims of one segment's write permit at once: exactly one gets the permit, the other null, and the key has one permit row", async () => {
      const h = await harness();
      const jobId = `tlm08-${crypto.randomUUID()}:source-0`;
      const plan = await h.withJob(jobId, async ({ store }) => {
        const planned = await plannedJob(store, jobId);
        expect(await store.markPlannedSegmentsEncoding(1)).toHaveLength(1);
        return planned;
      });
      const storageKey = plan.grants[0]!.storageKey;
      const claims = await Promise.all([
        h.withJob(jobId, ({ store }) => store.claimSegmentWritePermit(storageKey)),
        h.withJob(jobId, ({ store }) => store.claimSegmentWritePermit(storageKey)),
      ]);
      expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
      expect(claims.filter((claim) => claim === null)).toHaveLength(1);
      expect(claims.find((claim) => claim !== null)).toMatchObject({ segmentId: plan.intervals[0]!.id, storageKey, expectedVersion: 1 });
      const permits = await h.withJob(jobId, ({ transactions }) =>
        transactions.transaction(jobId, (tx) =>
          tx.all<{ storage_key: string }>("SELECT storage_key FROM long_media_write_permits WHERE job_id = ? AND storage_key = ?", jobId, storageKey)),
      );
      expect(permits).toHaveLength(1);
    });

    it("a stop decided for one attempt is applied in one transaction, and only while that attempt is the job's latest", async () => {
      const h = await harness();
      const jobId = `tlm10-${crypto.randomUUID()}:source-0`;
      const result = await h.withJob(jobId, async ({ store, transactions }) => {
        await plannedJob(store, jobId);
        const probe = (await store.latestAttempt())!;
        let opened = 0;
        const counted: LongMediaTransactions = {
          transaction: (id, body) => {
            opened += 1;
            return transactions.transaction(id, body);
          },
        };
        const stale = await new LongMediaJobStore(counted, jobId).stopAttempt("not-the-latest", Date.now());
        const staleOpened = opened;
        const afterStale = await store.latestAttempt();
        const applied = await new LongMediaJobStore(counted, jobId).stopAttempt(probe.attemptId, Date.now());
        return { stale, staleOpened, afterStale, probe, applied, opened, after: await store.latestAttempt() };
      });
      expect(result.stale).toBe(false);
      expect(result.staleOpened).toBe(1);
      expect(result.afterStale).toEqual(result.probe);
      expect(result.applied).toBe(true);
      expect(result.opened).toBe(2);
      expect(result.after?.phase).toBe("stopping");
    });

    it("a container stop is released in one transaction, leaving the job as the stop, gone, acknowledgements and stopped one by one do", async () => {
      const h = await harness();
      const stepped = `tlm09a-${crypto.randomUUID()}:source-0`;
      const released = `tlm09b-${crypto.randomUUID()}:source-0`;
      const read = async (store: LongMediaJobStore): Promise<unknown> => ({
        report: await store.report(),
        attempt: await store.latestAttempt(),
        effects: (await store.pendingEffectRecords()).map((record) => record.effect),
        attemptEffects: (await store.pendingAttemptEffects()).map((record) => record.effect),
      });
      const before = await h.withJob(stepped, async ({ store }) => {
        await plannedJob(store, stepped);
        const attempt = (await store.latestAttempt())!;
        await store.applyAttemptEvent({ type: "stop" }, Date.now());
        await store.applyAttemptEvent({ type: "gone", attemptId: attempt.attemptId, epoch: attempt.epoch }, Date.now());
        await store.acknowledgeAttemptEffect(attempt.epoch, attempt.attemptId, "destroy");
        for (const effect of await store.pendingEffectRecords()) {
          if (effect.effect === "stopContainer" || effect.effect === "checkContainerStopped") await store.acknowledgeEffect(effect.revision, effect.effect);
        }
        await store.transition({ type: "stopped" }, Date.now());
        return read(store);
      });
      const after = await h.withJob(released, async ({ store, transactions }) => {
        await plannedJob(store, released);
        let opened = 0;
        const counted: LongMediaTransactions = {
          transaction: (jobId, body) => {
            opened += 1;
            return transactions.transaction(jobId, body);
          },
        };
        await new LongMediaJobStore(counted, released).releaseStoppedContainer(Date.now());
        return { opened, state: await read(store) };
      });
      expect(after.opened).toBe(1);
      const sameJob = (value: unknown, jobId: string): unknown => JSON.parse(JSON.stringify(value).replaceAll(jobId, "JOB").replaceAll(jobId.split(":")[0]!, "OPERATION").replace(/"(updatedAt|[a-zA-Z]*At)":\d+/g, '"$1":0'));
      expect(sameJob(after.state, released)).toEqual(sameJob(before, stepped));
    });

    it("inner#2457: a split of an oversize segment is accepted while the job runs, and the job keeps running", async () => {
      const h = await harness();
      const jobId = `lm2457a-${crypto.randomUUID()}:source-0`;
      const result = await h.withJob(jobId, async ({ store }) => {
        const root = await plannedJob(store, jobId);
        const parent = root.intervals[0]!;
        await encodeOversize(store, parent.id);
        const split = await splitPlan(parent, 1, "a");
        return { answer: await store.applyLongMediaPlan(split), split, statuses: await statuses(store), phase: (await store.report())?.phase };
      });
      expect(result.answer).toEqual({ kind: "accepted", revision: 2, complete: true });
      expect(result.phase).toBe("running");
      expect(result.statuses).toEqual({
        [result.split.parentId!]: "superseded",
        [result.split.intervals[0]!.id]: "planned",
        [result.split.intervals[1]!.id]: "planned",
      });
    });

    it("inner#2457: a half that is oversize again is split again while the job runs", async () => {
      const h = await harness();
      const jobId = `lm2457b-${crypto.randomUUID()}:source-0`;
      const result = await h.withJob(jobId, async ({ store }) => {
        const root = await plannedJob(store, jobId);
        await encodeOversize(store, root.intervals[0]!.id);
        const first = await splitPlan(root.intervals[0]!, 1, "b1");
        expect(await store.applyLongMediaPlan(first)).toMatchObject({ kind: "accepted", revision: 2 });
        await encodeOversize(store, first.intervals[0]!.id);
        const second = await splitPlan(first.intervals[0]!, 2, "b2");
        return { answer: await store.applyLongMediaPlan(second), first, second, statuses: await statuses(store) };
      });
      expect(result.answer).toEqual({ kind: "accepted", revision: 3, complete: true });
      expect(result.statuses).toMatchObject({
        [result.first.intervals[0]!.id]: "superseded",
        [result.first.intervals[1]!.id]: "planned",
        [result.second.intervals[0]!.id]: "planned",
        [result.second.intervals[1]!.id]: "planned",
      });
    });

    it("inner#2457: a split while another segment is encoding leaves that segment encoding", async () => {
      const h = await harness();
      const jobId = `lm2457c-${crypto.randomUUID()}:source-0`;
      const result = await h.withJob(jobId, async ({ store }) => {
        const root = await plannedJob(store, jobId, 2, 2);
        expect(await store.markPlannedSegmentsEncoding(2)).toHaveLength(2);
        const [parent, sibling] = root.intervals;
        expect(await store.applyCurrentSegmentEvent(parent!.id, { type: "oversize" })).toMatchObject({ kind: "accepted" });
        const split = await splitPlan(parent!, 1, "c");
        return { answer: await store.applyLongMediaPlan(split), sibling: sibling!.id, statuses: await statuses(store), phase: (await store.report())?.phase };
      });
      expect(result.answer).toMatchObject({ kind: "accepted", revision: 2 });
      expect(result.phase).toBe("running");
      expect(result.statuses[result.sibling]).toBe("encoding");
    });

    it("inner#2457: while the job runs, a resent split is replayed, a second split on the same revision is stale, a parent that is not oversize is a conflict, and a root plan is stale", async () => {
      const h = await harness();
      const jobId = `lm2457d-${crypto.randomUUID()}:source-0`;
      const result = await h.withJob(jobId, async ({ store }) => {
        const root = await plannedJob(store, jobId, 2, 1);
        const [parent, other] = root.intervals;
        await encodeOversize(store, parent!.id);
        const split = await splitPlan(parent!, 1, "d");
        const accepted = await store.applyLongMediaPlan(split);
        const replayed = await store.applyLongMediaPlan(split);
        const sameRevision = await store.applyLongMediaPlan({ ...(await splitPlan(other!, 1, "d2")) });
        const notOversize = await store.applyLongMediaPlan(await splitPlan(other!, 2, "d3"));
        const secondRoot = await store.applyLongMediaPlan({ ...(await rootPlan(evenRanges(1), "understand/again")), expectedVersion: 2, mutationId: "root-plan-again" });
        return { accepted, replayed, sameRevision, notOversize, secondRoot };
      });
      expect(result.accepted).toMatchObject({ kind: "accepted", revision: 2 });
      expect(result.replayed).toMatchObject({ kind: "replayed", revision: 2 });
      expect(result.sameRevision).toEqual({ kind: "stale" });
      expect(result.notOversize).toEqual({ kind: "conflict" });
      expect(result.secondRoot).toEqual({ kind: "stale" });
    });

    it("inner#2457: a /run while every encoder slot is taken leaves the job and its message fingerprint unchanged", async () => {
      const h = await harness();
      const jobId = `lm2457f-${crypto.randomUUID()}:source-0`;
      const result = await h.withJob(jobId, async ({ store }) => {
        await plannedJob(store, jobId, 3, 1);
        await store.transition({ type: "containerStarted" }, Date.now());
        expect(await store.markPlannedSegmentsEncoding(1)).toHaveLength(1);
        const before = await store.announcementFacts();
        // What `startMediaSegments` does for each `/run`.
        await store.transition({ type: "planAck", hasRunnableSegments: true }, Date.now());
        const marked = await store.markPlannedSegmentsEncoding(1);
        return { before, after: await store.announcementFacts(), marked };
      });
      expect(result.marked).toEqual([]);
      expect(result.after?.fingerprint).toBe(result.before?.fingerprint);
    });

    it("inner#2457: once the job is ending, a split is stale", async () => {
      const h = await harness();
      const jobId = `lm2457e-${crypto.randomUUID()}:source-0`;
      const answer = await h.withJob(jobId, async ({ store }) => {
        const root = await plannedJob(store, jobId);
        await encodeOversize(store, root.intervals[0]!.id);
        await store.transition({ type: "fatal" }, Date.now());
        return store.applyLongMediaPlan(await splitPlan(root.intervals[0]!, 1, "e"));
      });
      expect(answer).toEqual({ kind: "stale" });
    });
  });
}
