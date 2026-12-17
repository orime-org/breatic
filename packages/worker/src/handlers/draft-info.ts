// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a draft's results carry about it (inner#2410, inner#2425): the run's length, ratio and the seconds of video it
 * read, which its final is estimated with, the model that makes its final, and when its results were written back, one
 * time for all of them; each result adds its place.
 */

import { logger } from "@breatic/core";
import { draftEstimateOf, storedClipSeconds } from "@breatic/domain";
import type { DraftInfo } from "@breatic/shared";

/** What every result of one draft run shares, the time its results were written back included. */
export type DraftBase = Omit<DraftInfo, "resultIndex">;

/**
 * The draft a run's results are, when the run was one.
 * @param taskId - The run.
 * @param model - The model it ran.
 * @param params - What it was given.
 * @returns The shared part of each result's draft info; undefined for a run that was no draft.
 * @throws {Error} When the catalog cannot be read.
 */
export async function draftBaseOf(taskId: string, model: string | undefined, params: Readonly<Record<string, unknown>> | undefined): Promise<DraftBase | undefined> {
  if (params?.draft !== true || model === undefined) return undefined;
  return { taskId, ...(await draftEstimateOf(model, params, (url) => clipSeconds(taskId, url))), createdAt: new Date().toISOString() };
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
    return await storedClipSeconds(url);
  } catch (err) {
    logger.warn({ err, taskId }, "draft_clip_length_unread");
    return null;
  }
}

/**
 * One result's draft info.
 * @param base - What the run's results share.
 * @param resultIndex - The result's place; 0 for a run of one.
 * @returns The info.
 */
export function draftInfoOf(base: DraftBase, resultIndex: number): DraftInfo {
  return { ...base, resultIndex };
}
