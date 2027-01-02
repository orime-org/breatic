// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The MP3 a read request makes of an audio its model does not take as it is (inner#2134): stored once beside the audio,
 * under a key the audio's own names.
 */

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { buildProbeAnswer, type ProbeRequest } from "@ingest/probe-answer.js";
import type { MediaReader } from "@ingest/media-read.js";
import { readForAgent } from "@ingest/stored-finish.js";

const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]);
const SOUND = { durationSeconds: 15, streams: [{ index: 0, codecType: "audio", codecName: "aac", width: null, height: null, attachedPic: false }] };
const SPEC = { version: 1 as const, kbps: 192 };

/**
 * Read one audio for its MP3, the container stood in.
 * @param key - The audio's key.
 * @param answer - What the container answers.
 * @returns What the read came to, and what the container was asked.
 */
async function read(key: string, answer: () => Response): Promise<{ result: unknown; asked: ProbeRequest[] }> {
  const asked: ProbeRequest[] = [];
  const reader = {
    setOutboundByHost: () => Promise.resolve(),
    fetch: async (request: Request) => {
      asked.push(await request.json<ProbeRequest>());
      return answer();
    },
  } as unknown as MediaReader;
  const result = await readForAgent(cloudflareObjectStore(env.BUCKET), reader, { storageKey: key, contentType: "audio/mp4", deadlineAt: Date.now() + 60_000, modelAudio: SPEC });
  return { result, asked };
}

describe("a read that makes an MP3 of an audio", () => {
  it("stores it beside the audio, and answers it from there the next time", async () => {
    const key = `audio/model-audio-tests/${crypto.randomUUID()}.m4a`;
    const facts = { sizeBytes: MP3.byteLength, mediaType: "audio/mpeg" };

    const first = await read(key, () => buildProbeAnswer(SOUND, { modelAudio: MP3 }));

    expect(first.asked).toEqual([expect.objectContaining({ modelAudio: SPEC, wantCover: false, wantPeaks: false })]);
    expect(first.result).toMatchObject({ durationSeconds: 15, modelAudio: { outcome: "generated", ...facts } });
    const stored = await env.BUCKET.get(`${key}.model-v1-192k.mp3`);
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(MP3);
    expect(stored!.httpMetadata?.contentType).toBe("audio/mpeg");

    const again = await read(key, () => buildProbeAnswer(SOUND));
    expect(again.asked).toEqual([]);
    expect(again.result).toMatchObject({ modelAudio: { outcome: "existing", ...facts } });
  });

  it.each([
    ["none", "a file with no sound in it", () => buildProbeAnswer({ streams: [], durationSeconds: null })],
    ["failed", "an audio none was made of", () => buildProbeAnswer(SOUND)],
    ["failed", "a container that refused", () => new Response("broke off", { status: 500 })],
  ])("answers %s for %s", async (outcome, _what, answer) => {
    const { result } = await read(`audio/model-audio-tests/${crypto.randomUUID()}.m4a`, answer);
    expect(result).toMatchObject({ modelAudio: { outcome } });
  });
});
