// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The md_ instance and the route that starts one (inner#2379 design 9).
 *
 * Our worker's sweep asks `POST /media-measures` for one more read of an
 * asset whose media could not be read when it was stored. The instance reads
 * as an upload's `measure` step does, with the same three tries, and writes
 * an `asset_media` message with no waiter; a read that still fails writes
 * nothing, and the asset's next due time asks again. Its id is computed from
 * the key and that due time, so a repeated request meets the first instance
 * and the next due time starts a new one.
 */

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { completionMessageSchema } from "@breatic/shared";
import { NOTHING_FOUND, type ProbeReport } from "@ingest/media-metadata.js";
import { announce } from "@ingest/workflows/announce.js";
import { runMediaMeasure, type MediaMeasureParams } from "@ingest/platform/cloudflare/media-measure-workflow.js";
import { STEP_RETRIES } from "@ingest/workflows/steps.js";
import { containerAnswering, containerFailingFirst } from "../../__tests__/helpers/stand-in-container.js";
import { FakeStep, eventFor } from "./helpers/fake-step.js";
import { expectedInstanceId, workflowsUnavailable } from "./helpers/fake-workflow.js";
import { send, workflowEnv } from "./helpers/workflow-env.js";

vi.mock("@ingest/workflows/announce.js", () => ({ announce: vi.fn() }));

const announced = vi.mocked(announce);

const FILM: ProbeReport = {
  durationSeconds: 12.5,
  streams: [{ index: 0, codecType: "video", codecName: "h264", width: 1920, height: 1080, attachedPic: false }],
};
const SOUND_ONLY: ProbeReport = {
  durationSeconds: 3.5,
  streams: [{ index: 0, codecType: "audio", codecName: "aac", width: null, height: null, attachedPic: false }],
};
const COVER_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const DUE_AT = 1_790_000_000_000;

/**
 * The params of one read of a fresh video key.
 * @returns The params.
 */
function filmParams(): MediaMeasureParams {
  const storageKey = `video/2026-12-22/${crypto.randomUUID()}.mp4`;
  return { storageKey, contentType: "video/mp4", coverKey: storageKey.replace(".mp4", "_cover.png"), budgetMs: 7_200_000 };
}

/** What `announce` was handed, in order. */
function messages(): { dedupeKey: string; body: Record<string, unknown> }[] {
  return announced.mock.calls.map((call) => call[1] as { dedupeKey: string; body: Record<string, unknown> });
}

beforeEach(() => {
  announced.mockReset();
  announced.mockResolvedValue(undefined);
});

describe("an md_ instance", () => {
  it("reads with an upload's three tries and writes the numbers and the cover", async () => {
    const run = containerFailingFirst(2, containerAnswering(FILM, COVER_BYTES));
    const wf = workflowEnv({ MEDIA: run.media });
    const params = filmParams();
    const step = new FakeStep();

    await runMediaMeasure(wf.env, eventFor(params, "md_1"), step as never);

    expect(step.names()).toEqual(["deadline", "measure", "announce"]);
    expect(step.call("measure")?.config?.retries).toEqual(STEP_RETRIES);
    expect(run.asks).toBe(3);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.dedupeKey).toBe("md_1:asset_media");
    expect(messages()[0]?.body).toMatchObject({
      kind: "asset_media",
      objectId: params.storageKey,
      source: "md_1",
      status: "done",
      contentType: "video/mp4",
      media: { width: 1920, height: 1080, durationSeconds: 12.5 },
      cover: { storageKey: params.coverKey, sizeBytes: COVER_BYTES.byteLength },
    });
    expect(messages()[0]?.body.waiter).toBeUndefined();
    expect(completionMessageSchema.safeParse(messages()[0]?.body).success).toBe(true);
  });

  it("says so when the file holds nothing to read, which settles it", async () => {
    const run = containerFailingFirst(0, containerAnswering(NOTHING_FOUND, null));
    const wf = workflowEnv({ MEDIA: run.media });

    await runMediaMeasure(wf.env, eventFor(filmParams(), "md_2"), new FakeStep() as never);

    expect(run.asks).toBe(1);
    expect(messages()[0]?.body).toMatchObject({ media: { width: null, height: null, durationSeconds: null }, cover: null });
  });

  it("writes the numbers, saying the cover is still owed, once the system ended all three cuts", async () => {
    const run = containerFailingFirst(0, containerAnswering(FILM, null, null, null, true));
    const wf = workflowEnv({ MEDIA: run.media });

    const outcome = await runMediaMeasure(wf.env, eventFor(filmParams(), "md_5"), new FakeStep() as never);

    expect(outcome).toBe("failed");
    expect(run.asks).toBe(3);
    expect(messages()[0]?.body).toMatchObject({ media: { width: 1920, height: 1080, durationSeconds: 12.5 }, cover: null, coverMissed: true });
    expect(completionMessageSchema.parse(messages()[0]?.body)).toMatchObject({ coverMissed: true });
  });

  it("writes nothing once three tries failed", async () => {
    const run = containerFailingFirst(Infinity, containerAnswering(FILM, null));
    const wf = workflowEnv({ MEDIA: run.media });

    const outcome = await runMediaMeasure(wf.env, eventFor(filmParams(), "md_3"), new FakeStep() as never);

    expect(outcome).toBe("failed");
    expect(run.asks).toBe(3);
    expect(announced).not.toHaveBeenCalled();
  });

  it("corrects a film's container holding only sound, and starts the waveform no upload started", async () => {
    const wf = workflowEnv({ MEDIA: containerAnswering(SOUND_ONLY, null).media });
    const params = filmParams();

    await runMediaMeasure(wf.env, eventFor(params, "md_4"), new FakeStep() as never);

    expect(messages()[0]?.body).toMatchObject({ contentType: "audio/mp4", media: { durationSeconds: 3.5 } });
    expect(wf.peaks.created.map((c) => c.id)).toEqual([await expectedInstanceId("pk", params.storageKey)]);
  });
});

describe("POST /media-measures", () => {
  const SECRET = { "x-ingest-secret": env.INGEST_SHARED_SECRET };

  /**
   * Ask for one more read.
   * @param e - The bindings.
   * @param body - The request body.
   * @param headers - The headers.
   * @returns The answer.
   */
  function ask(e: Parameters<typeof send>[0], body: unknown, headers: Record<string, string> = SECRET): Promise<Response> {
    return send(e, new Request("https://ingest.example.com/media-measures", { method: "POST", headers, body: JSON.stringify(body) }));
  }

  it("creates the instance named by the key and the due time, once however often it is asked", async () => {
    const wf = workflowEnv();
    const params = filmParams();
    const expected = await expectedInstanceId("md", `${params.storageKey}:${DUE_AT}`);

    const answers = [await ask(wf.env, { ...params, dueAt: DUE_AT }), await ask(wf.env, { ...params, dueAt: DUE_AT })];

    expect(answers.map((a) => a.status)).toEqual([202, 202]);
    expect(await answers[0]!.json()).toEqual({ instanceId: expected });
    expect(new Set(wf.measures.created.map((c) => c.id))).toEqual(new Set([expected]));
    expect(wf.measures.created[0]?.params).toEqual(params);
  });

  it("starts another instance at the next due time", async () => {
    const wf = workflowEnv();
    const params = filmParams();

    await ask(wf.env, { ...params, dueAt: DUE_AT });
    await ask(wf.env, { ...params, dueAt: DUE_AT + 1 });

    expect(new Set(wf.measures.created.map((c) => c.id)).size).toBe(2);
  });

  it("answers 401 without the shared secret", async () => {
    const wf = workflowEnv();
    expect((await ask(wf.env, { ...filmParams(), dueAt: DUE_AT }, {})).status).toBe(401);
    expect(wf.measures.created).toEqual([]);
  });

  it.each(["storageKey", "contentType", "dueAt", "budgetMs"])("answers 400 without %s", async (field) => {
    const wf = workflowEnv();
    expect((await ask(wf.env, { ...filmParams(), dueAt: DUE_AT, [field]: undefined })).status).toBe(400);
  });

  it("answers 503 when the platform refuses the create", async () => {
    const wf = workflowEnv();
    (wf.measures.binding as { createBatch: unknown }).createBatch = () => Promise.reject(workflowsUnavailable());
    expect((await ask(wf.env, { ...filmParams(), dueAt: DUE_AT })).status).toBe(503);
  });
});
