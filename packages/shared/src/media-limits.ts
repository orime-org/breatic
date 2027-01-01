// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the files a run sends are ones its model takes (inner#2134).
 *
 * A model's limits on a source file (its format, size, frame and shape) are declared on the catalog param that carries
 * it. A video over one is refused before the run is sent. The worker makes a picture too large or of another format into
 * a JPEG the model takes, and an audio into an MP3, so a picture is refused only when it is too small or too elongated,
 * and an audio only when no such MP3 can be made of it. What is not known of a file is never held against it.
 */

import { z } from "zod";

import { extensionOfMediaType } from "@shared/upload/media-type.js";
import { MODEL_AUDIO_MAX_BYTES } from "@shared/upload/model-audio-types.js";

/** The limits a param declares on each file it carries. */
export interface MediaLimits {
  /** The formats it takes, by extension without the dot. */
  readonly containers?: readonly string[] | undefined;
  /** The largest file, in bytes. */
  readonly max_bytes?: number | undefined;
  /** The fewest pixels the width and the height may each have. */
  readonly min_side?: number | undefined;
  /** The most pixels the width and the height may each have. */
  readonly max_side?: number | undefined;
  /** The fewest pixels in all, width times height. */
  readonly min_pixels?: number | undefined;
  /** The most pixels in all, width times height. */
  readonly max_pixels?: number | undefined;
  /** The most times the long side may be the short one. */
  readonly max_ratio?: number | undefined;
  /** The only widths and heights it takes. */
  readonly sizes?: readonly (readonly [number, number])[] | undefined;
}

/** What a param says of the files it carries. */
export interface MediaParam extends MediaLimits {
  readonly accepts?: "image" | "video" | "audio" | undefined;
  readonly type?: string | undefined;
  /** The pool its files are sent in, whose limits then hold for them. */
  readonly joins?: string | undefined;
}

/** What is known of one file; a part not known is null or left out. */
export interface MediaFacts {
  readonly width?: number | null | undefined;
  readonly height?: number | null | undefined;
  readonly bytes?: number | null | undefined;
  readonly mimeType?: string | null | undefined;
  /** Its length in seconds. */
  readonly duration?: number | null | undefined;
}

const sizeSchema = z.tuple([z.number(), z.number()]).readonly();

/** The limit one file breaks, and what the file is: what the user is told, kept with a failed run. */
export const mediaLimitSchema = z.object({
  /** The param the file is on. */
  field: z.string(),
  /** What the user knows that param as. */
  name: z.enum(["first_frame", "end_frame", "style", "reference", "image", "video", "audio", "song", "vocal"]),
  /** Its place among the files of that param, from 1, when there are several. */
  item: z.number().int().positive().optional(),
  measure: z.enum(["format", "bytes", "side", "pixels", "ratio", "sizes"]),
  max: z.number().optional(),
  min: z.number().optional(),
  containers: z.array(z.string()).readonly().optional(),
  sizes: z.array(sizeSchema).readonly().optional(),
  actual: z.object({ bytes: z.number().optional(), mimeType: z.string().optional(), size: sizeSchema.optional() }),
});

/** The limit one file breaks, and what the file is. */
export type MediaLimit = z.infer<typeof mediaLimitSchema>;

/** One file a run cannot send: the limit in the model's terms, and the same in words for an agent or a log. */
export interface MediaRefusal {
  /** The file. */
  readonly url: string;
  readonly reason: string;
  readonly media: MediaLimit;
}

/** The longest side a picture is prepared at when neither its size nor its model's ceiling is known. */
const UNKNOWN_LONG_EDGE = 4096;

/** The longest side a picture is never shrunk below to fit a file size. */
const LEAST_LONG_EDGE = 1024;

/**
 * Whether a param takes files of a format. A type with no extension of ours is left to the model.
 * @param limits - The param's limits.
 * @param mimeType - The file's media type.
 * @returns False only for a known format it does not list.
 * @throws {never} Never.
 */
function takesFormat(limits: MediaLimits, mimeType: string | null | undefined): boolean {
  const extension = mimeType == null ? undefined : extensionOfMediaType(mimeType);
  return limits.containers === undefined || extension === undefined || limits.containers.includes(extension.slice(1));
}

/** The bitrates an audio's MP3 is made at, best first. */
const MP3_KBPS = [192, 128, 96, 64] as const;

/**
 * The bitrates an MP3 of an audio its model does not take as it is can be made at, best first.
 * @param param - The limits that hold for it.
 * @param facts - What is known of it; of one whose length is not known, every bitrate is worth trying.
 * @returns The bitrates in kilobits a second; empty when it is sent as it is, or when no MP3 the model takes can be made.
 * @throws {never} Never.
 */
export function audioBitrates(param: MediaParam, facts: MediaFacts): number[] {
  const { mimeType, bytes, duration } = facts;
  if (param.accepts !== "audio" || !takesFormat(param, "audio/mpeg")) return [];
  if (takesFormat(param, mimeType) && !(bytes != null && param.max_bytes !== undefined && bytes > param.max_bytes)) return [];
  const most = Math.min(param.max_bytes ?? Infinity, MODEL_AUDIO_MAX_BYTES);
  return MP3_KBPS.filter((kbps) => duration == null || duration * kbps * 125 <= most);
}

/**
 * Whether a file over one of a param's upper limits, or in another format, is made into one the model takes before the
 * run is sent.
 * @param param - The limits that hold for its files.
 * @returns True for a picture or an audio with such a limit.
 * @throws {never} Never.
 */
export function isRemade(param: MediaParam): boolean {
  const limited = param.containers !== undefined || param.max_bytes !== undefined;
  if (param.accepts === "audio") return limited && takesFormat(param, "audio/mpeg");
  return param.accepts === "image" && (limited || param.max_side !== undefined || param.max_pixels !== undefined);
}

/** One limit a file breaks, before the file is named. */
type Broken = Pick<MediaLimit, "measure" | "max" | "min" | "containers" | "sizes" | "actual"> & { readonly words: string };

/**
 * Every limit one file breaks that stops its run: its format first, then its size, then its frame.
 * @param param - The limits that hold for it, and the medium it is.
 * @param facts - What is known of it.
 * @returns The limits, empty when it can be sent.
 * @throws {never} Never.
 */
function brokenBy(param: MediaParam, facts: MediaFacts): Broken[] {
  const broken: Broken[] = [];
  // A picture, or an audio an MP3 can be made of, is made into one that is not over these before it is sent.
  const prepared = param.accepts === "image" || audioBitrates(param, facts).length > 0;
  const { mimeType, bytes, width, height } = facts;
  if (!prepared && mimeType != null && param.containers !== undefined && !takesFormat(param, mimeType)) {
    broken.push({ measure: "format", containers: param.containers, actual: { mimeType }, words: `the file is ${mimeType}, and the model takes only ${param.containers.join(", ")}` });
  }
  if (!prepared && bytes != null && param.max_bytes !== undefined && bytes > param.max_bytes) {
    broken.push({ measure: "bytes", max: param.max_bytes, actual: { bytes }, words: `the file is ${String(bytes)} bytes, and the model takes at most ${String(param.max_bytes)}` });
  }
  if (width == null || height == null || width <= 0 || height <= 0) return broken;
  const actual = { size: [width, height] as const };
  const frame = `the frame is ${String(width)}x${String(height)}`;
  const [short, long] = width < height ? [width, height] : [height, width];
  if (param.min_side !== undefined && short < param.min_side) {
    broken.push({ measure: "side", min: param.min_side, actual, words: `${frame}, and the model needs at least ${String(param.min_side)} pixels on each side` });
  } else if (!prepared && param.max_side !== undefined && long > param.max_side) {
    broken.push({ measure: "side", max: param.max_side, actual, words: `${frame}, and the model takes at most ${String(param.max_side)} pixels on each side` });
  }
  if (param.min_pixels !== undefined && width * height < param.min_pixels) {
    broken.push({ measure: "pixels", min: param.min_pixels, actual, words: `${frame}, and the model needs at least ${String(param.min_pixels)} pixels in all` });
  } else if (!prepared && param.max_pixels !== undefined && width * height > param.max_pixels) {
    broken.push({ measure: "pixels", max: param.max_pixels, actual, words: `${frame}, and the model takes at most ${String(param.max_pixels)} pixels in all` });
  }
  // A picture made smaller to fit the longest side keeps its shape, so its short side has to clear the least one there.
  const shrunk = prepared && param.min_side !== undefined && param.max_side !== undefined ? param.max_side / param.min_side : Infinity;
  const maxRatio = Math.min(param.max_ratio ?? Infinity, shrunk);
  if (long > short * maxRatio) {
    broken.push({ measure: "ratio", max: maxRatio, actual, words: `${frame}, and the model takes a long side at most ${String(maxRatio)} times the short one` });
  }
  if (param.sizes !== undefined && !param.sizes.some(([w, h]) => w === width && h === height)) {
    broken.push({ measure: "sizes", sizes: param.sizes, actual, words: `${frame}, and the model takes only ${param.sizes.map(([w, h]) => `${String(w)}x${String(h)}`).join(", ")}` });
  }
  return broken;
}

/**
 * What the user knows a param's file as.
 * @param field - The param.
 * @param param - Its declaration.
 * @param params - Every param of the model: an opening frame is one only beside a closing one.
 * @returns The name.
 * @throws {never} Never.
 */
function nameOf(field: string, param: MediaParam, params: Readonly<Record<string, MediaParam>>): MediaLimit["name"] {
  if (field === "end_image") return "end_frame";
  if (field === "image" && params.end_image !== undefined) return "first_frame";
  if (field === "style_images") return "style";
  if (field === "reference_images") return "reference";
  if (field === "song" || field === "vocal") return field;
  return param.accepts ?? "image";
}

/**
 * The limits that hold for a param's files: its own, or those of the pool they are sent in.
 * @param param - The param's declaration.
 * @param params - Every param of the model.
 * @returns The declaration whose limits hold.
 * @throws {never} Never.
 */
export function limitsOf<P extends MediaParam>(param: P, params: Readonly<Record<string, P>>): P {
  return (param.joins === undefined ? undefined : params[param.joins]) ?? param;
}

/**
 * Every limit the files of a run break that stops it from being sent, in the order the model declares its params.
 * @param params - The model's param declarations.
 * @param sent - The run's params, each file by its address.
 * @param facts - What is known of each address; one not there is not judged.
 * @returns The refusals, empty when every file can go.
 * @throws {never} Never.
 */
export function mediaRefusals(
  params: Readonly<Record<string, MediaParam>>,
  sent: Readonly<Record<string, unknown>>,
  facts: Readonly<Record<string, MediaFacts>>,
): MediaRefusal[] {
  return Object.entries(params).flatMap(([field, param]) => {
    if (param.accepts === undefined) return [];
    const value = sent[field];
    const files: unknown[] = Array.isArray(value) ? value : [value];
    return files.flatMap((file, index) => {
      if (typeof file !== "string") return [];
      const known = Object.hasOwn(facts, file) ? facts[file] : undefined;
      if (known === undefined) return [];
      const item = files.length > 1 ? index + 1 : undefined;
      return brokenBy(limitsOf(param, params), known).map(({ words, ...limit }) => ({
        url: file,
        reason: `${field}${item === undefined ? "" : `[${String(item)}]`}: ${words}`,
        media: { field, name: nameOf(field, param, params), ...(item !== undefined && { item }), ...limit },
      }));
    });
  });
}

/**
 * The longest side to make a picture's JPEG at so that its model takes it.
 * @param param - The limits that hold for it.
 * @param facts - What is known of it.
 * @returns The side in pixels, or null when it is sent as it is.
 * @throws {never} Never.
 */
export function pictureLongEdge(param: MediaParam, facts: MediaFacts): number | null {
  if (param.accepts !== "image") return null;
  const { width, height, bytes, mimeType } = facts;
  const { max_side: maxSide, max_pixels: maxPixels, max_bytes: maxBytes } = param;
  const sized = width != null && height != null && width > 0 && height > 0;
  const long = sized ? Math.max(width, height) : undefined;
  const tooLarge = sized && ((maxSide !== undefined && Math.max(width, height) > maxSide) || (maxPixels !== undefined && width * height > maxPixels));
  if (!tooLarge && takesFormat(param, mimeType) && !(bytes != null && maxBytes !== undefined && bytes > maxBytes)) return null;
  // A picture whose size is not known is taken as a square, the shape that holds the most pixels at a long side.
  const shape = sized ? Math.min(width, height) / Math.max(width, height) : 1;
  let edge = Math.min(long ?? maxSide ?? UNKNOWN_LONG_EDGE, maxSide ?? Infinity, maxPixels === undefined ? Infinity : Math.floor(Math.sqrt(maxPixels / shape)));
  // The short side is rounded to a whole pixel, which can pass the count the root allows.
  while (maxPixels !== undefined && edge * Math.ceil(edge * shape) > maxPixels) edge -= 1;
  return edge;
}

/**
 * The next, smaller longest side to try for a picture whose JPEG is still too large a file, or could not be made.
 * @param param - The limits that hold for it.
 * @param facts - What is known of it.
 * @param edge - The side just tried.
 * @returns The side, or null when a smaller one would lose too much or be too small for the model.
 * @throws {never} Never.
 */
export function nextLongEdge(param: MediaParam, facts: MediaFacts, edge: number): number | null {
  const next = Math.floor(edge * 0.75);
  const { width, height } = facts;
  const short = width != null && height != null && width > 0 && height > 0 ? (next * Math.min(width, height)) / Math.max(width, height) : next;
  return next < LEAST_LONG_EDGE || (param.min_side !== undefined && short < param.min_side) ? null : next;
}
