// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The long-media job writes completion messages to the waiter it was
 * submitted with (inner#2072 design 4.5, 4.11 "长媒体", state table F11;
 * acceptance 13, 13b, 14).
 *
 * The waiter travels as its own field beside the request and stays out of the
 * request digest (`shared/src/media/long-media-job.ts`), so a resubmission
 * that names another waiter still replays the same job. The job writes a
 * message on `probeOk`, a probe failure, each segment's measured / oversize /
 * fatal / transient, its container stopping and its terminal state, and it
 * now holds a deadline schedule of its own that ends it when the deadline
 * passes.
 *
 * These cases drive the protocol test object bound as `LONG_MEDIA`, which
 * shares the job store with the container class, and read the messages back
 * from the waiter's inbox through `POST /completions/pull`. Each case submits
 * to an inbox of its own.
 */

import { env, createExecutionContext, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { computeLongMediaJobRequestDigest } from "@breatic/shared";
import worker from "@ingest/index.js";

const basePayload = {
  protocolVersion: 1 as const,
  sourceIndex: 0,
  source: { key: "media/source.mp4", sha256: "a".repeat(64), sizeBytes: 1_000_000 },
  profileId: "source-file-v1",
  profileVersion: "source-file-v1",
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
    maxConcurrentSegments: 1,
  },
};

const probeReport = {
  version: 1 as const,
  sourceFingerprint: basePayload.source.sha256,
  selectedVideoStreamIndex: null,
  streams: [{ index: 0, kind: "audio" as const, startUs: "0", endUs: "10000000" }],
  mediaInputs: [
    {
      mediaInputId: "source-audio-0",
      descriptor: { inputKind: "source_file" as const, mediaKind: "audio" as const },
      sourceRange: { startUs: "0", endUs: "10000000" },
    },
  ],
};

/** The one segment a complete plan for the job's ten-second input holds. */
const SEGMENT = {
  id: "source-audio-0:0:10000000",
  mediaInputId: "source-audio-0",
  descriptor: { inputKind: "source_file" as const, mediaKind: "audio" as const },
  core: { startUs: "0", endUs: "10000000" },
  decode: { startUs: "0", endUs: "10000000" },
};

/** One pulled completion message. */
interface Pulled {
  lease_id: string;
  body: { kind: string; waiter?: unknown; objectId: string; source: string; status: string };
}

/**
 * A job of its own, with an inbox waiter of its own.
 * @param name - Tells jobs apart.
 * @param deadlineInMs - How far away its deadline is.
 * @returns The job payload and its waiter.
 */
function job(name: string, deadlineInMs = 60_000) {
  const operationId = `operation-${name}-${crypto.randomUUID()}`;
  return {
    payload: { ...basePayload, jobId: `${operationId}:source-0`, operationId, deadlineAt: Date.now() + deadlineInMs },
    waiter: { inbox: crypto.randomUUID(), key: `turn-1:${name}` },
  };
}

/**
 * Send one authenticated request to the Worker.
 * @param path - The path.
 * @param init - The request.
 * @returns The response.
 */
async function call(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-ingest-secret", env.INGEST_SHARED_SECRET);
  return worker.fetch(new Request(`https://ingest.example.com${path}`, { ...init, headers }), env, createExecutionContext());
}

/**
 * Submit a job, its waiter beside the digested request.
 * @param payload - The job payload.
 * @param waiter - The waiter, or undefined to leave it out.
 * @returns The response.
 */
async function submit(payload: ReturnType<typeof job>["payload"], waiter: unknown): Promise<Response> {
  const body = { ...payload, requestDigest: await computeLongMediaJobRequestDigest(payload) };
  return call("/long-media/jobs", {
    method: "POST",
    body: JSON.stringify(waiter === undefined ? body : { ...body, waiter }),
  });
}

/**
 * Pull and acknowledge what the waiter's inbox holds, waiting a while for it.
 * @param inbox - The waiter's process id.
 * @returns The bodies pulled.
 */
async function drain(inbox: string): Promise<Pulled["body"][]> {
  const outbox = `completions:server:${inbox}`;
  const res = await call("/completions/pull", {
    method: "POST",
    body: JSON.stringify({ outbox, batch_size: 100, visibility_timeout_ms: 60_000, wait_ms: 5_000 }),
  });
  expect(res.status).toBe(200);
  const { messages } = await res.json<{ messages: Pulled[] }>();
  if (messages.length > 0) {
    await call("/completions/ack", {
      method: "POST",
      body: JSON.stringify({ outbox, acks: messages.map(({ lease_id }) => ({ lease_id })), retries: [] }),
    });
  }
  return messages.map(({ body }) => body);
}

/**
 * The test object for a job.
 * @param jobId - Its id.
 * @returns Its stub.
 */
function objectOf(jobId: string) {
  return env.LONG_MEDIA.get(env.LONG_MEDIA.idFromName(jobId));
}

/**
 * Take a submitted job through an accepted probe.
 * @param jobId - The job.
 * @returns Nothing, once the probe is accepted.
 */
async function probe(jobId: string): Promise<void> {
  const stub = objectOf(jobId);
  await stub.startAttempt("probe-attempt", Date.now());
  await stub.applyAttemptEvent({ type: "accepted", attemptId: "probe-attempt", epoch: 1 }, Date.now());
  await stub.applyProbeReport("probe-attempt", 1, probeReport, Date.now());
}

describe("submitting a long-media job with its waiter", () => {
  it("refuses a job that names no waiter", async () => {
    const { payload } = job("no-waiter");
    expect((await submit(payload, undefined)).status).toBe(400);
  });

  it("accepts a job that names its waiter beside the digested request", async () => {
    const { payload, waiter } = job("with-waiter");
    expect((await submit(payload, waiter)).status).toBe(202);
  });

  it("keeps the waiter out of the digest, so the same job under another waiter replays", async () => {
    const { payload, waiter } = job("replay-waiter");
    expect((await submit(payload, waiter)).status).toBe(202);

    const again = await submit(payload, { inbox: crypto.randomUUID(), key: "turn-2:replay-waiter" });

    expect(again.status).toBe(200);
  });
});

describe("the messages a long-media job writes", () => {
  it("writes a long_media message to its waiter's inbox when the probe is accepted", async () => {
    const { payload, waiter } = job("probe-ok");
    await submit(payload, waiter);
    await drain(waiter.inbox);

    await probe(payload.jobId);
    const bodies = await drain(waiter.inbox);

    expect(bodies.length).toBeGreaterThanOrEqual(1);
    expect(bodies.at(-1)).toMatchObject({
      kind: "long_media",
      waiter,
      source: env.LONG_MEDIA.idFromName(payload.jobId).toString(),
    });
  });

  it("writes a message for a segment's oversize report, beside the earlier ones", async () => {
    const { payload, waiter } = job("segment-oversize");
    await submit(payload, waiter);
    await probe(payload.jobId);
    const stub = objectOf(payload.jobId);
    const segment = SEGMENT;
    await stub.seedSegmentPlan([segment], 0);
    await stub.transition({ type: "planAck", hasRunnableSegments: false }, Date.now());
    await stub.applySegmentEvent(segment.id, 0, { type: "run" });
    await drain(waiter.inbox);

    await stub.applySegmentEvent(segment.id, 1, { type: "oversize" });
    const bodies = await drain(waiter.inbox);

    expect(bodies.length).toBeGreaterThanOrEqual(1);
    expect(bodies.at(-1)).toMatchObject({ kind: "long_media", waiter });
  });

  it("writes a stopped message when its container stops while it plans, so the waiter can run it again", async () => {
    const { payload, waiter } = job("plan-stop");
    await submit(payload, waiter);
    const stub = objectOf(payload.jobId);
    // The probe's container is still up when its report moves the job to planning.
    await stub.startAttempt("probe-attempt", Date.now());
    await stub.applyAttemptEvent({ type: "accepted", attemptId: "probe-attempt", epoch: 1 }, Date.now());
    await stub.transition({ type: "containerStarted" }, Date.now());
    await stub.applyProbeReport("probe-attempt", 1, probeReport, Date.now());
    await expect(stub.report()).resolves.toMatchObject({ phase: "planning" });
    await drain(waiter.inbox);

    await stub.transition({ type: "stopped" }, Date.now());
    const bodies = await drain(waiter.inbox);

    expect(bodies.at(-1)).toMatchObject({ kind: "long_media", waiter, status: "stopped" });
  });

  it("writes a terminal message when the job is cancelled", async () => {
    const { payload, waiter } = job("cancelled");
    await submit(payload, waiter);
    await drain(waiter.inbox);

    await call(`/long-media/jobs/${encodeURIComponent(payload.jobId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ deadlineAt: payload.deadlineAt }),
    });
    const bodies = await drain(waiter.inbox);

    expect(bodies.at(-1)).toMatchObject({ kind: "long_media", waiter, status: "cancelled" });
  });
});

// A completion message wakes the waiter as soon as the job changes, so the
// waiter can ask for the next run while the container the job just stopped is
// still shutting down. The attempt has to say so at once, or that run takes
// the dying container for a live one (inner#2072).
describe("a container the job stops itself", () => {
  it("marks the probe's attempt stopping when the accepted probe stops its container, so the next run waits for it to be gone", async () => {
    const { payload, waiter } = job("probe-stop");
    await submit(payload, waiter);
    const stub = objectOf(payload.jobId);
    await stub.startProbe();
    await stub.startAttempt("probe-attempt", Date.now());
    await stub.applyAttemptEvent({ type: "accepted", attemptId: "probe-attempt", epoch: 1 }, Date.now());
    await stub.transition({ type: "containerStarted" }, Date.now());

    const applied = await stub.applyProbeReport("probe-attempt", 1, probeReport, Date.now());

    expect(applied).toMatchObject({ kind: "accepted", lifecycle: { effects: expect.arrayContaining(["stopContainer"]) } });
    expect(await stub.pendingAttemptEffects()).toContainEqual({ epoch: 1, attemptId: "probe-attempt", effect: "destroy" });
    expect(await stub.startAttempt("segment-attempt", Date.now())).toBeNull();

    await stub.applyAttemptEvent({ type: "gone", attemptId: "probe-attempt", epoch: 1 }, Date.now());

    expect(await stub.startAttempt("segment-attempt", Date.now())).toMatchObject({
      state: { attemptId: "segment-attempt", epoch: 2 },
    });
  });

  it("marks the running attempt stopping when a job transition stops its container", async () => {
    const { payload, waiter } = job("transition-stop");
    await submit(payload, waiter);
    const stub = objectOf(payload.jobId);
    await stub.startProbe();
    await stub.startAttempt("probe-attempt", Date.now());
    await stub.applyAttemptEvent({ type: "accepted", attemptId: "probe-attempt", epoch: 1 }, Date.now());
    await stub.transition({ type: "containerStarted" }, Date.now());

    const stopped = await stub.transition({ type: "fatal" }, Date.now());

    expect(stopped?.effects).toContain("stopContainer");
    expect(await stub.pendingAttemptEffects()).toContainEqual({ epoch: 1, attemptId: "probe-attempt", effect: "destroy" });
  });
});

describe("the long-media deadline", () => {
  it("is scheduled when the job is submitted", async () => {
    const { payload, waiter } = job("deadline-scheduled");
    await submit(payload, waiter);

    const alarm = await runInDurableObject(objectOf(payload.jobId), (_instance, state) => state.storage.getAlarm());

    expect(alarm).not.toBeNull();
    expect(alarm).toBeLessThanOrEqual(payload.deadlineAt + 1_000);
  });

  it("ends a job still under way once its deadline passes and tells the waiter", async () => {
    const { payload, waiter } = job("deadline-fires", 500);
    await submit(payload, waiter);
    await drain(waiter.inbox);
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, payload.deadlineAt - Date.now() + 1_100)));

    // Miniflare runs an alarm that has come due on its own, so it may already
    // have run; run it here in case it has not, and judge by the end state.
    await runDurableObjectAlarm(objectOf(payload.jobId));
    const snapshot = await objectOf(payload.jobId).report();
    const bodies = await drain(waiter.inbox);

    expect(["stopping", "expired"]).toContain(snapshot?.phase);
    expect(bodies.at(-1)).toMatchObject({ kind: "long_media", waiter });
  });
});
