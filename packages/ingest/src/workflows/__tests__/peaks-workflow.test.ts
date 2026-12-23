// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pk_ instance's body (inner#2072 design 4.6, 4.10, F10, item 16).
 *
 * Step `peaks`: when a peaks file already stands beside the audio it reads
 * nothing; otherwise it reads the audio with `readMediaAtEdge({ wantPeaks:
 * true })` and stores the peaks beside it, tried three times in all
 * (`STEP_RETRIES`). No task row stands behind it, so it is held to its own
 * deadline: the moment the step starts plus the two-hour budget (inner#1367,
 * main's `budgetDeadlineFrom` in the audio-peaks handler), not the deadline of
 * whoever started it, fixed in step `deadline` so a replay keeps it. Then
 * step `announce` writes a "peaks ready" message
 * with no waiter under instance id + kind, for both new and standing peaks; a
 * read that still fails after its tries writes nothing. It replaces the
 * audio-peaks queue (design item 16).
 */

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { peaksKeyFor } from "@breatic/shared";
import { runPeaks, type PeaksParams } from "@ingest/workflows/peaks-workflow.js";
import { STEP_RETRIES } from "@ingest/workflows/steps.js";
import { announce } from "@ingest/workflows/announce.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { containerAnswering, containerFailingFirst } from "../../__tests__/helpers/stand-in-container.js";
import { FakeStep, eventFor } from "./helpers/fake-step.js";
import { expectedInstanceId } from "./helpers/fake-workflow.js";
import { workflowEnv } from "./helpers/workflow-env.js";

vi.mock("@ingest/workflows/announce.js", () => ({ announce: vi.fn() }));

const announced = vi.mocked(announce);

const PEAKS_BYTES = new TextEncoder().encode('{"version":1,"peaks":[0,128,255]}');
const SONG: ProbeReport = {
  durationSeconds: 61,
  streams: [{ index: 0, codecType: "audio", codecName: "mp3", width: null, height: null, attachedPic: false }],
};

let seq = 0;

/**
 * Put an audio object in the bucket.
 * @returns Its key.
 */
async function storedSong(): Promise<string> {
  const key = `audio/2026-11-19/${seq++}_${crypto.randomUUID()}_song.mp3`;
  await env.BUCKET.put(key, new Uint8Array([0x49, 0x44, 0x33]), { httpMetadata: { contentType: "audio/mpeg" } });
  return key;
}

/**
 * The pk_ params for a key.
 * @param storageKey - The audio's key.
 * @returns The params.
 */
function paramsFor(storageKey: string): PeaksParams {
  return { storageKey, contentType: "audio/mpeg", budgetMs: 7_200_000 };
}

beforeEach(() => {
  announced.mockReset();
  announced.mockResolvedValue(undefined);
});

describe("reading an audio object's peaks", () => {
  it("reads them in one peaks step and stores them beside the audio", async () => {
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    const step = new FakeStep();

    await runPeaks(wf.env, eventFor(paramsFor(storageKey), await expectedInstanceId("pk", storageKey)), step as never);

    expect(step.names()).toEqual(["deadline", "peaks", "announce"]);
    expect(STEP_RETRIES).toEqual({ limit: 2, delay: "5 seconds", backoff: "exponential" });
    expect(step.call("peaks")?.config?.retries).toEqual(STEP_RETRIES);
    expect(run.asked).toMatchObject({ wantPeaks: true });
    const stored = await env.BUCKET.get(peaksKeyFor(storageKey));
    expect(stored).not.toBeNull();
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(PEAKS_BYTES);
  });

  it("starts no container when peaks already stand beside the audio", async () => {
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    await env.BUCKET.put(peaksKeyFor(storageKey), PEAKS_BYTES, { httpMetadata: { contentType: "application/json" } });

    await runPeaks(wf.env, eventFor(paramsFor(storageKey), await expectedInstanceId("pk", storageKey)), new FakeStep() as never);

    expect(run.asked).toBeNull();
  });

  it("writes no message when the read still fails after three tries", async () => {
    // The container answers without peaks for audio that has a length: a failed read.
    const run = containerAnswering(SONG, null, null, null);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    const step = new FakeStep();

    const outcome = await runPeaks(
      wf.env,
      eventFor(paramsFor(storageKey), await expectedInstanceId("pk", storageKey)),
      step as never,
    );

    expect(step.call("peaks")?.attempts).toBe(3);
    expect(outcome).toBe("failed");
    expect(step.names()).not.toContain("announce");
    expect(announced).not.toHaveBeenCalled();
  });
});

describe("audio whose bytes nothing can read (inner#2379)", () => {
  it("asks a container once, writes no message and ends none", async () => {
    const run = containerFailingFirst(0, containerAnswering({ durationSeconds: null, streams: [] }, null));
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    const step = new FakeStep();

    const outcome = await runPeaks(wf.env, eventFor(paramsFor(storageKey), await expectedInstanceId("pk", storageKey)), step as never);

    expect(run.asks).toBe(1);
    expect(outcome).toBe("none");
    expect(announced).not.toHaveBeenCalled();
  });
});

describe("announcing the peaks", () => {
  /** What `announce` was handed, in order. */
  function messages(): { dedupeKey: string; body: Record<string, unknown> }[] {
    return announced.mock.calls.map((call) => call[1] as { dedupeKey: string; body: Record<string, unknown> });
  }

  it("writes one peaks_ready message with no waiter, keyed on instance id and kind, after storing new peaks", async () => {
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    const instanceId = await expectedInstanceId("pk", storageKey);
    const step = new FakeStep();

    await runPeaks(wf.env, eventFor(paramsFor(storageKey), instanceId), step as never);

    expect(step.names()).toEqual(["deadline", "peaks", "announce"]);
    expect(step.call("announce")?.config?.retries).toEqual(STEP_RETRIES);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.dedupeKey).toBe(`${instanceId}:peaks_ready`);
    expect(messages()[0]?.body).toEqual({
      kind: "peaks_ready",
      objectId: storageKey,
      source: instanceId,
      status: "done",
    });
  });

  it("writes the same message when the peaks already stood beside the audio, without reading", async () => {
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    await env.BUCKET.put(peaksKeyFor(storageKey), PEAKS_BYTES, { httpMetadata: { contentType: "application/json" } });
    const instanceId = await expectedInstanceId("pk", storageKey);
    const step = new FakeStep();

    await runPeaks(wf.env, eventFor(paramsFor(storageKey), instanceId), step as never);

    expect(run.asked).toBeNull();
    expect(step.names()).toEqual(["deadline", "peaks", "announce"]);
    expect(messages().map((m) => m.body)).toEqual([
      { kind: "peaks_ready", objectId: storageKey, source: instanceId, status: "done" },
    ]);
  });

  it("errors the instance when the message still cannot be written after three tries (F10)", async () => {
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    announced.mockRejectedValue(new Error("outbox down"));
    const step = new FakeStep();

    await expect(
      runPeaks(wf.env, eventFor(paramsFor(storageKey), await expectedInstanceId("pk", storageKey)), step as never),
    ).rejects.toThrow();
    expect(step.call("announce")?.attempts).toBe(3);
  });
});

describe("the peaks step's deadline", () => {
  /** The two-hour budget of config/node-tasks.yaml `default_budget_ms` (inner#1367). */
  const BUDGET_MS = 7_200_000;
  /** Slack for the time between reading the clock here and in the step. */
  const SLACK_MS = 60_000;

  it("holds the read to the step's start plus the budget, not the deadline of whoever started it", async () => {
    // Started one second before its starter's task ran out (design round-27
    // finding 5): the read must still get its own two hours.
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();
    const params = { ...paramsFor(storageKey), deadlineAt: Date.now() + 1_000, budgetMs: BUDGET_MS } as PeaksParams;
    const step = new FakeStep();
    const before = Date.now();

    await runPeaks(wf.env, eventFor(params, await expectedInstanceId("pk", storageKey)), step as never);

    expect(run.asked?.deadlineAt).toBeGreaterThanOrEqual(before + BUDGET_MS - SLACK_MS);
    expect(step.call("peaks")?.config?.timeout).toBeGreaterThanOrEqual(BUDGET_MS - SLACK_MS);
  });

  // Code outside a step runs again on every replay, so a deadline read off the clock there would move out each time.
  it("keeps the first run's deadline when the engine replays the instance before the read finished", async () => {
    const storageKey = await storedSong();
    const params = { ...paramsFor(storageKey), budgetMs: BUDGET_MS };
    const instanceId = await expectedInstanceId("pk", storageKey);
    const started = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(started);
    try {
      const first = new FakeStep();
      await runPeaks(workflowEnv({ MEDIA: containerAnswering(SONG, null, null, PEAKS_BYTES).media }).env, eventFor(params, instanceId), first as never);
      await env.BUCKET.delete(peaksKeyFor(storageKey));

      // An hour later the engine replays it: everything before the read is stored, the read runs again.
      clock.mockReturnValue(started + 3_600_000);
      const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
      const replay = new FakeStep(first.succeeded(...first.names().slice(0, first.names().indexOf("peaks"))));
      await runPeaks(workflowEnv({ MEDIA: run.media }).env, eventFor(params, instanceId), replay as never);

      expect(run.asked?.deadlineAt).toBe(started + BUDGET_MS);
      expect(replay.call("peaks")?.config?.timeout).toBe(BUDGET_MS - 3_600_000);
    } finally {
      clock.mockRestore();
    }
  });
});
