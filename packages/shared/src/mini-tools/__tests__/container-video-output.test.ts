// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a container video tool writes for a transparent source (inner#2261): the output format, the stream-copy case,
 * the seconds of picture it encodes and the longest transparent HDR result under the single-video cap.
 */

import { describe, expect, it } from "vitest";

import {
  containerOutputSeconds,
  containerVideoFormat,
  copiesTransparentVideo,
  miniToolRequestSchema,
  originalVideoTiming,
  proresAlphaMaxSeconds,
  type ContainerOp,
} from "@shared/mini-tools/index.js";

const VIDEO_OPS: readonly ContainerOp[] = ["cut", "join", "crop", "speed", "adjust", "audio_denoise", "stabilize", "hdr"];

describe("containerVideoFormat", () => {
  it("keeps every opaque run in MP4", () => {
    for (const op of VIDEO_OPS) expect(containerVideoFormat(op, false)).toBe("mp4");
  });

  it("writes ProRes MOV only for HDR on a transparent source", () => {
    expect(containerVideoFormat("hdr", true)).toBe("mov");
  });

  it("writes VP9 WebM for every other tool on a transparent source", () => {
    for (const op of VIDEO_OPS.filter((op) => op !== "hdr")) expect(containerVideoFormat(op, true)).toBe("webm");
  });
});

describe("copiesTransparentVideo", () => {
  it("copies a WebM source through crop without a rect and through the video denoise", () => {
    expect(copiesTransparentVideo("crop", { rect: null }, "video/webm")).toBe(true);
    expect(copiesTransparentVideo("audio_denoise", { intensity: 50 }, "video/webm")).toBe(true);
  });

  it("encodes a crop with a rect", () => {
    expect(copiesTransparentVideo("crop", { rect: { x: 0, y: 0, w: 10, h: 10 } }, "video/webm")).toBe(false);
  });

  it("encodes a source that is not WebM", () => {
    expect(copiesTransparentVideo("audio_denoise", { intensity: 50 }, "video/quicktime")).toBe(false);
    expect(copiesTransparentVideo("crop", { rect: null }, "video/mp4")).toBe(false);
  });

  it("encodes every other operation", () => {
    for (const op of ["cut", "join", "speed", "adjust", "stabilize", "hdr"] as const) expect(copiesTransparentVideo(op, {}, "video/webm")).toBe(false);
  });
});

describe("containerOutputSeconds", () => {
  it("counts a cut's range, held to the source", () => {
    expect(containerOutputSeconds("cut", { range: { start: 2, end: 5 } }, 10, [])).toBe(3);
    expect(containerOutputSeconds("cut", { range: { start: 8, end: 30 } }, 10, [])).toBe(2);
  });

  it("counts a speed change's played length", () => {
    expect(containerOutputSeconds("speed", { rate: 2 }, 10, [])).toBe(5);
    expect(containerOutputSeconds("speed", { rate: 0.5 }, 10, [])).toBe(20);
  });

  it("counts every clip of a join", () => {
    expect(containerOutputSeconds("join", { crossfade: 0 }, 10, [4, 6])).toBe(20);
  });

  it("counts the whole source for the other operations", () => {
    for (const op of ["crop", "adjust", "audio_denoise", "stabilize", "hdr"] as const) expect(containerOutputSeconds(op, {}, 10, [])).toBe(10);
  });
});

describe("originalVideoTiming", () => {
  const grid = (frameCount: number, realFrameCount: number) => ({ fps: { numerator: 30, denominator: 1 }, frameCount, realFrameCount });

  it("reads the grid's rate and lengths when the version carries no frame count", () => {
    expect(originalVideoTiming(grid(300, 300), undefined)).toEqual({ seconds: 10, videoSeconds: 10, fps: 30 });
  });

  it("reads the original's rate from its frames over its picture's length", () => {
    // 10 s of a 240 fps original on the 30 fps grid it falls back to.
    expect(originalVideoTiming(grid(300, 300), 2400)).toEqual({ seconds: 10, videoSeconds: 10, fps: 240 });
  });

  it("keeps the picture's length apart from the sound that runs on past it", () => {
    expect(originalVideoTiming(grid(27_000, 1800), 1800)).toEqual({ seconds: 900, videoSeconds: 60, fps: 30 });
  });
});

describe("proresAlphaMaxSeconds", () => {
  it("is the cap over the bytes one second takes at the configured bits per pixel", () => {
    // 1920 × 1080 × 30 fps × 8 bits = 497,664,000 bits a second; 2 GiB is 17,179,869,184 bits.
    expect(proresAlphaMaxSeconds({ width: 1920, height: 1080, fps: 30 }, 8, 2147483648)).toBeCloseTo(34.52, 2);
  });
});

describe("the container request's presentation refs", () => {
  const ref = { toolInputId: "a".repeat(64), planSha256: "b".repeat(64) };
  const base = {
    tool: "video.join",
    project_id: "00000000-0000-4000-8000-000000000001",
    space_id: "00000000-0000-4000-8000-000000000002",
    node_ids: ["00000000-0000-4000-8000-000000000003"],
    params: { crossfade: 0 },
  };

  it("carries a ref on the source and on each clip", () => {
    const parsed = miniToolRequestSchema.safeParse({ ...base, source: { url: "https://cdn.example/a.webm", presentation_ref: ref },
      slots: { clips: [{ url: "https://cdn.example/b.webm", presentation_ref: ref }, { url: "https://cdn.example/c.mp4" }] } });
    expect(parsed.success).toBe(true);
    const data = parsed.data as unknown as { source: { presentation_ref?: unknown }; slots: { clips: { presentation_ref?: unknown }[] } };
    expect(data.source.presentation_ref).toEqual(ref);
    expect(data.slots.clips[0]!.presentation_ref).toEqual(ref);
    expect(data.slots.clips[1]!.presentation_ref).toBeUndefined();
  });

  it("refuses a ref that is not two hashes", () => {
    const parsed = miniToolRequestSchema.safeParse({ ...base, source: { url: "https://cdn.example/a.webm", presentation_ref: { toolInputId: "x", planSha256: "y" } },
      slots: { clips: [{ url: "https://cdn.example/b.webm" }] } });
    expect(parsed.success).toBe(false);
  });
});
