// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The metadata a cover frame carries, in one spelling for both branches
 * (inner#2181 design 4.3 row 4; test spec OS-07 to OS-10, layer `mf`).
 *
 * Some object stores read custom metadata keys back lowercased (H1), so the keys a finish
 * writes onto a cover become all lowercase on both branches
 * (`durationseconds`, `coverwidth`, `coverheight`, `sourcetype`, with `width`
 * and `height` as they are). A re-delivery reads the lowercase key first and
 * falls back to the old spelling, so a cover R2 already holds is read as
 * before. Both sides go through `measureMedia`: the write when the container
 * cuts a frame (`settleCover`), the read when a frame already stands at the
 * cover key (`readStandingCover`).
 */

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import type { ProbeReport } from "@ingest/media-metadata.js";
import { measureMedia } from "@ingest/stored-finish.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { containerAnswering } from "./helpers/stand-in-container.js";

/** What the stand-in container measured. */
const FILM: ProbeReport = {
  durationSeconds: 4.2,
  streams: [{ index: 0, codecType: "video", codecName: "h264", width: 1920, height: 1080, attachedPic: false }],
};

/**
 * The first bytes of a PNG of this size.
 * @param width - What it declares.
 * @param height - What it declares.
 * @returns The bytes.
 */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

/**
 * A fresh source and cover key.
 * @returns The keys.
 */
function keys(): { storageKey: string; coverKey: string } {
  const run = crypto.randomUUID();
  return { storageKey: `video/2026-11-29/${run}.mp4`, coverKey: `video/2026-11-29/${run}_cover.png` };
}

/**
 * Read back what stands at a cover key, without a container.
 * @param coverKey - The key.
 * @returns What a re-delivery answers.
 */
async function standing(coverKey: string): Promise<Awaited<ReturnType<typeof measureMedia>>> {
  return measureMedia({ ...env, store: cloudflareObjectStore(env.BUCKET) }, { storageKey: "video/unused.mp4", contentType: "video/mp4", coverKey, deadlineAt: Date.now() + 7_200_000 });
}

describe("OS-07: the keys a cover is written with", () => {
  it("are all lowercase: width, height, durationseconds, coverwidth, coverheight, sourcetype", async () => {
    const { storageKey, coverKey } = keys();
    const run = containerAnswering(FILM, pngHeader(640, 360));
    await measureMedia({ ...env, MEDIA: run.media, store: cloudflareObjectStore(env.BUCKET) }, { storageKey, contentType: "video/mp4", coverKey, deadlineAt: Date.now() + 7_200_000 });
    const stored = await env.BUCKET.head(coverKey);
    expect(stored?.customMetadata).toEqual({
      width: "1920",
      height: "1080",
      durationseconds: "4.2",
      coverwidth: "640",
      coverheight: "360",
      sourcetype: "video/mp4",
    });
    for (const old of ["durationSeconds", "coverWidth", "coverHeight", "sourceType"]) {
      expect(Object.keys(stored?.customMetadata ?? {})).not.toContain(old);
    }
  });
});

describe("reading a standing cover back", () => {
  it("OS-08: a cover written with the old spelling is read as before", async () => {
    const { coverKey } = keys();
    await env.BUCKET.put(coverKey, pngHeader(640, 360), {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { durationSeconds: "4.2", coverWidth: "640", coverHeight: "360", sourceType: "video/mp4", width: "1920", height: "1080" },
    });
    const answer = await standing(coverKey);
    expect(answer.media.durationSeconds).toBe(4.2);
    expect(answer.cover).toMatchObject({ width: 640, height: 360 });
    expect(answer.contentType).toBe("video/mp4");
  });

  it("OS-09: with both spellings present the lowercase one wins", async () => {
    const { coverKey } = keys();
    await env.BUCKET.put(coverKey, pngHeader(640, 360), {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { durationseconds: "5", durationSeconds: "4.2", sourcetype: "video/mp4", width: "1920", height: "1080" },
    });
    expect((await standing(coverKey)).media.durationSeconds).toBe(5);
  });

  it("OS-10: a cover written with only the lowercase keys is read in full", async () => {
    const { coverKey } = keys();
    await env.BUCKET.put(coverKey, pngHeader(640, 360), {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { durationseconds: "4.2", coverwidth: "640", coverheight: "360", sourcetype: "video/mp4", width: "1920", height: "1080" },
    });
    const answer = await standing(coverKey);
    expect(answer.media).toMatchObject({ width: 1920, height: 1080, durationSeconds: 4.2 });
    expect(answer.cover).toMatchObject({ width: 640, height: 360 });
    expect(answer.contentType).toBe("video/mp4");
  });
});
