// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { miniToolRequestSchema, type MiniToolRequest } from "@shared/mini-tools/request-schema.js";
import { focusCropRectSchema, miniToolPresentationRefSchema, videoFocusCropDraftSchema, videoToolAnalysisRefSchema, videoToolDraftSchema } from "@shared/mini-tools/video-draft.js";

const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const range = z.strictObject({ start: index, end: index }).refine((value) => value.end > value.start);
/**
 * Public recipes contain selection facts on grid frame numbers, never container capabilities or seconds (frames-split
 * §10.8 request row): a frame is its grid frame, a video focus crop adds its rectangle in P.display (§5.5 recipe row), a segment
 * is a grid frame range [start, end).
 */
const removalRecipe = z.strictObject({ kind: z.literal("remove-bg") });
const frameRecipe = z.strictObject({ kind: z.literal("frame"), frameIndex: index, crop: focusCropRectSchema.optional() });
const segmentRecipe = z.strictObject({ kind: z.literal("segment"), range });
const eraseRecipe = z.strictObject({ kind: z.literal("erase") });
const expandRecipe = z.strictObject({ kind: z.literal("expand") });
export const miniToolExecutionRecipeSchema = z.discriminatedUnion("kind", [removalRecipe, frameRecipe, segmentRecipe, eraseRecipe, expandRecipe]);
const common = { project_id: z.uuid(), space_id: z.uuid(), run_id: z.uuid(), analysis_refs: z.array(videoToolAnalysisRefSchema), presentation_ref: miniToolPresentationRefSchema };
const destination = { outputIndex: index, nodeId: z.uuid() };
const removal = z.strictObject({
  ...common, tool: z.literal("video.remove-bg"), draft: videoToolDraftSchema("video.remove-bg"),
  outputs: z.array(z.strictObject({ ...destination, recipe: removalRecipe })),
});
const frames = z.strictObject({
  ...common, tool: z.literal("video.extract-frames"), draft: videoToolDraftSchema("video.extract-frames"),
  outputs: z.array(z.strictObject({ ...destination, recipe: frameRecipe })),
});
// A video focus crop (§5.5 plan shape row): one output on the panel node, a frame recipe with its crop equal to the draft's.
const focusCrop = z.strictObject({
  ...common, tool: z.literal("video.focus-crop"), draft: videoFocusCropDraftSchema,
  outputs: z.array(z.strictObject({ ...destination, recipe: frameRecipe })),
}).refine((request) => request.outputs.every((output) => output.recipe.frameIndex === request.draft.params.frameIndex && output.recipe.crop !== undefined
  && (["x", "y", "width", "height"] as const).every((key) => output.recipe.crop![key] === request.draft.params.crop[key])), { path: ["outputs"], message: "A focus crop's recipe is its draft's frame and crop" });
const split = z.strictObject({
  ...common, tool: z.literal("video.split"), draft: videoToolDraftSchema("video.split"),
  outputs: z.array(z.strictObject({ ...destination, recipe: segmentRecipe })),
});
// One output over the range; the tracked mask it erases comes from the one referenced tracking analysis (§10.4).
const erase = z.strictObject({
  ...common, tool: z.literal("video.erase"), draft: videoToolDraftSchema("video.erase"),
  outputs: z.array(z.strictObject({ ...destination, recipe: eraseRecipe })),
}).refine((request) => request.analysis_refs.length === 1 && request.analysis_refs[0]!.toolId === "video.erase", { path: ["analysis_refs"], message: "An erase names exactly one tracking analysis" });
// One output over the whole source; expand reads no analysis (§10.5).
const expand = z.strictObject({
  ...common, tool: z.literal("video.expand"), draft: videoToolDraftSchema("video.expand"),
  outputs: z.array(z.strictObject({ ...destination, recipe: expandRecipe })),
}).refine((request) => request.analysis_refs.length === 0, { path: ["analysis_refs"], message: "An expand names no analysis" });
/** The tools a planned run has exactly one output for. */
const SINGLE_OUTPUT = new Set(["video.remove-bg", "video.erase", "video.expand", "video.focus-crop"]);
/** Complete press-frozen drafts and ordered output mappings for planned execution. */
export const miniToolPlannedRequestSchema = z.discriminatedUnion("tool", [removal, frames, focusCrop, split, erase, expand]).superRefine((request, ctx) => {
  if (request.outputs.length === 0 || request.outputs.some((output, position) => output.outputIndex !== position)
    || (SINGLE_OUTPUT.has(request.tool) && request.outputs.length !== 1)) {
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
