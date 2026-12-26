// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What turning a picture upright inside the media container is agreed on
 * (inner#1367 design §4.3): the vips arguments, and where the container writes
 * the result back.
 *
 * Shared by the Worker, which asks for it, and the container, which runs it,
 * so the two sides read one copy of the agreement.
 */

import { objectUrlOn } from "@ingest/object-url.js";

/**
 * The host the container writes an upright picture back to. Only the
 * write-back handler answers on it, and only for the one key it was set for.
 */
export const UPRIGHT_OBJECT_HOST = "upright.local";

/**
 * Where the container writes the upright copy: one address it PUTs the whole
 * copy to (Cloudflare), or a part-write target on a platform whose gateway
 * caps request bodies (inner#2181 design 4.7.3), whose parts it asks ingest to
 * sign at `${parts}/parts/<n>`, sends straight to the object store, and
 * completes at `${parts}/complete`.
 */
export type UprightWriteTarget = string | { parts: string; partSize: number };

/** What the container is told to turn upright and where to put it. */
export interface UprightOrder {
  /** Where to write the upright bytes. */
  writeUrl: UprightWriteTarget;
  /** What the stored bytes read as; decides the encoder. */
  contentType: string;
  /** Whether a WebP's image data is lossless. */
  lossless: boolean;
  /** JPEG and lossy WebP quality, 1-100. */
  quality: number;
  /** The most the upright picture may weigh, in bytes. */
  maxBytes: number;
}

/** The name the media container refers to the write-back handler by. */
export const WRITE_UPRIGHT = "writeUpright";

/** What one run's write-back handler may write: one key, one type, a ceiling. */
export interface UprightWriteGrant {
  /** `uprightKeyFor` of the key the run reads. */
  key: string;
  /** What the stored picture reads as; the upright copy keeps its format. */
  contentType: string;
  /** The most the upright copy may weigh, in bytes. */
  maxBytes: number;
}

/** The headers the container's write-back states the picture's pixel size in. */
export const UPRIGHT_WIDTH_HEADER = "x-upright-width";
export const UPRIGHT_HEIGHT_HEADER = "x-upright-height";

/** How turning a picture upright ended, as the container answers it. */
export type UprightOutcome =
  | { state: "written" }
  | { state: "failed"; step: "turn" | "write" };

/**
 * Where the container writes one key back.
 * @param storageKey - The object being turned upright.
 * @returns The URL.
 */
export function uprightObjectUrl(storageKey: string): string {
  return objectUrlOn(UPRIGHT_OBJECT_HOST, storageKey);
}

/**
 * The vips arguments that turn a picture upright and drop its orientation tag,
 * or roll it half its width so its left and right edges meet in the middle
 * (inner#1696).
 *
 * `autorot` applies all eight EXIF orientations, mirrored ones included, and
 * removes the tag. The colour profile is kept: a Display P3 picture without it
 * is shown as sRGB. `wrap` moves by half the width and, unless told not to,
 * half the height. The source comes on stdin and the result goes to stdout.
 * @param order - What is being turned.
 * @param order.contentType - What the stored bytes read as.
 * @param order.lossless - Whether a WebP's image data is lossless.
 * @param order.quality - JPEG and lossy WebP quality.
 * @param roll - Whether to roll it instead.
 * @returns The argument list, without the program name; null for a type this
 *   cannot write back.
 */
export function uprightArgs(order: Pick<UprightOrder, "contentType" | "lossless" | "quality">, roll = false): string[] | null {
  const output = outputFor(order);
  if (output === null) return null;
  return roll ? ["wrap", "stdin", output, "--y", "0"] : ["autorot", "stdin", output];
}

/**
 * The vips arguments that read a picture as 8-bit sRGB pixels: stdin to a PPM
 * on stdout.
 * @param size - The size to bring it to, its own when left out.
 * @param size.width - That width.
 * @param size.height - That height.
 * @returns The argument list, without the program name.
 */
export function ppmArgs(size?: { width: number; height: number }): string[] {
  const [width, height, fit] = size === undefined ? ["16383", "16383", "down"] : [String(size.width), String(size.height), "force"];
  return ["thumbnail_source", "[descriptor=0]", ".ppm", width, "--height", height, "--size", fit, "--output-profile", "srgb"];
}

/**
 * The output format string for one picture.
 * @param order - What is being turned.
 * @param order.contentType - What the stored bytes read as.
 * @param order.lossless - Whether a WebP's image data is lossless.
 * @param order.quality - JPEG and lossy WebP quality.
 * @returns The vips output suffix with its options, or null.
 */
function outputFor(order: Pick<UprightOrder, "contentType" | "lossless" | "quality">): string | null {
  switch (order.contentType) {
    case "image/jpeg":
      return `.jpg[Q=${order.quality},keep=icc]`;
    case "image/webp":
      return order.lossless ? ".webp[lossless,keep=icc]" : `.webp[Q=${order.quality},keep=icc]`;
    case "image/png":
      return ".png[keep=icc]";
    default:
      return null;
  }
}
