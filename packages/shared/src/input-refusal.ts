// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { t } from "@shared/i18n/index.js";

/** What one input limit counts and where it stops, as `@breatic/provider` states it on a reject. */
export interface InputLimitShape {
  readonly field: string;
  readonly measure: "characters" | "lines" | "chinese_characters" | "bytes" | "seconds";
  readonly max?: number;
  readonly min?: number;
  readonly per?: "line" | "item";
}

/** Why no upstream takes a run, as `@breatic/provider` answers it: a value it does not take, or a limit's words. */
export type InputRefusalShape =
  | { readonly param: string; readonly value: unknown }
  | { readonly reason: string; readonly evaluationError?: string; readonly limit?: InputLimitShape; readonly relaxed?: string };

/** What a refusal states for the user, kept with a failed run: the limit it broke, or the setting relaxed moderation does not take. */
export interface RefusalFacts {
  readonly limit?: InputLimitShape;
  readonly relaxed?: string;
}

/**
 * What a refusal states for the user.
 * @param refusal - The refusal.
 * @returns Its limit and its setting, each only when stated.
 * @throws {never} Never.
 */
export function refusalFacts(refusal: InputRefusalShape): RefusalFacts {
  if ("param" in refusal) return {};
  return { ...(refusal.limit && { limit: refusal.limit }), ...(refusal.relaxed && { relaxed: refusal.relaxed }) };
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

/**
 * Tell the user, in their language, why a model takes no run as set up (#1521): the limit the run broke when the
 * refusal states a count, else the setting relaxed moderation does not take when that is what stopped it, else that the
 * settings do not suit the model. One sentence, the same on the panel, in the server's refusal and on a failed node.
 * @param refusal - The refusal of the first upstream the run's route would try.
 * @param model - What the user knows the model as.
 * @returns The sentence.
 * @throws {never} Never.
 */
export function inputRefusalText(refusal: InputRefusalShape, model: string): string {
  const { limit, relaxed } = refusalFacts(refusal);
  if (relaxed !== undefined && limit === undefined) {
    return t("server.model.input_limit.relaxed_moderation", { model, field: t(RELAXED_FIELDS[relaxed] ?? `canvas.generatePanel.param.${relaxed}`) });
  }
  const sentence = limit === undefined ? undefined : sentenceOf(limit);
  if (limit === undefined || sentence === undefined) return t("server.model.input_limit.unsupported", { model });
  // A param with a name of its own goes by it; else a length in seconds is of a video or an audio param (`videos`,
  // `reference_audios` among them), and a count of text.
  const kind = limit.measure !== "seconds" ? "prompt" : limit.field.includes("audio") ? "audio" : "video";
  const name = NAMED_FIELDS.has(limit.field) ? limit.field : kind;
  const field = t(`server.model.input_field.${name}`);
  return t(sentence.key, { model, field, [sentence.name]: sentence.count });
}
