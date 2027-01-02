// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { audioBitrates, isRemade, mediaRefusals, nextLongEdge, pictureLongEdge, type MediaFacts, type MediaParam } from "@shared/media-limits.js";

const IMAGE: MediaParam = {
  accepts: "image", type: "list", containers: ["jpg", "png"], max_bytes: 30_000_000,
  min_side: 300, max_side: 6000, max_pixels: 36_000_000, max_ratio: 2.5,
};
const VIDEO: MediaParam = {
  accepts: "video", type: "list", containers: ["mp4", "mov"], max_bytes: 50_000_000,
  min_side: 256, max_side: 5760, min_pixels: 407_696, max_pixels: 8_847_360, max_ratio: 2.5,
};
const AUDIO: MediaParam = { accepts: "audio", type: "list", containers: ["wav", "mp3"], max_bytes: 15_000_000 };
const fine: MediaFacts = { width: 1280, height: 720, bytes: 1_000_000, mimeType: "video/mp4" };
const picture: MediaFacts = { width: 1280, height: 720, bytes: 1_000_000, mimeType: "image/png" };

/** The limits one file breaks, by what each measures. */
const broken = (spec: MediaParam, facts: MediaFacts): (string | undefined)[] =>
  mediaRefusals({ files: spec }, { files: ["u"] }, { u: facts }).map((one) => one.media?.measure);

describe("mediaRefusals", () => {
  it("lets through a file within every limit, standing exactly on it included", () => {
    expect(broken(VIDEO, fine)).toEqual([]);
    expect(broken(VIDEO, { ...fine, bytes: 50_000_000 })).toEqual([]);
    expect(broken(IMAGE, { ...picture, width: 750, height: 300 })).toEqual([]);
    expect(broken(AUDIO, { bytes: 15_000_000, mimeType: "audio/mpeg" })).toEqual([]);
  });

  it("refuses a picture too small or too elongated, and leaves one too large or of another format to be prepared", () => {
    expect(broken(IMAGE, { ...picture, width: 299, height: 400 })).toEqual(["side"]);
    expect(broken(IMAGE, { ...picture, width: 1000, height: 399 })).toEqual(["ratio"]);
    expect(broken({ ...IMAGE, min_side: undefined, min_pixels: 262_144 }, { ...picture, width: 500, height: 500 })).toEqual(["pixels"]);
    expect(broken(IMAGE, { width: 9000, height: 6000, bytes: 90_000_000, mimeType: "image/webp" })).toEqual([]);
  });

  it("refuses a picture whose smaller copy would be under the least side", () => {
    const style: MediaParam = { accepts: "image", type: "list", min_side: 256, max_side: 4096, max_pixels: 16_000_000 };
    expect(mediaRefusals({ style_images: style }, { style_images: ["u"] }, { u: { width: 10_000, height: 400 } })[0]?.media)
      .toMatchObject({ measure: "ratio", max: 16, actual: { size: [10_000, 400] } });
    expect(broken(style, { width: 8000, height: 500 })).toEqual([]);
  });

  it("refuses an audio only when no MP3 the model takes can be made of it", () => {
    expect(broken(AUDIO, { mimeType: "audio/mp4", bytes: 1_000_000, duration: 15 })).toEqual([]);
    expect(broken(AUDIO, { mimeType: "audio/wav", bytes: 60_000_000, duration: 340 })).toEqual([]);
    expect(broken(AUDIO, { mimeType: "audio/mp4", bytes: 60_000_000 })).toEqual([]);
    expect(broken(AUDIO, { mimeType: "audio/mp4", bytes: 16_000_000, duration: 3600 })).toEqual(["format", "bytes"]);
    expect(broken({ ...AUDIO, containers: ["wav"] }, { mimeType: "audio/mp4", duration: 5 })).toEqual(["format"]);
  });

  it("refuses a video over any limit, its format first, then its size, then its frame", () => {
    expect(broken(VIDEO, { width: 8000, height: 1000, bytes: 60_000_000, mimeType: "video/webm" })).toEqual(["format", "bytes", "side", "ratio"]);
    expect(broken(VIDEO, { ...fine, width: 3840, height: 2400 })).toEqual(["pixels"]);
    expect(broken(VIDEO, { ...fine, width: 600, height: 400 })).toEqual(["pixels"]);
  });

  it("holds a video to the sizes a model lists, either way up only when listed", () => {
    const spec: MediaParam = { accepts: "video", type: "list", sizes: [[1280, 720], [720, 1280]] };
    expect(broken(spec, fine)).toEqual([]);
    expect(broken(spec, { ...fine, width: 720, height: 1280 })).toEqual([]);
    expect(broken(spec, { ...fine, width: 1920, height: 1080 })).toEqual(["sizes"]);
  });

  it("blocks nothing it does not know: no facts, a missing measure, an undeclared limit, a type with no extension", () => {
    expect(mediaRefusals({ files: VIDEO }, { files: ["u"] }, {})).toEqual([]);
    expect(broken(VIDEO, { bytes: null, width: null, height: null, mimeType: null })).toEqual([]);
    expect(broken(VIDEO, { width: 9000 })).toEqual([]);
    expect(broken({ accepts: "video" }, { width: 9000, height: 1, bytes: 9e9, mimeType: "video/webm" })).toEqual([]);
    expect(broken(VIDEO, { mimeType: "video/ogg" })).toEqual([]);
  });

  it("names the file in its list, and says what it is against the limit", () => {
    const [refusal] = mediaRefusals({ videos: VIDEO }, { videos: ["a", "b"] }, { a: fine, b: { ...fine, bytes: 82_000_000 } });
    expect(refusal?.media).toEqual({ field: "videos", name: "video", item: 2, measure: "bytes", max: 50_000_000, actual: { bytes: 82_000_000 } });
    expect(refusal?.reason).toBe("videos[2]: the file is 82000000 bytes, and the model takes at most 50000000");
  });

  it("gives a file alone in its param no number", () => {
    expect(mediaRefusals({ video: { ...VIDEO, type: undefined } }, { video: "a" }, { a: { ...fine, width: 100 } })[0]?.media?.item).toBeUndefined();
    expect(mediaRefusals({ videos: VIDEO }, { videos: ["a"] }, { a: { ...fine, width: 100 } })[0]?.media?.item).toBeUndefined();
  });

  it("tells a reference picture from the picture a tool works on", () => {
    const pool: MediaParam = { ...IMAGE, type: "list" };
    const long = { a: { width: 6000, height: 400, mimeType: "image/png" } };
    const found = mediaRefusals({ images: pool, reference_images: { accepts: "image", type: "list", joins: "images" } }, { images: ["a"], reference_images: ["a"] }, long);
    expect(found.map((one) => one.media.name)).toEqual(["image", "reference"]);
  });

  it("tells a song from a vocal, which one mode takes side by side", () => {
    const wav: MediaParam = { accepts: "audio", containers: ["wav"] };
    const found = mediaRefusals({ song: wav, vocal: wav, melody: wav }, { song: "a", vocal: "a", melody: "a" }, { a: { mimeType: "audio/mp4" } });
    expect(found.map((one) => one.media.name)).toEqual(["song", "vocal", "audio"]);
  });

  it("judges style pictures that travel in a pool by the pool's limits, under their own name", () => {
    const params = { images: IMAGE, style_images: { accepts: "image", type: "list", joins: "images" } as MediaParam };
    const found = mediaRefusals(params, { images: ["a"], style_images: ["s"] }, { a: picture, s: { ...picture, width: 100 } });
    expect(found.map((one) => one.media?.field)).toEqual(["style_images", "style_images"]);
  });
});

describe("pictureLongEdge", () => {
  it("leaves a picture the model takes as it is", () => {
    expect(pictureLongEdge(IMAGE, picture)).toBeNull();
    expect(pictureLongEdge({ accepts: "image" }, { width: 20000, height: 20000, bytes: 1e9, mimeType: "image/webp" })).toBeNull();
    expect(pictureLongEdge(IMAGE, {})).toBeNull();
  });

  it("keeps the size of one only its format or its bytes stop", () => {
    expect(pictureLongEdge(IMAGE, { ...picture, mimeType: "image/webp" })).toBe(1280);
    expect(pictureLongEdge(IMAGE, { ...picture, bytes: 30_000_001 })).toBe(1280);
  });

  it("scales one too large to the longest side and the pixels the model takes", () => {
    expect(pictureLongEdge(IMAGE, { ...picture, width: 8000, height: 4000 })).toBe(6000);
    const edge = pictureLongEdge({ accepts: "image", max_pixels: 1_000_000 }, { ...picture, width: 2000, height: 1000 })!;
    expect(edge * Math.ceil(edge / 2)).toBeLessThanOrEqual(1_000_000);
    expect(edge).toBeGreaterThan(1400);
  });

  it("starts from the model's own ceiling when the picture's size is not known", () => {
    expect(pictureLongEdge(IMAGE, { bytes: 40_000_000 })).toBe(6000);
    expect(pictureLongEdge({ accepts: "image", max_bytes: 10 }, { bytes: 11 })).toBe(4096);
  });

  it("is asked of pictures alone", () => {
    expect(pictureLongEdge(VIDEO, { ...fine, bytes: 9e9 })).toBeNull();
  });
});

describe("nextLongEdge", () => {
  it("shrinks by a quarter, and stops at 1024 pixels or where the short side would fall under the least one", () => {
    expect(nextLongEdge(IMAGE, picture, 4000)).toBe(3000);
    expect(nextLongEdge(IMAGE, picture, 1300)).toBeNull();
    expect(nextLongEdge({ accepts: "image", min_side: 800 }, { width: 4000, height: 1600 }, 2600)).toBeNull();
  });
});

describe("audioBitrates", () => {
  it("is empty for an audio the model takes as it is, and for what is no audio", () => {
    expect(audioBitrates(AUDIO, { mimeType: "audio/mpeg", bytes: 15_000_000, duration: 15 })).toEqual([]);
    expect(audioBitrates(AUDIO, { mimeType: null, bytes: null })).toEqual([]);
    expect(audioBitrates(VIDEO, { mimeType: "audio/mp4" })).toEqual([]);
  });

  it("starts at the best quality that fits the file size the model takes", () => {
    expect(audioBitrates(AUDIO, { mimeType: "audio/mp4", duration: 15 })).toEqual([192, 128, 96, 64]);
    expect(audioBitrates(AUDIO, { mimeType: "audio/mp4", duration: 800 })).toEqual([128, 96, 64]);
    expect(audioBitrates(AUDIO, { mimeType: "audio/mp4", duration: 3600 })).toEqual([]);
  });

  it("makes no copy past what the ingest Worker can hand over, whatever the model takes", () => {
    expect(audioBitrates({ ...AUDIO, max_bytes: undefined }, { mimeType: "audio/mp4", duration: 4000 })).toEqual([]);
  });

  it("tries every quality for an audio of unknown length", () => {
    expect(audioBitrates(AUDIO, { mimeType: "audio/mp4" })).toEqual([192, 128, 96, 64]);
  });
});

describe("limits hold for any file", () => {
  const facts = fc.record({
    width: fc.integer({ min: 1, max: 20_000 }), height: fc.integer({ min: 1, max: 20_000 }),
    bytes: fc.integer({ min: 1, max: 400_000_000 }), mimeType: fc.constantFrom("video/mp4", "video/webm", "image/png", "image/webp"),
  });

  it("a file refused with one measure unknown is refused with it known", () => {
    fc.assert(fc.property(facts, fc.constantFrom("bytes", "mimeType", "width"), fc.constantFrom(IMAGE, VIDEO), (all, hidden, spec) => {
      const less = broken(spec, { ...all, [hidden]: null });
      const whole = broken(spec, all);
      expect(less.every((measure) => whole.includes(measure))).toBe(true);
    }));
  });

  it("a picture that is not refused keeps the least side at the edge it is prepared at", () => {
    const style: MediaParam = { accepts: "image", min_side: 256, max_side: 4096 };
    fc.assert(fc.property(facts, (all) => {
      const image = { ...all, mimeType: "image/png" };
      fc.pre(broken(style, image).length === 0);
      const edge = pictureLongEdge(style, image) ?? Math.max(image.width, image.height);
      expect(Math.round((Math.min(image.width, image.height) * edge) / Math.max(image.width, image.height))).toBeGreaterThanOrEqual(256);
    }));
  });

  it("a picture that is not refused fits at the edge it is prepared at", () => {
    fc.assert(fc.property(facts, (all) => {
      const image = { ...all, mimeType: "image/webp" };
      fc.pre(broken(IMAGE, image).length === 0);
      const edge = pictureLongEdge(IMAGE, image)!;
      const long = Math.max(image.width, image.height);
      const short = Math.round((Math.min(image.width, image.height) * edge) / long);
      expect(edge).toBeLessThanOrEqual(6000);
      expect(edge * short).toBeLessThanOrEqual(36_000_000);
    }));
  });
});

describe("isRemade", () => {
  it.each([
    ["a picture of a stated format", { accepts: "image", containers: ["jpg"] }, true],
    ["a picture of a stated size", { accepts: "image", max_pixels: 100 }, true],
    ["a picture with only a least side", { accepts: "image", min_side: 300 }, false],
    ["an audio of a stated format", { accepts: "audio", containers: ["mp3", "wav"] }, true],
    ["an audio of a model that takes no MP3", { accepts: "audio", containers: ["wav"] }, false],
    ["an audio with no limit", { accepts: "audio" }, false],
    ["a video", { accepts: "video", containers: ["mp4"], max_bytes: 1 }, false],
  ] as const)("holds of %s: %o is %s", (_what, param, remade) => {
    expect(isRemade(param)).toBe(remade);
  });
});
