// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { miniToolRequestSchema, type MiniToolRequest } from "@shared/mini-tools/request-schema.js";
import { miniToolPresentationRefSchema, videoToolAnalysisRefSchema, videoToolDraftSchema } from "@shared/mini-tools/video-draft.js";

const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const range = z.strictObject({ start: index, end: index }).refine((value) => value.end > value.start);
/**
 * Public recipes contain selection facts on grid frame numbers, never container capabilities or seconds (frames-split
 * §10.8 request row): a frame is its grid frame, a segment is a grid frame range [start, end).
 */
export const miniToolExecutionRecipeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("frame"), frameIndex: index }),
  z.strictObject({ kind: z.literal("segment"), range }),
]);
const common = { project_id: z.uuid(), space_id: z.uuid(), run_id: z.uuid(), analysis_refs: z.array(videoToolAnalysisRefSchema), presentation_ref: miniToolPresentationRefSchema };
const destination = { outputIndex: index, nodeId: z.uuid() };
const frames = z.strictObject({
  ...common, tool: z.literal("video.extract-frames"), draft: videoToolDraftSchema("video.extract-frames"),
  outputs: z.array(z.strictObject({ ...destination, recipe: miniToolExecutionRecipeSchema.options[0] })),
});
const split = z.strictObject({
  ...common, tool: z.literal("video.split"), draft: videoToolDraftSchema("video.split"),
  outputs: z.array(z.strictObject({ ...destination, recipe: miniToolExecutionRecipeSchema.options[1] })),
});
/** Complete press-frozen drafts and ordered output mappings for planned execution. */
export const miniToolPlannedRequestSchema = z.discriminatedUnion("tool", [frames, split]).superRefine((request, ctx) => {
  if (request.outputs.length === 0 || request.outputs.some((output, position) => output.outputIndex !== position)) {
    ctx.addIssue({ code: "custom", path: ["outputs"], message: "A fresh execution requires its complete ordered output indices" });
  }
  if (new Set(request.outputs.map((output) => output.nodeId)).size !== request.outputs.length
    || request.outputs.some((output) => output.nodeId === request.draft.source.nodeId)) {
    ctx.addIssue({ code: "custom", path: ["outputs"], message: "Output destinations must be unique and distinct from the source" });
  }
});
/** A planned execution, independent from legacy submissions. */
export type MiniToolPlannedRequest = z.infer<typeof miniToolPlannedRequestSchema>;

/** Existing submissions retain their original public contract. */
export type MiniToolSubmission = MiniToolRequest | MiniToolPlannedRequest;
/** The admission union preserves legacy requests alongside complete planned submissions. */
export const miniToolSubmissionSchema: z.ZodType<MiniToolSubmission> = z.union([miniToolRequestSchema, miniToolPlannedRequestSchema]);
