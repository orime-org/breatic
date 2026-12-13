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
 * The seconds of picture a video operation writes, which its encode time follows.
 * @param op - The operation.
 * @param params - Its params.
 * @param sourceSeconds - The source's length.
 * @param clipSeconds - A join's further clips' lengths, in order.
 * @returns The output's seconds.
 * @throws {never} Never.
 */
export function containerOutputSeconds(op: ContainerOp, params: Record<string, unknown>, sourceSeconds: number, clipSeconds: readonly number[]): number {
  switch (op) {
    case "cut": {
      const range = params.range as { start: number; end: number };
      return Math.max(0, Math.min(range.end, sourceSeconds) - range.start);
    }
    case "speed":
      return sourceSeconds / (params.rate as number);
    case "join":
      return clipSeconds.reduce((total, seconds) => total + seconds, sourceSeconds);
    default:
      return sourceSeconds;
  }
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
