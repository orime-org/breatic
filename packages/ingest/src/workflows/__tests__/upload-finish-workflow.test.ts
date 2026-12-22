// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The up_ instance's body (inner#2072 design 4.6, F2, F10).
 *
 * `finish` is `finishUpload`: assemble, hash, sniff, turn upright. `measure`
 * then reads a picture's, video's or audio's numbers and cuts its cover, tried
 * three times on its own, so a container that did not start costs neither the
 * upload nor a second assembly (inner#2379). Then `announce` writes the message under the
 * dedupe key instance id + message kind, so a retry of the step or a replay by
 * the engine writes the same key; nothing restarts an instance. Each of these
 * steps has one retry layer of three tries in all (`STEP_RETRIES`), since R2,
 * the outbox and the media container resend nothing themselves. A refusal (type not taken, over capacity) is a
 * `NonRetryableError` and ends as a `refused` message with its reason; other
 * failures, once retries run out, end as `failed`. Avatars and covers
 * (`deferMediaRead`) then read their media numbers and write a second,
 * cumulative message; audio starts a pk_ instance. Everything after the first
 * message is best-effort: it never turns the instance's conclusion into a
 * failure. `run` returns the last message body, which Workflows keeps as the
 * instance's `output`.
 *
 * Bytes land in real R2 through the Worker's own part route; the run is called
 * with a stand-in `step` (helpers/fake-step.ts) and the message writer
 * `announce` replaced, so what each step wrote can be read back.
 */

import { env } from "cloudflare:test";
import { NonRetryableError } from "cloudflare:workflows";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { completionMessageSchema, previewKeyFor } from "@breatic/shared";
import { runUploadFinish, type UploadFinishParams } from "@ingest/workflows/upload-finish-workflow.js";
import { STEP_RETRIES } from "@ingest/workflows/steps.js";
import { announce } from "@ingest/workflows/announce.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { NOTHING_FOUND } from "@ingest/media-metadata.js";
import { buildProbeAnswer } from "@ingest/probe-answer.js";
import { containerAnswering, containerFailingFirst } from "../../__tests__/helpers/stand-in-container.js";
import { FakeStep, eventFor } from "./helpers/fake-step.js";
import { expectedInstanceId } from "./helpers/fake-workflow.js";
import { sendParts, storedHash, workflowEnv, type SentUpload } from "./helpers/workflow-env.js";

vi.mock("@ingest/workflows/announce.js", () => ({ announce: vi.fn() }));

const announced = vi.mocked(announce);

const DEADLINE_AT = Date.now() + 7_200_000;

/** A 1200x800 still picture as ffprobe reports it. */
const STILL: ProbeReport = {
  durationSeconds: null,
  streams: [{ index: 0, codecType: "video", codecName: "png", width: 1200, height: 800, attachedPic: false }],
};

const PREVIEW_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9]);

/** What `announce` was handed, in order. */
function messages(): { dedupeKey: string; body: Record<string, unknown> }[] {
  return announced.mock.calls.map((call) => call[1] as { dedupeKey: string; body: Record<string, unknown> });
}

/**
 * The up_ params our upload-finish task sends for an upload.
 * @param held - The upload whose parts landed.
 * @param over - Params to override.
 * @returns The params.
 */
function paramsFor(held: SentUpload, over: Partial<UploadFinishParams> = {}): UploadFinishParams {
  return {
    storageKey: held.storageKey,
    uploadId: held.uploadId,
    contentType: held.contentType,
    parts: held.parts,
    deadlineAt: DEADLINE_AT,
    budgetMs: 7_200_000,
    limits: null,
    deferMediaRead: false,
    ...over,
  };
}

beforeEach(() => {
  announced.mockReset();
  announced.mockResolvedValue(undefined);
});

describe("an upload that finishes", () => {
  it("runs finish, measure, announce in that order", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const step = new FakeStep();

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never);

    expect(step.names()).toEqual(["finish", "measure", "announce"]);
  });

  it("writes one upload_finished done message carrying the storage report of the stored bytes", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const instanceId = await expectedInstanceId("up", held.storageKey);

    await runUploadFinish(wf.env, eventFor(paramsFor(held), instanceId), new FakeStep() as never);

    expect(messages()).toHaveLength(1);
    const { body } = messages()[0]!;
    expect(body).toMatchObject({
      kind: "upload_finished",
      objectId: held.storageKey,
      source: instanceId,
      status: "done",
      report: {
        storageKey: held.storageKey,
        sha256: await storedHash(held.storageKey),
        sizeBytes: 1024,
        contentType: "video/mp4",
      },
    });
    // Direct registration: an upload's message has no waiter (design 4.2).
    expect(body.waiter).toBeUndefined();
  });

  // Design 4.7: a model run's inline output wakes the generation job its params name.
  it("writes the waiter its params name into the message", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const waiter = { queue: "tasks", jobId: "job-1" };

    await runUploadFinish(wf.env, eventFor(paramsFor(held, { waiter }), await expectedInstanceId("up", held.storageKey)), new FakeStep() as never);

    expect(messages()[0]?.body).toMatchObject({ kind: "upload_finished", status: "done", waiter });
  });

  it("keys the message on instance id and kind", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const instanceId = await expectedInstanceId("up", held.storageKey);

    await runUploadFinish(wf.env, eventFor(paramsFor(held), instanceId), new FakeStep() as never);

    expect(messages()[0]?.dedupeKey).toBe(`${instanceId}:upload_finished`);
  });

  it("gives finish, measure and announce one retry layer of three tries in all", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const step = new FakeStep();

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never);

    expect(STEP_RETRIES).toEqual({ limit: 2, delay: "5 seconds", backoff: "exponential" });
    expect(step.call("finish")?.config?.retries).toEqual(STEP_RETRIES);
    expect(step.call("measure")?.config?.retries).toEqual(STEP_RETRIES);
    expect(step.call("announce")?.config?.retries).toEqual(STEP_RETRIES);
  });

  it("errors the instance after three tries when the message cannot be written", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    announced.mockRejectedValue(new Error("outbox down"));
    const step = new FakeStep();

    await expect(
      runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never),
    ).rejects.toThrow();

    expect(step.call("announce")?.attempts).toBe(3);
  });

  it("returns the last message body, which Workflows keeps as the instance output", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });

    const output = await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)),
      new FakeStep() as never,
    );

    expect(output).toEqual(messages().at(-1)?.body);
  });

  it("writes the same dedupe key when announce is retried within the run", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    announced.mockRejectedValueOnce(new Error("outbox briefly unreachable"));

    await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)),
      new FakeStep() as never,
    );

    expect(messages()).toHaveLength(2);
    expect(messages()[1]?.dedupeKey).toBe(messages()[0]?.dedupeKey);
  });
});

/** A film as ffprobe reports it. */
const FILM: ProbeReport = {
  durationSeconds: 12.5,
  streams: [{ index: 0, codecType: "video", codecName: "h264", width: 1920, height: 1080, attachedPic: false }],
};
/** A film's container holding only sound. */
const SOUND_ONLY: ProbeReport = {
  durationSeconds: 3.5,
  streams: [{ index: 0, codecType: "audio", codecName: "aac", width: null, height: null, attachedPic: false }],
};
const COVER_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

// inner#2379: a container that did not start is not a file without numbers.
describe("a media read that goes wrong", () => {
  /**
   * Finish one mp4 whose media is read by the given container.
   * @param media - The container namespace.
   * @param over - Other params.
   * @returns The steps and the written messages.
   */
  async function finishFilm(media: unknown, over: (key: string) => Partial<UploadFinishParams> = () => ({})): Promise<{ step: FakeStep; key: string }> {
    const wf = workflowEnv({ MEDIA: media });
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const step = new FakeStep();
    await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held, { coverKey: held.storageKey.replace(".mp4", "_cover.png"), ...over(held.storageKey) }), await expectedInstanceId("up", held.storageKey)),
      step as never,
    );
    return { step, key: held.storageKey };
  }

  it.each([1, 2])("is read again after %i containers did not start, and the message is complete", async (times) => {
    const run = containerFailingFirst(times, containerAnswering(FILM, COVER_BYTES));

    const { step, key } = await finishFilm(run.media);

    expect(step.call("finish")?.attempts).toBe(1);
    expect(step.call("measure")?.attempts).toBe(times + 1);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.body).toMatchObject({
      status: "done",
      report: { width: 1920, height: 1080, durationSeconds: 12.5, mediaRead: "read", cover: { storageKey: key.replace(".mp4", "_cover.png") } },
    });
    expect(completionMessageSchema.safeParse(messages()[0]?.body).success).toBe(true);
  });

  it("still finishes the upload, saying the read is owed, once three tries failed", async () => {
    const run = containerFailingFirst(Infinity, containerAnswering(FILM, COVER_BYTES));

    const { step, key } = await finishFilm(run.media);

    expect(run.asks).toBe(3);
    expect(step.names()).toEqual(["finish", "measure", "announce"]);
    expect(messages()[0]?.body).toMatchObject({
      status: "done",
      report: { storageKey: key, sha256: await storedHash(key), width: null, height: null, durationSeconds: null, cover: null, mediaRead: "failed" },
    });
  });

  it("cuts the cover again after the system ended the cut", async () => {
    const missed = (): Response => buildProbeAnswer(FILM, null, null, null, null, null, true);
    const run = containerFailingFirst(1, containerAnswering(FILM, COVER_BYTES), missed);

    const { step } = await finishFilm(run.media);

    expect(step.call("measure")?.attempts).toBe(2);
    expect(messages()[0]?.body).toMatchObject({ report: { width: 1920, mediaRead: "read", cover: { contentType: "image/png" } } });
  });

  it("keeps the numbers and owes the cover once the system ended all three cuts", async () => {
    const run = containerFailingFirst(0, containerAnswering(FILM, null, null, null, true));

    const { step } = await finishFilm(run.media);

    expect(run.asks).toBe(3);
    expect(step.call("measure")?.attempts).toBe(3);
    expect(messages()[0]?.body).toMatchObject({
      status: "done",
      report: { width: 1920, height: 1080, durationSeconds: 12.5, cover: null, mediaRead: "failed" },
    });
  });

  it("asks a container once about a file nothing can read, which settles it", async () => {
    const run = containerFailingFirst(0, containerAnswering(NOTHING_FOUND, null));

    const { step } = await finishFilm(run.media);

    expect(run.asks).toBe(1);
    expect(step.call("measure")?.attempts).toBe(1);
    expect(messages()[0]?.body).toMatchObject({
      status: "done",
      report: { contentType: "video/mp4", width: null, durationSeconds: null, mediaRead: "read" },
    });
  });

  it("registers a film's container holding only sound as audio, and starts its waveform", async () => {
    const wf = workflowEnv({ MEDIA: containerFailingFirst(1, containerAnswering(SOUND_ONLY, null)).media });
    const held = await sendParts(wf.env, { sample: "mp4AudioOnly", contentType: "video/mp4", ext: "mp4" });

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), new FakeStep() as never);

    expect(messages()[0]?.body).toMatchObject({ report: { contentType: "audio/mp4", durationSeconds: 3.5 } });
    expect(wf.peaks.created[0]?.params).toMatchObject({ contentType: "audio/mp4" });
  });

  it.each([
    ["reads again when the cover it cut could not be stored", 1, 2, { mediaRead: "read", cover: { contentType: "image/png" } }],
    ["keeps the numbers and owes the cover once it could not be stored three times", 3, 3, { width: 1920, durationSeconds: 12.5, mediaRead: "failed", cover: null }],
  ])("%s", async (_what, times, attempts, report) => {
    let refusals = times;
    const coverPutFailsOnce = {
      ...bucketMethods(),
      put: (key: string, ...rest: unknown[]) =>
        key.endsWith("_cover.png") && refusals-- > 0
          ? Promise.reject(new Error("R2 is unreachable"))
          : (env.BUCKET.put as (...args: unknown[]) => unknown)(key, ...rest),
    };
    const run = containerAnswering(FILM, COVER_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const step = new FakeStep();

    await runUploadFinish(
      { ...wf.env, BUCKET: coverPutFailsOnce as never },
      eventFor(paramsFor(held, { coverKey: held.storageKey.replace(".mp4", "_cover.png") }), await expectedInstanceId("up", held.storageKey)),
      step as never,
    );

    expect(step.call("measure")?.attempts).toBe(attempts);
    expect(messages()[0]?.body).toMatchObject({ report });
  });

  it("reads an avatar's numbers again, and writes no second message once three tries failed", async () => {
    const recovers = containerFailingFirst(2, containerAnswering(STILL, null, PREVIEW_BYTES));
    const never = containerFailingFirst(Infinity, containerAnswering(STILL, null, PREVIEW_BYTES));
    for (const { media } of [recovers, never]) {
      const wf = workflowEnv({ MEDIA: media });
      const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
      await runUploadFinish(wf.env, eventFor(paramsFor(held, { deferMediaRead: true }), await expectedInstanceId("up", held.storageKey)), new FakeStep() as never);
    }

    expect(messages().map((m) => m.body.kind)).toEqual(["upload_finished", "upload_media", "upload_finished"]);
    expect(messages()[1]?.body).toMatchObject({ media: { width: 1200, height: 800 } });
  });
});

/** The bucket's methods, bound, for a case that replaces one of them. */
function bucketMethods(): Record<string, unknown> {
  return {
    get: env.BUCKET.get.bind(env.BUCKET),
    head: env.BUCKET.head.bind(env.BUCKET),
    put: env.BUCKET.put.bind(env.BUCKET),
    createMultipartUpload: env.BUCKET.createMultipartUpload.bind(env.BUCKET),
    resumeMultipartUpload: env.BUCKET.resumeMultipartUpload.bind(env.BUCKET),
  };
}

describe("an upload that is no media (inner#2379)", () => {
  it("is not measured, and says nothing about a media read", async () => {
    const run = containerFailingFirst(0, containerAnswering(NOTHING_FOUND, null));
    const wf = workflowEnv({ MEDIA: run.media });
    const held = await sendParts(wf.env, { sample: "glb", contentType: "model/gltf-binary", ext: "glb" });
    const step = new FakeStep();

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never);

    expect(step.names()).toEqual(["finish", "announce"]);
    expect(run.asks).toBe(0);
    expect(messages()[0]?.body).toMatchObject({ status: "done", report: { contentType: "model/gltf-binary" } });
    expect(messages()[0]?.body.report).not.toHaveProperty("mediaRead");
  });
});

describe("an upload that cannot finish", () => {
  it("refuses bytes of a kind we do not take with a NonRetryableError, not retried", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "nothing", contentType: "video/mp4", ext: "mp4" });
    const step = new FakeStep();

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never);

    const finish = step.call("finish");
    expect(finish?.attempts).toBe(1);
    expect(finish?.thrown[0]).toBeInstanceOf(NonRetryableError);
  });

  it("writes a refused message naming unsupported_type, through announce", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "nothing", contentType: "video/mp4", ext: "mp4" });
    const instanceId = await expectedInstanceId("up", held.storageKey);
    const step = new FakeStep();

    const output = await runUploadFinish(wf.env, eventFor(paramsFor(held), instanceId), step as never);

    expect(step.names()).toEqual(["finish", "announce"]);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.body).toMatchObject({
      kind: "upload_finished",
      objectId: held.storageKey,
      source: instanceId,
      status: "refused",
      reason: "unsupported_type",
    });
    expect(output).toEqual(messages()[0]?.body);
  });

  it("writes a failed message naming assemble_failed once finish's retries run out", async () => {
    // An upload id R2 never opened: assembling fails every time.
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const step = new FakeStep();

    const output = await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held, { uploadId: "never-opened" }), await expectedInstanceId("up", held.storageKey)),
      step as never,
    );

    expect(step.call("finish")?.attempts).toBe(3);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.body).toMatchObject({ status: "failed", reason: "assemble_failed" });
    expect(output).toEqual(messages()[0]?.body);
  });
});

describe("an avatar or cover (deferMediaRead)", () => {
  it("reads media numbers after the first message and writes upload_media with report and numbers", async () => {
    const run = containerAnswering(STILL, null, PREVIEW_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    const instanceId = await expectedInstanceId("up", held.storageKey);
    const step = new FakeStep();

    const output = await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held, { deferMediaRead: true }), instanceId),
      step as never,
    );

    expect(step.names()).toEqual(["finish", "announce", "media-read-deadline", "media-read", "announce-2"]);
    expect(messages().map((m) => m.body.kind)).toEqual(["upload_finished", "upload_media"]);
    expect(messages()[1]?.body).toMatchObject({
      kind: "upload_media",
      objectId: held.storageKey,
      source: instanceId,
      status: "done",
      report: { storageKey: held.storageKey, sha256: await storedHash(held.storageKey) },
      media: { width: 1200, height: 800, durationSeconds: null },
    });
    expect(messages()[1]?.dedupeKey).toBe(`${instanceId}:upload_media`);
    expect(step.call("media-read")?.config?.retries).toEqual(STEP_RETRIES);
    expect(step.call("announce-2")?.config?.retries).toEqual(STEP_RETRIES);
    expect(output).toEqual(messages()[1]?.body);
  });

  it("cuts a picture's preview while reading its numbers, as the media-read queue did", async () => {
    const run = containerAnswering(STILL, null, PREVIEW_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });

    await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held, { deferMediaRead: true }), await expectedInstanceId("up", held.storageKey)),
      new FakeStep() as never,
    );

    expect(run.asked).toMatchObject({ wantPreview: true });
    const preview = await env.BUCKET.get(previewKeyFor(held.storageKey));
    expect(preview).not.toBeNull();
  });

  it("ends done with the first message as output when the second message cannot be written", async () => {
    // Best-effort after the first message (4.4): the conclusion never changes,
    // no failed message is written and the instance does not error.
    const run = containerAnswering(STILL, null, PREVIEW_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    announced.mockImplementation((_env, message) =>
      message.body.kind === "upload_media"
        ? Promise.reject(new Error("outbox down"))
        : Promise.resolve(),
    );

    const output = await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held, { deferMediaRead: true }), await expectedInstanceId("up", held.storageKey)),
      new FakeStep() as never,
    );

    expect(output).toMatchObject({ kind: "upload_finished", status: "done" });
    expect(messages().filter((m) => m.body.status === "failed")).toEqual([]);
  });
});

describe("the deferred media read's deadline", () => {
  /** The two-hour budget of config/node-tasks.yaml `default_budget_ms` (inner#1367). */
  const BUDGET_MS = 7_200_000;
  /** Slack for the time between reading the clock here and in the step. */
  const SLACK_MS = 60_000;

  it("holds media-read to its own start plus the budget, not the upload task's deadline", async () => {
    // After the first message no task row stands behind the read (design 4.6
    // "步骤配置"), so a task close to its end must not cut it short.
    const run = containerAnswering(STILL, null, PREVIEW_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    const params: UploadFinishParams = {
      ...paramsFor(held, { deferMediaRead: true, deadlineAt: Date.now() + 60_000 }),
      budgetMs: BUDGET_MS,
    };
    const step = new FakeStep();
    const before = Date.now();

    await runUploadFinish(wf.env, eventFor(params, await expectedInstanceId("up", held.storageKey)), step as never);

    expect(step.names()).toContain("media-read");
    expect(run.asked?.deadlineAt).toBeGreaterThanOrEqual(before + BUDGET_MS - SLACK_MS);
    expect(step.call("media-read")?.config?.timeout).toBeGreaterThanOrEqual(BUDGET_MS - SLACK_MS);
  });

  // Code outside a step runs again on every replay, so a deadline read off the clock there would move out each time.
  it("keeps the first run's media-read deadline when the engine replays the instance before the read finished", async () => {
    const wf = workflowEnv({ MEDIA: containerAnswering(STILL, null, PREVIEW_BYTES).media });
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    const params: UploadFinishParams = { ...paramsFor(held, { deferMediaRead: true }), budgetMs: BUDGET_MS };
    const instanceId = await expectedInstanceId("up", held.storageKey);
    const started = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(started);
    try {
      const first = new FakeStep();
      await runUploadFinish(wf.env, eventFor(params, instanceId), first as never);

      // An hour later the engine replays it: everything before the read is stored, the read runs again.
      clock.mockReturnValue(started + 3_600_000);
      const run = containerAnswering(STILL, null, PREVIEW_BYTES);
      const replay = new FakeStep(first.succeeded(...first.names().slice(0, first.names().indexOf("media-read"))));
      await runUploadFinish(workflowEnv({ MEDIA: run.media }).env, eventFor(params, instanceId), replay as never);

      expect(run.asked?.deadlineAt).toBe(started + BUDGET_MS);
      expect(replay.call("media-read")?.config?.timeout).toBe(BUDGET_MS - 3_600_000);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("an audio upload", () => {
  it("starts a pk_ instance for the audio's peaks after the first message", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp3", contentType: "audio/mpeg", ext: "mp3" });
    const step = new FakeStep();

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never);

    expect(step.names()).toEqual(["finish", "measure", "announce", "start-peaks"]);
    expect(step.call("start-peaks")?.config?.retries).toEqual(STEP_RETRIES);
    expect(wf.peaks.created.map((c) => c.id)).toEqual([await expectedInstanceId("pk", held.storageKey)]);
    expect(wf.peaks.created[0]?.params).toMatchObject({ storageKey: held.storageKey, budgetMs: 7_200_000 });
  });

  it("still ends done when the pk_ instance cannot be created", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp3", contentType: "audio/mpeg", ext: "mp3" });
    // Every create fails, so platform retries of the step cannot rescue it.
    (wf.peaks.binding as { createBatch: unknown; create: unknown }).createBatch = () =>
      Promise.reject(new Error("Workflows unavailable"));
    (wf.peaks.binding as { createBatch: unknown; create: unknown }).create = () =>
      Promise.reject(new Error("Workflows unavailable"));

    const output = await runUploadFinish(
      wf.env,
      eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)),
      new FakeStep() as never,
    );

    expect(output).toMatchObject({ kind: "upload_finished", status: "done" });
    expect(messages()).toHaveLength(1);
  });

  it("does not start pk_ for a picture", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    const step = new FakeStep();

    await runUploadFinish(wf.env, eventFor(paramsFor(held), await expectedInstanceId("up", held.storageKey)), step as never);

    expect(step.names()).not.toContain("start-peaks");
    expect(wf.peaks.created).toEqual([]);
  });
});
