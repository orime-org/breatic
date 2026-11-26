// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pk_ instance's body (#1532 design 4.6, 4.10, F10).
 *
 * One step, `peaks`: when a peaks file already stands beside the audio it ends
 * without starting a container; otherwise it reads the audio with
 * `readMediaAtEdge({ wantPeaks: true })` and stores the peaks beside it, tried
 * three times in all (`STEP_RETRIES`). It has
 * no waiter and never writes a completion message. It replaces the
 * audio-peaks queue (design item 16).
 */

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { peaksKeyFor } from "@breatic/shared";
import { runPeaks, type PeaksParams } from "@ingest/workflows/peaks-workflow.js";
import { STEP_RETRIES } from "@ingest/workflows/steps.js";
import { announce } from "@ingest/workflows/announce.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { containerAnswering } from "../../__tests__/helpers/stand-in-container.js";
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
  return { storageKey, contentType: "audio/mpeg", deadlineAt: Date.now() + 7_200_000 };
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

    expect(step.names()).toEqual(["peaks"]);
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

  it("never writes a completion message", async () => {
    const run = containerAnswering(SONG, null, null, PEAKS_BYTES);
    const wf = workflowEnv({ MEDIA: run.media });
    const storageKey = await storedSong();

    await runPeaks(wf.env, eventFor(paramsFor(storageKey), await expectedInstanceId("pk", storageKey)), new FakeStep() as never);

    expect(announced).not.toHaveBeenCalled();
  });
});
