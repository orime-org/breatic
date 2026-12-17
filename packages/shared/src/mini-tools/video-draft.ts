// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

import { VIDEO_TOOL_SYNC_MODES } from "@shared/mini-tools/lipsync-timeline.js";
import { miniToolAnchorSchema, trackedMaskAnalysisInputSchema } from "@shared/mini-tools/analysis-input.js";

/** The panel tools: each has a collaborative `miniToolDraft:<id>` field (frames-split §5.5 plan shape row). */
export const VIDEO_TOOL_IDS = ["video.expand", "video.erase", "video.retake", "video.lip-sync", "video.remove-bg", "video.extract-frames", "video.transitions", "video.split"] as const;
export type VideoToolId = typeof VIDEO_TOOL_IDS[number];

const mediaInfoShape = {
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  duration: z.number().positive(),
  mimeType: z.string().min(1),
};

export const videoToolSourceRefSchema = z.strictObject({
  nodeId: z.string().uuid(),
  canonicalURL: z.string().url(),
  mediaInfo: z.strictObject(mediaInfoShape),
});

export const videoToolInputSchema = z.strictObject({
  inputId: z.string().uuid(),
  url: z.string().url(),
  cover: z.string().url().optional(),
  mediaInfo: z.strictObject(mediaInfoShape).partial().optional(),
  sourceNodeId: z.string().uuid().optional(),
});

const hash = z.string().regex(/^[a-f0-9]{64}$/);
/** One selected presentation version's tool input (§7.11): its toolInputId and plan. */
export const toolInputRefSchema = z.strictObject({ toolInputId: hash, planSha256: hash });
const toolInputRef = toolInputRefSchema;
/** The tool input each request input was planned against (§7.11, §7.13); the single-input tools name theirs `source`. */
export const miniToolPresentationRefSchema = z.strictObject({ source: toolInputRef });
/** A single-input tool's ref. */
export type MiniToolPresentationRef = z.infer<typeof miniToolPresentationRefSchema>;
/** A multi-input tool's refs, keyed by the draft input id each clip plays (frames-split §7.13). */
export const inputPresentationRefSchema = z.record(z.uuid(), toolInputRef);
/** A multi-input tool's refs. */
export type InputPresentationRef = z.infer<typeof inputPresentationRefSchema>;

/** Where the fixed source sits in an expansion's frame, in shares of the source: the frame holds the whole source. */
export const videoToolExpansionFrameSchema = z.strictObject({
  x: z.number().nonpositive(),
  y: z.number().nonpositive(),
  width: z.number().min(1),
  height: z.number().min(1),
}).refine((frame) => frame.x + frame.width >= 1 && frame.y + frame.height >= 1);

export const videoToolSyncModeSchema = z.enum(VIDEO_TOOL_SYNC_MODES);

// One dialogue row while it is edited: its person, audio and start may still be empty; the run freezes them (§9).
export const videoToolDialogueRowSchema = z.strictObject({
  dialogueId: z.string().uuid(),
  personId: z.string().min(1).nullable(),
  analysisRunId: z.string().uuid().nullable(),
  audioInputId: z.string().uuid().nullable(),
  startTime: z.number().nonnegative(),
});

const gridFrame = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * One transitions clip (execution design §13.5): `in` and `out` are frame numbers on the clip's own grid, `out > in`; its
 * outgoing transition's length is seconds, rounded to the output grid only when planned.
 */
export const videoToolTimelineClipSchema = z.strictObject({
  clipId: z.string().uuid(),
  inputId: z.string().uuid(),
  in: gridFrame,
  out: gridFrame,
  transition: z.strictObject({
    kind: z.enum(["cut", "fade", "wipeLeft", "wipeRight"]),
    duration: z.number().finite().nonnegative(),
  }),
}).refine((clip) => clip.out > clip.in, "A clip ends after its in-point");

const commonDraftShape = {
  version: z.literal(1),
  draftId: z.string().uuid(),
  revision: z.string().uuid(),
  source: videoToolSourceRefSchema,
  inputs: z.array(videoToolInputSchema).refine((inputs) => new Set(inputs.map((input) => input.inputId)).size === inputs.length),
};

// The selected version the parameters were set on (frames-split §7.13): their frame numbers belong to its grid. Drafts saved
// before it was stored have none and read as stale, so the user rebinds them to the current version.
const panelDraftShape = { ...commonDraftShape, presentationRef: miniToolPresentationRefSchema.optional() };

const draftSchemas = {
  "video.expand": z.strictObject({
    ...panelDraftShape,
    params: z.strictObject({
      frame: videoToolExpansionFrameSchema,
      ratio: z.enum(["free", "1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"]),
      prompt: z.string(),
    }),
  }),
  // The range and anchor are grid frames and the selection is the tracking analysis's own (execution design §10.2).
  "video.erase": z.strictObject({
    ...panelDraftShape,
    params: z.strictObject({
      range: trackedMaskAnalysisInputSchema.shape.range,
      anchor: miniToolAnchorSchema,
      region: trackedMaskAnalysisInputSchema.shape.region,
      trackingPrompt: z.string(),
    }),
  }),
  // The span is grid frames; the prompt says what happens in it (inner#2262).
  "video.retake": z.strictObject({
    ...panelDraftShape,
    params: z.strictObject({ range: trackedMaskAnalysisInputSchema.shape.range, prompt: z.string() }),
  }),
  // The anchor is a grid frame of the selected version (frames-split §7.13); the rows share one duration mode (§9.2).
  "video.lip-sync": z.strictObject({
    ...panelDraftShape,
    params: z.strictObject({
      anchor: miniToolAnchorSchema,
      dialogues: z.array(videoToolDialogueRowSchema).refine((rows) => new Set(rows.map((row) => row.dialogueId)).size === rows.length),
      syncMode: videoToolSyncModeSchema,
      // The lip-sync model the panel's picker once stored; kept so old drafts still parse, ignored everywhere and no longer
      // written: a run always uses the configured model (inner#2403).
      modelId: z.string().min(1).optional(),
    }),
  }),
  "video.remove-bg": z.strictObject({ ...panelDraftShape, params: z.strictObject({}) }),
  // The current frame is the player's grid frame number (frames-split §4.3, §10.7).
  "video.extract-frames": z.strictObject({
    ...panelDraftShape,
    params: z.strictObject({
      mode: z.enum(["first", "last", "current"]),
      frameIndex: gridFrame,
    }),
  }),
  // Each clip is trimmed on its own input's selected version, so the draft holds one ref per input (frames-split §7.13).
  "video.transitions": z.strictObject({
    ...commonDraftShape,
    presentationRef: inputPresentationRefSchema.optional(),
    params: z.strictObject({
      clips: z.array(videoToolTimelineClipSchema).refine((clips) => new Set(clips.map((clip) => clip.clipId)).size === clips.length),
    }),
  }),
  "video.split": z.strictObject({
    ...panelDraftShape,
    // Cuts are grid frame numbers (frames-split §10.7 split row).
    params: z.strictObject({ cuts: z.array(gridFrame), sensitivity: z.number().optional() }),
  }),
} satisfies Record<VideoToolId, z.ZodType>;

export type VideoToolDraftById = { [K in VideoToolId]: z.infer<typeof draftSchemas[K]> };
const typedDraftSchemas: { [K in VideoToolId]: z.ZodType<VideoToolDraftById[K]> } = draftSchemas;
export type VideoToolDraft = VideoToolDraftById[VideoToolId];
export type VideoToolDraftFields = { [K in VideoToolId as `miniToolDraft:${K}`]?: VideoToolDraftById[K] };
export type VideoToolSourceRef = z.infer<typeof videoToolSourceRefSchema>;
export type VideoToolInput = z.infer<typeof videoToolInputSchema>;
export type VideoToolDialogueRow = z.infer<typeof videoToolDialogueRowSchema>;
export type VideoToolSyncMode = z.infer<typeof videoToolSyncModeSchema>;
export type VideoToolTimelineClip = z.infer<typeof videoToolTimelineClipSchema>;

export type VideoToolDraftReading<K extends VideoToolId = VideoToolId> =
  | { state: "absent" }
  | { state: "supported" | "stale"; draft: VideoToolDraftById[K] }
  | { state: "unsupported" | "invalid"; value: unknown };

/**
 * Returns the schema of one tool's atomic parameter snapshot.
 * @param toolId - A supported video tool.
 * @returns Its source, parameters and copied inputs schema.
 * @throws {never} Never.
 */
export function videoToolDraftSchema<K extends VideoToolId>(toolId: K): z.ZodType<VideoToolDraftById[K]> {
  return typedDraftSchemas[toolId];
}

/**
 * Classifies persisted data while retaining unsupported values for explicit rebuild. Against a selected version, a draft
 * set on another version's toolInputId or plan, or saved with no presentationRef, is stale: it keeps its values, which are
 * frame numbers of a grid that is no longer shown (frames-split §7.13 Dv). A new playback file alone keeps both, so it
 * leaves the draft current. A multi-input draft is current only when it holds exactly the selected refs, each input's equal.
 * @param toolId - The tool whose scalar is being read.
 * @param value - Its stored raw value.
 * @param presentationRef - The selected versions' refs (`source` for a single-input tool, by input id otherwise); without
 * them only the format is judged.
 * @returns A supported (current) or stale draft, or its original reading state.
 * @throws {never} Never.
 */
export function readVideoToolDraft<K extends VideoToolId>(
  toolId: K, value: unknown, presentationRef?: Readonly<Record<string, MiniToolPresentationRef["source"]>>,
): VideoToolDraftReading<K> {
  if (value === undefined) return { state: "absent" };
  if (value !== null && typeof value === "object" && "version" in value && typeof value.version === "number" && Number.isInteger(value.version) && value.version !== 1) return { state: "unsupported", value };
  const parsed = videoToolDraftSchema(toolId).safeParse(value);
  if (!parsed.success) return { state: "invalid", value };
  const held: Readonly<Record<string, MiniToolPresentationRef["source"]>> = parsed.data.presentationRef ?? {};
  const stale = presentationRef !== undefined && (Object.keys(held).length !== Object.keys(presentationRef).length
    || Object.entries(presentationRef).some(([key, ref]) => held[key]?.toolInputId !== ref.toolInputId || held[key].planSha256 !== ref.planSha256));
  return { state: stale ? "stale" : "supported", draft: parsed.data };
}

/**
 * Lists registered source and copied-input addresses in stable encounter order.
 * @param draft - A validated draft snapshot.
 * @returns Its unique media and cover URLs.
 * @throws {never} Never.
 */
export function videoToolDraftAssetUrls(draft: VideoToolDraft): string[] {
  return [...new Set([draft.source.canonicalURL, ...draft.inputs.flatMap((input) => input.cover === undefined ? [input.url] : [input.url, input.cover])])];
}

const referenceIdentity = { version: z.literal(1), draftId: z.string().uuid(), analysisRunId: z.string().uuid(), inputFingerprint: z.string().regex(/^[a-f0-9]{64}$/) };

export const videoToolAnalysisRefSchema = z.discriminatedUnion("toolId", [
  z.strictObject({ ...referenceIdentity, toolId: z.literal("video.erase"), kind: z.literal("tracked_mask") }),
  z.strictObject({ ...referenceIdentity, toolId: z.literal("video.split"), kind: z.literal("scene_cuts") }),
  z.strictObject({ ...referenceIdentity, toolId: z.literal("video.lip-sync"), kind: z.literal("people") }),
]);
export type VideoToolAnalysisRef = z.infer<typeof videoToolAnalysisRefSchema>;

/**
 * Reads independently accepted analysis references from a raw node-data snapshot.
 * @param data - The node's scalar data fields.
 * @returns Valid references whose run keys match their stored identities.
 * @throws {never} Never.
 */
export function videoToolAnalysisRefs(data: Readonly<Record<string, unknown>>): VideoToolAnalysisRef[] {
  const references: VideoToolAnalysisRef[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (!key.startsWith("miniToolAnalysis:")) continue;
    const parsed = videoToolAnalysisRefSchema.safeParse(value);
    if (parsed.success && key === `miniToolAnalysis:${parsed.data.analysisRunId}`) references.push(parsed.data);
  }
  return references;
}
