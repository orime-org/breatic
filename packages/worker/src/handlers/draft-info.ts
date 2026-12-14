// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Seedance 2.5 draft's results carry about it (inner#2410): the run's length, ratio and the seconds of video it
 * read, which its final is estimated with; each result adds its place and when it was delivered.
 */

import { logger } from "@breatic/core";
import { DRAFT_FINAL_MODEL, type DraftInfo } from "@breatic/shared";

import { entryOf } from "@worker/handlers/model-params.js";
import { sourceOf } from "@worker/handlers/source-of.js";

/** What every result of one draft run shares. */
export type DraftBase = Omit<DraftInfo, "resultIndex" | "createdAt">;

/**
 * The draft a run's results are, when the run was one.
 * @param taskId - The run.
 * @param model - The model it ran.
 * @param params - What it was given.
 * @returns The shared part of each result's draft info; undefined for a run that was no draft.
 * @throws {Error} When the catalog no longer holds the model or the final model.
 */
export async function draftBaseOf(taskId: string, model: string | undefined, params: Readonly<Record<string, unknown>> | undefined): Promise<DraftBase | undefined> {
  if (params?.draft !== true || model === undefined) return undefined;
  const declared = entryOf("video", model).params?.duration?.default;
  const duration = typeof params.duration === "number" ? params.duration : typeof declared === "number" ? declared : 0;
  const clips = [params.videos, params.video].flat().filter((url): url is string => typeof url === "string");
  // The final takes no more input video seconds than its own param allows, which is what an unknown length counts as.
  const most = entryOf("video", DRAFT_FINAL_MODEL).params?.video_seconds?.max ?? 0;
  let seconds = 0;
  for (const url of clips) seconds += (await clipSeconds(taskId, url)) ?? most;
  return {
    taskId,
    duration,
    aspectRatio: typeof params.aspect_ratio === "string" ? params.aspect_ratio : null,
    videoSeconds: Math.min(most, Math.ceil(seconds)),
  };
}

/**
 * How long a clip the draft read is, by the asset it is stored as. The result is already delivered when this is
 * asked, so a failed lookup is logged and answered as unknown rather than stopping the delivery.
 * @param taskId - The run, for the log.
 * @param url - The clip.
 * @returns Its seconds; null when no live asset of ours says.
 */
async function clipSeconds(taskId: string, url: string): Promise<number | null> {
  try {
    return (await sourceOf(url))?.durationSeconds ?? null;
  } catch (err) {
    logger.warn({ err, taskId }, "draft_clip_length_unread");
    return null;
  }
}

/**
 * One result's draft info.
 * @param base - What the run's results share.
 * @param resultIndex - The result's place; 0 for a run of one.
 * @returns The info, delivered now.
 */
export function draftInfoOf(base: DraftBase, resultIndex: number): DraftInfo {
  return { ...base, resultIndex, createdAt: new Date().toISOString() };
}
