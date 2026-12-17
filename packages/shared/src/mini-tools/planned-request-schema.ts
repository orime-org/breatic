// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { miniToolRequestSchema, type MiniToolRequest } from "@shared/mini-tools/request-schema.js";
import { inputPresentationRefSchema, miniToolPresentationRefSchema, videoToolAnalysisRefSchema, videoToolDraftSchema } from "@shared/mini-tools/video-draft.js";

const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const range = z.strictObject({ start: index, end: index }).refine((value) => value.end > value.start);
/**
 * Public recipes contain selection facts on grid frame numbers, never container capabilities or seconds (frames-split
 * §10.8 request row): a frame is its grid frame, a segment is a grid frame range [start, end).
 */
const removalRecipe = z.strictObject({ kind: z.literal("remove-bg") });
const frameRecipe = z.strictObject({ kind: z.literal("frame"), frameIndex: index });
const segmentRecipe = z.strictObject({ kind: z.literal("segment"), range });
const eraseRecipe = z.strictObject({ kind: z.literal("erase") });
const expandRecipe = z.strictObject({ kind: z.literal("expand") });
const retakeRecipe = z.strictObject({ kind: z.literal("retake") });
const lipSyncRecipe = z.strictObject({ kind: z.literal("lip-sync") });
const transitionsRecipe = z.strictObject({ kind: z.literal("transitions") });
export const miniToolExecutionRecipeSchema = z.discriminatedUnion("kind", [removalRecipe, frameRecipe, segmentRecipe, eraseRecipe, expandRecipe, retakeRecipe, lipSyncRecipe, transitionsRecipe]);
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
const split = z.strictObject({
  ...common, tool: z.literal("video.split"), draft: videoToolDraftSchema("video.split"),
  outputs: z.array(z.strictObject({ ...destination, recipe: segmentRecipe })),
});
// One output over the range; the tracked mask it erases comes from the one referenced tracking analysis (§10.4).
const erase = z.strictObject({
  ...common, tool: z.literal("video.erase"), draft: videoToolDraftSchema("video.erase"),
  outputs: z.array(z.strictObject({ ...destination, recipe: eraseRecipe })),
}).refine((request) => request.analysis_refs.length === 1 && request.analysis_refs[0]!.toolId === "video.erase", { path: ["analysis_refs"], message: "An erase names exactly one tracking analysis" });
// One output over the node's video; the people the rows name come from the one referenced people analysis (frames-split
// §10.8); whether each row's person belongs to it is admission's check.
const lipSync = z.strictObject({
  ...common, tool: z.literal("video.lip-sync"), draft: videoToolDraftSchema("video.lip-sync"),
  outputs: z.array(z.strictObject({ ...destination, recipe: lipSyncRecipe })),
}).refine((request) => request.analysis_refs.length === 1 && request.analysis_refs[0]!.toolId === "video.lip-sync", { path: ["analysis_refs"], message: "A lip-sync names exactly one people analysis" });
// One output over the whole source; expand reads no analysis (§10.5).
const expand = z.strictObject({
  ...common, tool: z.literal("video.expand"), draft: videoToolDraftSchema("video.expand"),
  outputs: z.array(z.strictObject({ ...destination, recipe: expandRecipe })),
}).refine((request) => request.analysis_refs.length === 0, { path: ["analysis_refs"], message: "An expand names no analysis" });
// One output over the whole source with the span regenerated; it reads no analysis (inner#2262).
const retake = z.strictObject({
  ...common, tool: z.literal("video.retake"), draft: videoToolDraftSchema("video.retake"),
  outputs: z.array(z.strictObject({ ...destination, recipe: retakeRecipe })),
}).refine((request) => request.analysis_refs.length === 0, { path: ["analysis_refs"], message: "A retake names no analysis" });
// Two clips, one on the node's current video and one on the picked input, in either order, a ref per clip input and one
// output (execution design §13.5; frames-split §7.13).
const transitions = z.strictObject({
  ...common, presentation_ref: inputPresentationRefSchema, tool: z.literal("video.transitions"), draft: videoToolDraftSchema("video.transitions"),
  outputs: z.array(z.strictObject({ ...destination, recipe: transitionsRecipe })),
}).superRefine((request, ctx) => {
  const { clips } = request.draft.params;
  const inputs = new Map(request.draft.inputs.map((input) => [input.inputId, input]));
  const held = clips.map((clip) => inputs.get(clip.inputId));
  const current = held.filter((input) => input?.sourceNodeId === request.draft.source.nodeId).length;
  if (clips.length !== 2 || held.some((input) => input === undefined) || current !== 1) {
    ctx.addIssue({ code: "custom", path: ["draft", "params", "clips"], message: "A transition joins the current video and one picked input" });
  }
  const refs = Object.keys(request.presentation_ref).sort();
  const played = [...new Set(clips.map((clip) => clip.inputId))].sort();
  if (refs.length !== played.length || refs.some((key, at) => key !== played[at])) {
    ctx.addIssue({ code: "custom", path: ["presentation_ref"], message: "Each clip input has exactly one tool input ref" });
  }
});
/** The tools a planned run has exactly one output for. */
const SINGLE_OUTPUT = new Set(["video.remove-bg", "video.lip-sync", "video.erase", "video.expand", "video.retake", "video.transitions"]);
/** Complete press-frozen drafts and ordered output mappings for planned execution. */
export const miniToolPlannedRequestSchema = z.discriminatedUnion("tool", [removal, frames, split, lipSync, erase, expand, retake, transitions]).superRefine((request, ctx) => {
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
