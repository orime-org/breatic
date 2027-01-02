// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getActiveLocale, t } from "@shared/i18n/index.js";
import { isolate } from "@shared/i18n/text-direction.js";
import { formatNameOf, formatPhrase } from "@shared/media/format-names.js";
import type { MediaLimit } from "@shared/media-limits.js";

/** What one input limit counts and where it stops, as `@breatic/provider` states it on a reject. */
export interface InputLimitShape {
  readonly field: string;
  readonly measure: "characters" | "lines" | "chinese_characters" | "bytes" | "seconds";
  readonly max?: number;
  readonly min?: number;
  readonly per?: "line" | "item";
}

/**
 * Why no upstream takes a run, as `@breatic/provider` answers it (a value it does not take, or a limit's words), or
 * why the model does not take one of its files, as `mediaRefusals` answers it.
 */
export type InputRefusalShape =
  | { readonly param: string; readonly value: unknown }
  | { readonly reason: string; readonly evaluationError?: string; readonly limit?: InputLimitShape; readonly relaxed?: string; readonly media?: MediaLimit };

/**
 * What a refusal states for the user, kept with a failed run: the limit it broke, the setting relaxed moderation does
 * not take, or the limit one of its files broke.
 */
export interface RefusalFacts {
  readonly limit?: InputLimitShape;
  readonly relaxed?: string;
  readonly media?: MediaLimit;
}

/**
 * What a refusal states for the user.
 * @param refusal - The refusal.
 * @returns Its limit, its setting and its file's limit, each only when stated.
 * @throws {never} Never.
 */
export function refusalFacts(refusal: InputRefusalShape): RefusalFacts {
  if ("param" in refusal) return {};
  return { ...(refusal.limit && { limit: refusal.limit }), ...(refusal.relaxed && { relaxed: refusal.relaxed }), ...(refusal.media && { media: refusal.media }) };
}

/** The params a limit can be on that have a name of their own; any other is named by its kind: the video or the audio for a length in seconds, else the text. */
const NAMED_FIELDS = new Set(["prompt", "negative_prompt", "lyrics", "style", "source_audio"]);

/** The names of what relaxed moderation can refuse that has no label of its own under `canvas.generatePanel.param`. */
const RELAXED_FIELDS: Readonly<Record<string, string>> = {
  end_image: "canvas.generatePanel.endFrame",
  videos: "canvas.handle.nodeVideo",
  audios: "canvas.handle.nodeAudio",
  references: "canvas.generatePanel.reference",
};

/**
 * The sentence for a limit, when there is one for its kind.
 * @param limit - The limit.
 * @returns The message key and its count, or undefined.
 * @throws {never} Never.
 */
function sentenceOf(limit: InputLimitShape): { key: string; count: number; name: "max" | "min" } | undefined {
  const base = "server.model.input_limit";
  // A media param's length per call (inner#1306 §11.5): seconds of that video or audio.
  if (limit.measure === "seconds") {
    if (limit.max !== undefined) return { key: `${base}.seconds_max`, count: limit.max, name: "max" };
    return limit.min === undefined ? undefined : { key: `${base}.seconds_min`, count: limit.min, name: "min" };
  }
  if (limit.max !== undefined) {
    if (limit.measure === "lines") return limit.per === undefined ? { key: `${base}.lines_max`, count: limit.max, name: "max" } : undefined;
    if (limit.measure === "chinese_characters") return limit.per === undefined ? { key: `${base}.chinese_characters_max`, count: limit.max, name: "max" } : undefined;
    if (limit.measure === "bytes") return limit.per === undefined ? { key: `${base}.bytes_max`, count: limit.max, name: "max" } : undefined;
    const kind = limit.per === "line" ? "line_characters_max" : limit.per === "item" ? "item_characters_max" : "characters_max";
    return { key: `${base}.${kind}`, count: limit.max, name: "max" };
  }
  if (limit.min !== undefined && limit.measure === "characters" && limit.per === undefined) {
    return { key: `${base}.characters_min`, count: limit.min, name: "min" };
  }
  return undefined;
}

/** How the page that shows a refusal speaks of what was refused. */
export interface RefusalShown {
  /** What the user named the file, or the label its slot is drawn under. */
  readonly file?: string | undefined;
  /** What refuses it where no model is shown: a tool, or the way picked in it. The model by its name when left out. */
  readonly by?: "way" | "tool" | undefined;
}

/** The names of the files a limit can be on, as their slots and nodes are labelled. */
const MEDIA_NAMES: Readonly<Record<MediaLimit["name"], string>> = {
  first_frame: "canvas.generatePanel.firstFrame",
  end_frame: "canvas.generatePanel.endFrame",
  style: "server.model.input_field.style_image",
  reference: "server.model.input_field.reference_image",
  image: "canvas.handle.nodeImage",
  video: "canvas.handle.nodeVideo",
  audio: "canvas.handle.nodeAudio",
  song: "canvas.generatePanel.musicSong",
  vocal: "canvas.generatePanel.musicVocal",
};

/**
 * A file's size in the megabytes the vendors state their limits in, rounded so that a file over a limit never reads
 * the same as the limit. The number and its unit stay on one line.
 * @param bytes - The size.
 * @param round - Down for a limit, up for a file.
 * @returns The size with its unit, e.g. `50 MB`.
 * @throws {never} Never.
 */
function megabytes(bytes: number, round: (value: number) => number): string {
  const locale = getActiveLocale();
  return isolate(new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(round(bytes / 1e5) / 10).replaceAll(" ", "\u00a0"), locale);
}

/**
 * Tell the user which of their files the model does not take, its limit and what the file is (inner#2134).
 * @param media - The limit the file broke.
 * @param model - What the user knows the model as.
 * @param shown - How the page that says it speaks of the file and of what refuses it.
 * @returns The sentence.
 * @throws {never} Never.
 */
function mediaText(media: MediaLimit, model: string, shown: RefusalShown): string {
  const { file, by = "model" } = shown;
  const { measure, max, min, actual } = media;
  /**
   * A width and a height as they are read, held on one line.
   * @param size - Both, in pixels.
   * @returns E.g. `1280 × 720`.
   */
  const frame = (size: readonly [number, number]): string => isolate(`${String(size[0])}\u00a0×\u00a0${String(size[1])}`, getActiveLocale());
  const bounded = measure === "side" || measure === "pixels" || measure === "bytes" || measure === "ratio";
  return t(`server.model.input_limit.media_${measure}${bounded ? (max === undefined ? "_min" : "_max") : ""}`, {
    model,
    by,
    field: file !== undefined ? isolate(file, getActiveLocale()) : `${t(MEDIA_NAMES[media.name])}${media.item === undefined ? "" : ` ${String(media.item)}`}`,
    max: measure === "bytes" ? megabytes(max ?? 0, Math.floor) : (max ?? 0),
    min: min ?? 0,
    formats: formatPhrase((media.containers ?? []).map((container) => container.toUpperCase())),
    sizes: formatPhrase((media.sizes ?? []).map(frame)),
    actual: measure === "format" ? (formatNameOf(actual.mimeType) ?? "") : measure === "bytes" ? megabytes(actual.bytes ?? 0, Math.ceil) : frame(actual.size ?? [0, 0]),
  });
}

/**
 * Tell the user, in their language, why a model takes no run as set up (#1521): the limit a file of the run
 * broke, or the limit the run broke when the refusal states a count, else the setting relaxed moderation does not take when that is what stopped it, else that the
 * settings do not suit the model. The panel, the server's refusal and a failed node say it alike but for what `shown` names.
 * @param refusal - The refusal of the first upstream the run's route would try.
 * @param model - What the user knows the model as.
 * @param shown - How the page that says it speaks of the file a refusal is about, and of what refuses it.
 * @returns The sentence.
 * @throws {never} Never.
 */
export function inputRefusalText(refusal: InputRefusalShape, model: string, shown: RefusalShown = {}): string {
  const { by = "model" } = shown;
  const { limit, relaxed, media } = refusalFacts(refusal);
  if (media !== undefined) return mediaText(media, model, shown);
  if (relaxed !== undefined && limit === undefined) {
    return t("server.model.input_limit.relaxed_moderation", { model, field: t(RELAXED_FIELDS[relaxed] ?? `canvas.generatePanel.param.${relaxed}`) });
  }
  const sentence = limit === undefined ? undefined : sentenceOf(limit);
  if (limit === undefined || sentence === undefined) return t("server.model.input_limit.unsupported", { model, by });
  // A param with a name of its own goes by it; else a length in seconds is of a video or an audio param (`videos`,
  // `reference_audios` among them), and a count of text.
  const kind = limit.measure !== "seconds" ? "prompt" : limit.field.includes("audio") ? "audio" : "video";
  const name = NAMED_FIELDS.has(limit.field) ? limit.field : kind;
  const field = t(`server.model.input_field.${name}`);
  return t(sentence.key, { model, by, field, [sentence.name]: sentence.count });
}
