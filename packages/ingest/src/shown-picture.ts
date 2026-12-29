// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The picture a video source shows is FFmpeg's (frames-split design D07): its default decode applies the container crop (a
 * Matroska PixelCrop or an MP4 clean aperture) and the display matrix, and a non-square sample aspect ratio is scaled to the
 * size the source is filed at (`squareDisplay` in `@ingest/media-metadata.js`), the same size the frame-grid plan takes.
 * The matrix a source is read with and the way from YUV to 8-bit RGB are here too.
 */

import { pickMediaMetadata, realVideoStream, type ProbeReport } from "@ingest/media-metadata.js";

/** One entry of a stream's ffprobe side data, as far as the picture's turn reads it. */
export interface PictureSideData { side_data_type?: unknown; displaymatrix?: unknown; rotation?: unknown; [field: string]: unknown }

/** The turn FFmpeg's autorotate applies, and which output directions it reverses. */
export interface DisplayTurn { filter: string | null; transposed: boolean; x: boolean; y: boolean }

/**
 * The turn FFmpeg's autorotate applies for a display matrix (fftools/ffmpeg_filter.c, FFmpeg 8): a transpose for a quarter
 * turn, flips for a half turn or a mirror; and which output directions it reverses.
 * @param side - The stream's side data.
 * @returns The turn's filter (null for none), whether it transposes, and the reversed directions.
 * @throws {never} Never.
 */
export function displayTurn(side: readonly PictureSideData[] | undefined): DisplayTurn {
  const entry = side?.find((item) => typeof item.displaymatrix === "string");
  if (entry === undefined) return { filter: null, transposed: false, x: false, y: false };
  const m = (entry.displaymatrix as string).replace(/\d{8}:/gu, " ").trim().split(/\s+/u).map(Number);
  let theta = -Math.round(typeof entry.rotation === "number" ? entry.rotation : 0);
  theta -= 360 * Math.floor(theta / 360 + 0.9 / 360);
  const near = (angle: number): boolean => Math.abs(theta - angle) < 1;
  if (near(90)) return m[3]! > 0 ? { filter: "transpose=cclock_flip", transposed: true, x: false, y: false } : { filter: "transpose=clock", transposed: true, x: true, y: false };
  if (near(270)) return m[3]! < 0 ? { filter: "transpose=clock_flip", transposed: true, x: true, y: true } : { filter: "transpose=cclock", transposed: true, x: false, y: true };
  const x = near(180) && m[0]! < 0;
  const y = (near(180) || near(0)) && m[4]! < 0;
  return { filter: x || y ? [x ? "hflip" : "", y ? "vflip" : ""].filter((part) => part !== "").join(",") : null, transposed: false, x, y };
}

/**
 * The filters that take a source's frames, as FFmpeg's default decode gives them, to the picture it shows: a non-square sample
 * aspect ratio scaled to the size the source is filed at, with square pixels.
 * @param report - The source's probe.
 * @returns The filter chain text, or null when the decoded frames are the shown picture.
 * @throws {never} Never.
 */
export function shownFilters(report: ProbeReport): string | null {
  const video = realVideoStream(report);
  const { width, height } = pickMediaMetadata(report);
  return video?.sampleAspectRatio === undefined || width === null || height === null ? null : `scale=${width}:${height},setsar=1`;
}

/**
 * The way from a YUV picture to 8-bit RGB: `rgba` when the picture has alpha and what follows takes it, else `rgb24`. A chain
 * that must keep its alpha before a filter without one names its format itself (`alphaKept`). The scale before it reads the
 * matrix: a recipe's names it, a cover's takes the frame's tag. In 4:4:4, and whenever the picture's width is odd, FFmpeg's own conversion to 8 bits overflows on a bright, very
 * saturated blue and writes none of it (`yuv2rgb_write_full` in libswscale 8), which the way over 16 bits does not (inner#1615).
 */
export const RGB_8_BIT = "format=gbrp16le|gbrap16le,scale=sws_dither=none,format=rgb24|rgba";

/**
 * Tagged ffprobe `color_space` values and the matrix the plan records for them: every matrix the recipes decode.
 */
export const TAGGED_MATRICES: Readonly<Record<string, string>> = { bt709: "bt709", smpte170m: "bt601", bt470bg: "bt601", bt2020nc: "bt2020nc", smpte240m: "smpte240m", fcc: "fcc" };

/**
 * What a chain starts with when FFmpeg converts no frame tagged as its source is (YCgCo, BT.2020 constant luminance, ICtCp),
 * not even to another size or subsampling: the tag is replaced by the matrix the node plays such a source with
 * (`resolveVideoColorMatrix`).
 * @param colorSpace - The source's matrix as ffprobe names it, if it names one.
 * @param height - Its coded height.
 * @returns The filter text, ending with a comma; empty for a source FFmpeg reads.
 * @throws {never} Never.
 */
export function readableTag(colorSpace: string | undefined, height = 720): string {
  if (colorSpace === undefined || colorSpace === "unknown" || colorSpace === "gbr" || Object.hasOwn(TAGGED_MATRICES, colorSpace)) return "";
  return `setparams=colorspace=${height >= 720 ? "bt709" : "smpte170m"},`;
}

/**
 * Resolve the colour matrix once for the plan (§4.3): a tag in `TAGGED_MATRICES` is kept; any other stream is BT.709 when its
 * coded height is at least 720 and BT.601 otherwise, whatever its rotation.
 * @param stream - The selected ffprobe stream.
 * @returns The matrix.
 * @throws {TypeError} When an untagged stream has no positive integer coded height.
 */
export function resolveVideoColorMatrix(stream: Record<string, unknown>): string {
  const tag = stream.color_space;
  if (typeof tag === "string" && Object.hasOwn(TAGGED_MATRICES, tag)) return TAGGED_MATRICES[tag]!;
  const height = stream.height;
  if (typeof height !== "number" || !Number.isSafeInteger(height) || height <= 0) throw new TypeError("Expected the coded video height");
  return height >= 720 ? "bt709" : "bt601";
}
