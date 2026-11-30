// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A document as one read in a conversation showed it (inner#2258): what a
 * document proposal is checked against, and what a stored reply keeps beside
 * what the model read. Its own module, free of the `ai` SDK, so the history
 * replay and the test doubles can read it without loading the tools.
 */
import { z } from "zod";

const blockSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  text: z.string(),
  lossy: z.boolean(),
  partial: z.boolean(),
});

/**
 * A document as one read in this conversation showed it, which a proposal can
 * go to (inner#2258): the blocks that read showed, numbered from `first` (1
 * when absent, past 1 when only a range from it was read), and how many blocks
 * the whole document has, the last marker's N, when the read said so.
 */
export const readDocumentSchema = z.object({
  spaceId: z.string(),
  spaceName: z.string(),
  blocks: z.array(blockSchema),
  first: z.number().int().positive().optional(),
  blocksTotal: z.number().int().nonnegative().optional(),
});

export type ReadDocument = z.infer<typeof readDocumentSchema>;
