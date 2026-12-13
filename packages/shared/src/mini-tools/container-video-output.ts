// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a container video tool writes (inner#2261): an opaque run stays MP4; a transparent one is VP9 WebM with alpha, as
 * every other transparent result is, except HDR, whose 10-bit picture only ProRes 4444 carries with alpha.
 */

import type { ContainerOp, TransparentVideoContainer } from "@shared/mini-tools/types.js";

/** The container a container video tool writes. */
export type ContainerVideoFormat = "mp4" | TransparentVideoContainer;

/**
 * The container a video operation writes.
 * @param op - The operation.
 * @param transparent - Whether the source, or any clip of a join, presents with transparency.
 * @returns `mp4` for an opaque run, `mov` for HDR on a transparent source, `webm` otherwise.
 * @throws {never} Never.
 */
export function containerVideoFormat(op: ContainerOp, transparent: boolean): ContainerVideoFormat {
  if (!transparent) return "mp4";
  return op === "hdr" ? "mov" : "webm";
}

/**
 * Whether a transparent run copies the source's video stream: a crop that keeps the frame and the video denoise write
 * the picture unchanged, and a WebM source's VP8 or VP9 stream goes into the WebM output as it is.
 * @param op - The operation.
 * @param params - Its params.
 * @param sourceMimeType - The stored source's type, as the ingest Worker read it off the bytes.
 * @returns True when no picture is encoded.
 * @throws {never} Never.
 */
export function copiesTransparentVideo(op: ContainerOp, params: Record<string, unknown>, sourceMimeType: string): boolean {
  if (sourceMimeType !== "video/webm") return false;
  return op === "audio_denoise" || (op === "crop" && params.rect === null);
}

/**
 * The longest transparent HDR result that stays under the single-video cap: ProRes 4444's size follows its pixels.
 * @param picture - The output's size and frame rate.
 * @param picture.width - Its width.
 * @param picture.height - Its height.
 * @param picture.fps - Its frames per second.
 * @param bitsPerPixel - The configured ProRes 4444 bits each pixel of each frame takes.
 * @param maxBytes - The single-video cap.
 * @returns The seconds.
 * @throws {never} Never.
 */
export function proresAlphaMaxSeconds(picture: { width: number; height: number; fps: number }, bitsPerPixel: number, maxBytes: number): number {
  return (maxBytes * 8) / (picture.width * picture.height * picture.fps * bitsPerPixel);
}

/** Where a presented original's picture lies on its grid and how fast its own frames come, as a tool reading the original meets them. */
export interface OriginalVideoTiming {
  /** The grid's length: the picture, the sound that leads it and the frames held to the sound's end. */
  seconds: number;
  /** When the picture starts on the grid: after the sound that leads it. */
  pictureStart: number;
  /** When the picture ends on the grid: its last real frame. */
  pictureEnd: number;
  /** The original's frames a second: its counted frames over the picture's own length, or the grid's rate without them. */
  fps: number;
}

/**
 * A presented original's timing (inner#2261): container tools read the original at its own rate, which the grid replaces
 * with 30 when the original is faster than the presentation's frame rate cap, and write only its picture, which the grid
 * starts at the earlier of the sound and the picture (lead slots) and holds to the end of the sound (`planFrameGrid`).
 * @param display - The selected version's grid.
 * @param display.fps - The grid's rate.
 * @param display.fps.numerator - Frames.
 * @param display.fps.denominator - Per so many seconds.
 * @param display.frameCount - Its slots.
 * @param display.realFrameCount - Its slots up to the last real frame, lead slots included.
 * @param display.leadFrames - Its slots before the first real frame.
 * @param videoFrames - The original's counted frames, absent on versions prepared before they were kept.
 * @returns The timing.
 * @throws {never} Never.
 */
export function originalVideoTiming(display: { fps: { numerator: number; denominator: number }; frameCount: number; realFrameCount: number; leadFrames: number },
  videoFrames: number | undefined): OriginalVideoTiming {
  const gridFps = display.fps.numerator / display.fps.denominator;
  const pictureStart = display.leadFrames / gridFps;
  const pictureEnd = display.realFrameCount / gridFps;
  return { seconds: display.frameCount / gridFps, pictureStart, pictureEnd, fps: videoFrames === undefined ? gridFps : videoFrames / (pictureEnd - pictureStart) };
}
