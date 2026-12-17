// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { FrameRate } from "@shared/upload/frame-grid-rate.js";

/** A span of grid frames [start, end). */
export interface RetakeRange { start: number; end: number }
/** What the segment retake's model takes: its clip seconds, and the width over height of the stills it starts from. */
export interface RetakeLimits { minSeconds: number; maxSeconds: number; defaultSeconds: number; minAspect: number; maxAspect: number }
/** A video's frame grid. */
export interface RetakeGrid { fps: FrameRate; frameCount: number }
/** A video's frame grid and presented size. */
export interface RetakeVideo extends RetakeGrid { width: number; height: number }
/** Why a retake is refused: the picture's shape, a video shorter than the shortest clip, or a span outside the limits. */
export type RetakeRefusal = "aspect" | "short" | "range";
/** The model's resolution steps. */
export type RetakeResolution = "480p" | "720p" | "1080p" | "4k";
/** The grid frames a result's first and last frame stand on. */
export interface RetakeEnds { head: number; last: number }
/** One retake: the grid frames its stills show (`tail` null when the span closes the video), and what the model is asked for. */
export interface RetakePlan extends RetakeEnds {
  tail: number | null;
  seconds: number;
  resolution: RetakeResolution;
  /** The stills' size. */
  still: { width: number; height: number };
}

const EPSILON = 1e-9;
/** Each step's 16:9 area in pixels; the vendor sizes other shapes to the same area (inner#2262 design §4.3). */
const RESOLUTION_AREAS: readonly (readonly [RetakeResolution, number])[] = [["480p", 854 * 480], ["720p", 1280 * 720], ["1080p", 1920 * 1080]];
/** A picture up to this much over a step still takes it: coded sizes such as 1920x1088 are no larger to the eye. */
const AREA_SLACK = 1.05;
const STILL_MIN_SIDE = 300;
// An 8-bit still of this area is 25 MB before compression, under the vendor's 30 MB whatever it shows.
const STILL_MAX_AREA = 3840 * 2160;

/**
 * Frames per second of a grid rate.
 * @param fps - The exact rate.
 * @returns Its value.
 * @throws {never} Never.
 */
function perSecond(fps: FrameRate): number {
  return fps.numerator / fps.denominator;
}

/**
 * The shortest and longest span the model's clip seconds allow at a grid rate.
 * @param fps - The grid rate.
 * @param limits - The model's limits.
 * @returns The fewest and the most frames.
 * @throws {never} Never.
 */
export function retakeSpanFrames(fps: FrameRate, limits: Pick<RetakeLimits, "minSeconds" | "maxSeconds">): { min: number; max: number } {
  const rate = perSecond(fps);
  return { min: Math.ceil(limits.minSeconds * rate - EPSILON), max: Math.floor(limits.maxSeconds * rate + EPSILON) };
}

/**
 * The resolution step that covers a picture's area.
 * @param area - The picture's pixels.
 * @returns The step.
 * @throws {never} Never.
 */
function resolutionFor(area: number): RetakeResolution {
  return RESOLUTION_AREAS.find(([, step]) => area <= step * AREA_SLACK)?.[0] ?? "4k";
}

/**
 * A still's size: the picture's, grown until no side is too short for the model or shrunk to the largest area sent.
 * @param width - The picture's width.
 * @param height - The picture's height.
 * @returns The still's size.
 * @throws {never} Never.
 */
function stillSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(Math.max(1, STILL_MIN_SIDE / Math.min(width, height)), Math.sqrt(STILL_MAX_AREA / (width * height)));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * The one check a retake passes in the panel and at admission (inner#2262 design §4.2, §4.3), and what an accepted span is
 * made from: the head still is the frame before the span, or frame 0 when the span opens the video; the tail still is the
 * frame after it, or none when the span closes the video, so the prompt decides how it ends.
 * @param video - The video's grid and presented size.
 * @param range - The span.
 * @param limits - The model's limits.
 * @returns The refusal, or the plan.
 * @throws {never} Never.
 */
export function retakeRangeCheck(video: RetakeVideo, range: RetakeRange, limits: RetakeLimits): { refusal: RetakeRefusal } | ({ refusal: null } & RetakePlan) {
  const { fps, frameCount, width, height } = video;
  const aspect = width / height;
  if (aspect < limits.minAspect - EPSILON || aspect > limits.maxAspect + EPSILON) return { refusal: "aspect" };
  const { min, max } = retakeSpanFrames(fps, limits);
  if (frameCount < min) return { refusal: "short" };
  const length = range.end - range.start;
  if (range.start < 0 || range.end > frameCount || length < min || length > max) return { refusal: "range" };
  const head = Math.max(0, range.start - 1);
  const tail = range.end < frameCount ? range.end : null;
  const last = tail ?? frameCount - 1;
  const seconds = Math.min(limits.maxSeconds, Math.max(limits.minSeconds, Math.round((last - head) / perSecond(fps))));
  return { refusal: null, head, tail, last, seconds, resolution: resolutionFor(width * height), still: stillSize(width, height) };
}

/**
 * The result frame a grid frame of the span shows: the result's frames spread evenly from the head still's frame to its last.
 * @param ends - The grid frames the result's first and last frame stand on.
 * @param resultFrames - The result's frames, at least two.
 * @param frame - The grid frame.
 * @returns The result frame.
 * @throws {never} Never.
 */
export function retakeFrameSlot(ends: RetakeEnds, resultFrames: number, frame: number): number {
  return Math.round(((frame - ends.head) * (resultFrames - 1)) / (ends.last - ends.head));
}

/**
 * The span a retake opens with: the model's default length from the playhead, moved back when the video ends sooner, the
 * whole video when it is shorter.
 * @param grid - The video's grid.
 * @param at - The playhead's grid frame.
 * @param limits - The model's limits.
 * @returns The span.
 * @throws {never} Never.
 */
export function retakeDefaultRange(grid: RetakeGrid, at: number, limits: RetakeLimits): RetakeRange {
  const length = Math.min(grid.frameCount, Math.ceil(limits.defaultSeconds * perSecond(grid.fps) - EPSILON));
  const start = Math.max(0, Math.min(at, grid.frameCount - length));
  return { start, end: start + length };
}

/**
 * The span an edit leaves: the moved end stops at the shortest and longest clip, and takes the other end with it only when
 * the video leaves no room. A video shorter than the shortest clip is taken whole.
 * @param grid - The video's grid.
 * @param range - The edited span.
 * @param moved - The end that was moved.
 * @param limits - The model's limits.
 * @returns The span kept.
 * @throws {never} Never.
 */
export function retakeWithin(grid: RetakeGrid, range: RetakeRange, moved: "start" | "end", limits: RetakeLimits): RetakeRange {
  const { min, max } = retakeSpanFrames(grid.fps, limits);
  if (grid.frameCount < min) return { start: 0, end: grid.frameCount };
  const length = Math.min(max, Math.max(min, range.end - range.start));
  const start = Math.max(0, Math.min(moved === "end" ? range.start : range.end - length, grid.frameCount - length));
  return { start, end: start + length };
}
