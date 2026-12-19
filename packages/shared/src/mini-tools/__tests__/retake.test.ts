// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The segment retake's span rules (inner#2262 design §4.2, §4.3, §5), shared by the panel and admission: the span is grid
 * frames [start, end) between the model's shortest and longest clip; the head still is the frame before it (frame 0 when it
 * opens the video), the tail still the frame after it (none when it closes the video); the model is asked for whole seconds
 * and the resolution step that covers the picture's area; result frames are spread evenly between the two stills.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { retakeDefaultRange, retakeFrameSlot, retakeRangeCheck, retakeSpanFrames, retakeWithin, type RetakeVideo } from "@shared/mini-tools/index.js";

const LIMITS = { minSeconds: 4, maxSeconds: 30, defaultSeconds: 5, minAspect: 0.4, maxAspect: 2.5 };
const r = (numerator: number, denominator = 1): { numerator: number; denominator: number } => ({ numerator, denominator });
const video = (over: Partial<RetakeVideo> = {}): RetakeVideo => ({ fps: r(24), frameCount: 192, width: 1280, height: 720, ...over });
const NTSC = r(30000, 1001);
const RATES = [r(24), r(25), r(30), r(60), NTSC, r(24000, 1001), r(60000, 1001)];

describe("retakeSpanFrames", () => {
  it.each([
    [r(24), { min: 96, max: 720 }],
    [r(60), { min: 240, max: 1800 }],
    // 4 s is 119.88 frames and 30 s is 899.1: the shortest span reaches 4 s, the longest stays inside 30 s.
    [NTSC, { min: 120, max: 899 }],
  ])("RS01 %o holds the spans from the shortest to the longest clip", (fps, frames) => {
    expect(retakeSpanFrames(fps, LIMITS)).toEqual(frames);
  });
});

describe("retakeRangeCheck", () => {
  it("RC01 a middle span takes the frame before it and the frame after it", () => {
    expect(retakeRangeCheck(video(), { start: 48, end: 144 }, LIMITS)).toEqual({
      refusal: null, head: 47, tail: 144, last: 144, seconds: 4, resolution: "720p", still: { width: 1280, height: 720 },
    });
  });

  it("RC02 a span from the first frame keeps frame 0 as its head still", () => {
    expect(retakeRangeCheck(video(), { start: 0, end: 120 }, LIMITS)).toMatchObject({ refusal: null, head: 0, tail: 120, last: 120, seconds: 5 });
  });

  it("RC03 a span to the last frame has no tail still and ends on the last frame", () => {
    expect(retakeRangeCheck(video(), { start: 96, end: 192 }, LIMITS)).toMatchObject({ refusal: null, head: 95, tail: null, last: 191, seconds: 4 });
  });

  it("RC04 the whole video is a span with one still", () => {
    expect(retakeRangeCheck(video(), { start: 0, end: 192 }, LIMITS)).toMatchObject({ refusal: null, head: 0, tail: null, last: 191, seconds: 8 });
  });

  it("RC05 asks for the nearest whole second, never past the model's longest clip", () => {
    expect(retakeRangeCheck(video({ frameCount: 960 }), { start: 100, end: 208 }, LIMITS)).toMatchObject({ seconds: 5 });
    expect(retakeRangeCheck(video({ frameCount: 960 }), { start: 100, end: 820 }, LIMITS)).toMatchObject({ seconds: 30 });
  });

  it("RC06 refuses a span one frame shorter than 4 s or one frame longer than 30 s", () => {
    const long = video({ frameCount: 2000 });
    expect(retakeRangeCheck(long, { start: 100, end: 196 }, LIMITS).refusal).toBeNull();
    expect(retakeRangeCheck(long, { start: 100, end: 195 }, LIMITS)).toEqual({ refusal: "range" });
    expect(retakeRangeCheck(long, { start: 100, end: 820 }, LIMITS).refusal).toBeNull();
    expect(retakeRangeCheck(long, { start: 100, end: 821 }, LIMITS)).toEqual({ refusal: "range" });
  });

  it("RC07 refuses a span that leaves the grid", () => {
    expect(retakeRangeCheck(video(), { start: 96, end: 193 }, LIMITS)).toEqual({ refusal: "range" });
  });

  it("RC08 says a video is too short before it judges the span", () => {
    expect(retakeRangeCheck(video({ frameCount: 95 }), { start: 0, end: 95 }, LIMITS)).toEqual({ refusal: "short" });
  });

  it.each([[1000, 2500, null], [1000, 2501, "aspect"], [2500, 1000, null], [2501, 1000, "aspect"]])("RC09 a %ix%i picture: %s", (width, height, refusal) => {
    expect(retakeRangeCheck(video({ width, height }), { start: 0, end: 120 }, LIMITS).refusal).toBe(refusal);
  });

  // The vendor sizes a result by area: 900x720 at 480p came back 726x580, so the step that covers the source's area keeps its detail.
  it.each([
    [854, 480, "480p"], [864, 480, "480p"], [900, 720, "720p"], [1280, 720, "720p"], [720, 1280, "720p"],
    [1440, 1080, "1080p"], [1920, 1080, "1080p"], [1920, 1088, "1080p"], [2560, 1440, "4k"], [3840, 2160, "4k"], [5120, 2880, "4k"],
  ])("RC10 a %ix%i picture is generated at %s", (width, height, resolution) => {
    expect(retakeRangeCheck(video({ width, height }), { start: 0, end: 120 }, LIMITS)).toMatchObject({ refusal: null, resolution });
  });

  it("RC11 a still keeps the picture's size, grown to 300 px a side or shrunk to 3840x2160 of area", () => {
    const still = (width: number, height: number): unknown => (retakeRangeCheck(video({ width, height }), { start: 0, end: 120 }, LIMITS) as { still?: unknown }).still;
    expect(still(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(still(320, 180)).toEqual({ width: 533, height: 300 });
    expect(still(7680, 4320)).toEqual({ width: 3840, height: 2160 });
  });

  it("RC12 every still of an allowed aspect fits the vendor's 300 to 6000 px sides and 30 MB", () => {
    fc.assert(fc.property(fc.integer({ min: 16, max: 8192 }), fc.double({ min: 0.4, max: 2.5, noNaN: true }), (height, aspect) => {
      const width = Math.round(height * aspect);
      const checked = retakeRangeCheck(video({ width, height }), { start: 0, end: 120 }, LIMITS);
      if (checked.refusal !== null) return checked.refusal === "aspect";
      const { still } = checked;
      return Math.min(still.width, still.height) >= 300 && Math.max(still.width, still.height) <= 6000 && still.width * still.height * 3 < 30_000_000;
    }));
  });

  it("RC13 at every rate an accepted span's stills lie outside it, and the ask is whole seconds the model takes", () => {
    fc.assert(fc.property(fc.constantFrom(...RATES), fc.integer({ min: 1, max: 4000 }), fc.nat(4000), fc.integer({ min: 1, max: 2000 }), (fps, frameCount, start, length) => {
      const range = { start, end: start + length };
      const checked = retakeRangeCheck(video({ fps, frameCount }), range, LIMITS);
      const seconds = (length * fps.denominator) / fps.numerator;
      const allowed = range.end <= frameCount && seconds >= 4 - 1e-9 && seconds <= 30 + 1e-9;
      if (checked.refusal !== null) return !allowed;
      return allowed && checked.head === Math.max(0, start - 1) && checked.tail === (range.end < frameCount ? range.end : null)
        && Number.isInteger(checked.seconds) && checked.seconds >= 4 && checked.seconds <= 30;
    }));
  });
});

describe("retakeFrameSlot", () => {
  it("RF01 a 4 s span at 24 fps shows the result frame for frame", () => {
    const at = { head: 47, last: 144 };
    expect([48, 49, 96, 143].map((frame) => retakeFrameSlot(at, 97, frame))).toEqual([1, 2, 48, 95]);
  });

  it("RF02 the stills' own frames are the result's first and last", () => {
    expect(retakeFrameSlot({ head: 0, last: 191 }, 193, 0)).toBe(0);
    expect(retakeFrameSlot({ head: 0, last: 191 }, 193, 191)).toBe(192);
  });

  it("RF03 slots never run backwards and stay inside the result", () => {
    fc.assert(fc.property(fc.nat(1000), fc.integer({ min: 1, max: 1800 }), fc.integer({ min: 2, max: 721 }), (head, length, frames) => {
      const at = { head, last: head + length };
      let previous = 0;
      for (let frame = head; frame <= at.last; frame += 1) {
        const slot = retakeFrameSlot(at, frames, frame);
        if (!Number.isInteger(slot) || slot < previous || slot >= frames) return false;
        previous = slot;
      }
      return previous === frames - 1;
    }));
  });
});

describe("retakeDefaultRange", () => {
  it.each([
    ["starts at the playhead", 192, 24, { start: 24, end: 144 }],
    ["moves back when the video ends too soon", 192, 150, { start: 72, end: 192 }],
    ["is the whole video when it is shorter than 5 s", 100, 40, { start: 0, end: 100 }],
  ])("RD01 %s", (_name, frameCount, at, range) => {
    expect(retakeDefaultRange({ fps: r(24), frameCount }, at, LIMITS)).toEqual(range);
  });
});

describe("retakeWithin", () => {
  const grid = { fps: r(24), frameCount: 960 };
  it.each([
    ["the end stops 4 s after the start", { start: 100, end: 110 }, "end", { start: 100, end: 196 }],
    ["the end stops 30 s after the start", { start: 100, end: 900 }, "end", { start: 100, end: 820 }],
    ["the start stops 4 s before the end", { start: 290, end: 300 }, "start", { start: 204, end: 300 }],
    ["the start stops 30 s before the end", { start: 0, end: 900 }, "start", { start: 180, end: 900 }],
    ["the end moves the start when the video ends first", { start: 950, end: 955 }, "end", { start: 864, end: 960 }],
    ["the start moves the end when the video begins first", { start: 10, end: 20 }, "start", { start: 0, end: 96 }],
    ["an allowed span is kept", { start: 100, end: 300 }, "end", { start: 100, end: 300 }],
  ] as const)("RW01 %s", (_name, range, moved, kept) => {
    expect(retakeWithin(grid, range, moved, LIMITS)).toEqual(kept);
  });

  it("RW02 a video shorter than 4 s is always taken whole", () => {
    expect(retakeWithin({ fps: r(24), frameCount: 60 }, { start: 10, end: 20 }, "end", LIMITS)).toEqual({ start: 0, end: 60 });
  });

  it("RW03 whatever is dragged, the kept span is one the check accepts", () => {
    fc.assert(fc.property(fc.constantFrom(...RATES), fc.integer({ min: 250, max: 4000 }), fc.nat(4000), fc.nat(4000), fc.constantFrom("start" as const, "end" as const), (fps, frameCount, a, b, moved) => {
      const range = { start: Math.min(a, b, frameCount - 1), end: Math.min(Math.max(a, b) + 1, frameCount) };
      return retakeRangeCheck(video({ fps, frameCount }), retakeWithin({ fps, frameCount }, range, moved, LIMITS), LIMITS).refusal === null;
    }));
  });
});
