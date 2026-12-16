// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.5 drafts (inner#2410): a final is asked for with `draft_of`, naming the draft's task and result; the
 * server and the worker each read the draft's reference from that task, so the reference never travels with a request.
 */

import { z } from "zod";

/** The model that makes a draft's 1080p or 4K final, served only by our gateway. */
export const DRAFT_FINAL_MODEL = "seedance-2.5-draft-final";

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
});
