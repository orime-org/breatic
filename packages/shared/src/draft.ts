// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Drafts (inner#2410, inner#2425): a final is asked for with `draft_of`, naming the draft's task and result; the
 * server and the worker each read the draft's reference from that task, so the reference never travels with a request.
 * Each drafting model names its final model in the catalog (`draft_final`), and a draft's info carries it.
 */

import { z } from "zod";

/** The final of a draft whose info names none: only Seedance 2.5 made drafts before drafts named their final (inner#2425). */
export const LEGACY_DRAFT_FINAL_MODEL = "seedance-2.5-draft-final";

/** The draft a final is made from: its task and its place among that run's results. */
export const draftOfSchema = z.strictObject({
  taskId: z.string().uuid(),
  resultIndex: z.number().int().min(0),
});

/** The draft a final is made from. */
export type DraftOf = z.infer<typeof draftOfSchema>;

/**
 * A Seedance 2.5 draft a result is, as it is stored and sent (`DraftInfo`): the node, its result cells, a history row's
 * metadata, a clipboard and a paste's history items all hold this shape. `createdAt` is an ISO instant as the worker
 * writes it, or epoch milliseconds.
 */
export const draftInfoSchema = z.object({
  taskId: z.string().min(1).max(64),
  resultIndex: z.number().int().min(0),
  createdAt: z.union([z.string().min(1).max(40), z.number()]),
  duration: z.number().nonnegative(),
  aspectRatio: z.string().max(16).nullable(),
  videoSeconds: z.number().nonnegative(),
  finalModel: z.string().min(1).max(128).optional(),
});

/**
 * The model that makes a draft's final.
 * @param draft - The draft's info.
 * @param draft.finalModel - The final model it names, absent on a draft written before drafts named theirs.
 * @returns The final model's name.
 */
export function finalModelOf(draft: { finalModel?: string }): string {
  return draft.finalModel ?? LEGACY_DRAFT_FINAL_MODEL;
}

/**
 * The params a draft's final takes from the draft, each only where the final model declares it: the server admits and
 * holds on them, the panel estimates on them.
 * @param draft - The draft's run.
 * @param draft.duration - Its output seconds.
 * @param draft.aspectRatio - Its ratio, null when the first frame decided it.
 * @param draft.videoSeconds - The seconds of input video it read.
 * @param declares - Whether the final model declares a param.
 * @returns The params, without the resolution the user picks.
 */
export function finalParamsOf(
  draft: { duration: number; aspectRatio: string | null; videoSeconds: number },
  declares: (param: string) => boolean,
): Record<string, string | number> {
  return {
    ...(declares("duration") ? { duration: draft.duration } : {}),
    ...(draft.aspectRatio === null || !declares("aspect_ratio") ? {} : { aspect_ratio: draft.aspectRatio }),
    ...(declares("video_seconds") ? { video_seconds: draft.videoSeconds } : {}),
  };
}
