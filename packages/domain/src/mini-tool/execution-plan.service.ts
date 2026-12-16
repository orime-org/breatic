// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { miniToolPlanLimitsSchema, x264PresetSchema, videoPresentationVersionSchema, type TaskEntity } from "@breatic/shared";
import {
  canonicalMiniToolValue, hashMiniToolValue, inputPresentationRefSchema, miniToolExecutionRecipeSchema, miniToolPlannedRequestSchema,
  miniToolPresentationRefSchema, miniToolSourceBindingSchema, miniToolTaskType, peopleAnalysisInputSchema, videoToolAnalysisRefSchema, videoToolDialogueRowSchema, videoToolDraftSchema, videoToolSyncModeSchema,
} from "@breatic/shared/mini-tools";
import type { AcceptedMiniToolExecution } from "@domain/mini-tool/execution-admission.service.js";
import * as taskRepo from "@domain/task/task.repo.js";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const common = {
  schemaVersion: z.literal(1), taskId: z.uuid(), projectId: z.uuid(), spaceId: z.uuid(), targetNodeIds: z.array(z.uuid()),
  binding: miniToolSourceBindingSchema, sourceKey: z.string().min(1),
  draft: z.unknown(), analysisRefs: z.array(videoToolAnalysisRefSchema),
  outputs: z.array(z.strictObject({ outputIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), nodeId: z.uuid(), recipe: miniToolExecutionRecipeSchema })).min(1),
  model: z.string().min(1), credits: z.number().nonnegative(), requestFingerprint: fingerprint, planFingerprint: fingerprint,
  // Who pays, frozen at admission and bound by the plan fingerprint (frames-split §5.5 configuration row).
  chargeTo: z.enum(["platform", "user"]),
};
const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const layout = z.strictObject({
  batches: z.array(z.array(index).min(1)),
  encodes: z.array(z.strictObject({ outputIndex: index, chunks: z.array(z.strictObject({ start: index, end: index })).min(1) })),
});
const frameWindow = z.strictObject({ start: index, end: index });
const frameWindows = z.array(frameWindow).min(1);
const stageJobs = z.array(z.strictObject({
  stage: z.enum(["prepare", "prepare_stitch", "track_prepare", "track_prepare_stitch", "track_join", "encode", "stitch", "faces", "clip_stem", "mask", "window", "model_composite", "composite"]),
  jobs: z.number().int().positive(),
}));
const classSize = { instance_type: z.string().min(1), vcpu: z.number().positive(), memory_gib: z.number().positive(), disk_gb: z.number().positive() };
const container = {
  containerClass: z.literal("MiniToolContainerStd4"), precheckSeconds: z.number().positive(),
  size: z.strictObject(classSize),
  prices: z.strictObject({ vcpu_second_usd: z.number().nonnegative(), memory_gib_second_usd: z.number().nonnegative(), disk_gb_second_usd: z.number().nonnegative() }),
  limits: miniToolPlanLimitsSchema,
};
const frozenToolInput = {
  presentationRef: miniToolPresentationRefSchema,
  // The selected version: its display grid, tool source and source keyframe statistics (frames-split §7.11).
  presentations: z.strictObject({ source: videoPresentationVersionSchema }), versionIds: z.strictObject({ source: fingerprint }),
};
const encode = z.strictObject({ crf: z.number().int().min(0).max(51), preset: x264PresetSchema });
const runContainer = z.strictObject({ ...container, startSeconds: z.number().nonnegative().finite(), encode, chunkRetries: index });
const rect = z.strictObject({ x: z.number().int(), y: z.number().int(), width: z.number().int().positive(), height: z.number().int().positive() });
/** The route a model tool's calls take, frozen at admission (inner#1306 execution design §11.2; inner#2048 §12.4). */
const modelRoute = z.strictObject({ mode: z.literal("upstream"), upstream: z.string().min(1) });
const presentationTime = z.strictObject({ numerator: z.number().int().nonnegative(), denominator: z.number().int().positive() });
const rate = z.strictObject({ numerator: z.number().int().positive(), denominator: z.number().int().positive() });
const box = z.strictObject({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });
/** One model's frozen payer key row and route (inner#2047 execution design §13.4). */
const modelKeys = z.record(z.string().min(1), z.strictObject({ keyId: z.uuid().nullable(), route: modelRoute }));
const storedPlanSchema = z.union([
  z.strictObject({ ...common, ...frozenToolInput, tool: z.enum(["video.extract-frames", "video.split"]), layout,
    // The stage counts frozen beside the layout (§97 D12-1); plans admitted before them have none.
    stageJobs: stageJobs.optional(),
    outputSeconds: z.array(z.number().nonnegative().finite()), container: runContainer,
  }),
  // A removal (§5.3; inner#2048 §12.4).
  z.strictObject({ ...common, ...frozenToolInput, tool: z.literal("video.remove-bg"), route: modelRoute,
    body: z.strictObject({ video: z.strictObject({ kind: z.literal("prepared"), inputId: z.literal("source"), job: z.string().regex(/^[0-9a-f-]{36}:prep:0$/) }),
      background_color: z.literal("Transparent"), output_container_and_codec: z.literal("webm_vp9"), preserve_audio: z.literal(true) }),
    preparation: z.strictObject({ ...container, chunks: frameWindows, chunkRetries: index, encode }), stageJobs,
  }),
  // An erase run (execution design §10.4).
  z.strictObject({ ...common, ...frozenToolInput, tool: z.literal("video.erase"), route: modelRoute,
    tracking: z.strictObject({ analysisRunId: z.uuid(), rleKey: z.string().min(1) }), range: frameWindow,
    grid: z.strictObject({ mode: z.enum(["frames", "resample"]), rate: z.number().positive(), frameCount: z.number().int().positive() }),
    asyncRejection: z.strictObject({ path: z.string().min(1), equals: z.json() }), matte: z.strictObject({ dilate: index, feather: index }),
    composite: frameWindows, stageJobs, container: runContainer,
  }),
  // An expand run (execution design §10.5).
  z.strictObject({ ...common, ...frozenToolInput, tool: z.literal("video.expand"), route: modelRoute,
    layout: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive(), sourceX: z.number().int(), sourceY: z.number().int(), overSide: z.literal(false) }),
    frame: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() }), size: z.enum(["832*480", "480*832"]), targetRoi: rect, sourceRoi: rect,
    prompt: z.string().min(1), seed: index, modelFps: z.number().int().positive(),
    windows: z.array(z.strictObject({ span: z.strictObject({ start: presentationTime, end: presentationTime }), duration: z.union([z.literal(5), z.literal(10)]) })).min(1),
    composite: frameWindows, stageJobs, container: runContainer,
  }),
  // A segment retake (inner#2262 design §4).
  z.strictObject({ ...common, ...frozenToolInput, tool: z.literal("video.retake"), route: modelRoute,
    range: frameWindow, head: index, tail: index.nullable(), seconds: z.number().int().positive(), resolution: z.enum(["480p", "720p", "1080p", "4k"]),
    still: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() }), prompt: z.string().min(1),
    composite: frameWindows, stageJobs, container: runContainer,
  }),
  // A lip-sync run (execution design §9.3, §13.4): each model's key row and route are its own.
  z.strictObject({ ...common, ...frozenToolInput, tool: z.literal("video.lip-sync"), modelKeys,
    timeline: z.strictObject({ duration: z.number().positive(), videoDuration: z.number().positive(), syncMode: videoToolSyncModeSchema }),
    usedRange: z.strictObject({ start: z.literal(0), end: z.number().int().positive() }),
    dialogues: z.array(videoToolDialogueRowSchema.omit({ analysisRunId: true }).extend({
      personId: z.string().min(1), audioInputId: z.uuid(), duration: z.number().positive() })).min(1),
    persons: z.array(z.strictObject({ personId: z.string().min(1), detectionNumber: z.number().int().positive(), anchor: z.strictObject({ frameIndex: index }), anchorFaceBox: box })).min(1),
    tracking: z.strictObject({ model: z.string().min(1) }), cropSize: z.number().int().positive(), faceFeather: z.number().min(0).max(1),
    faceProfile: peopleAnalysisInputSchema.shape.profile,
    layout: z.strictObject({ preparation: frameWindows, persons: z.number().int().positive(), composite: frameWindows,
      tracking: z.strictObject({ forward: z.array(frameWindow), reverse: z.array(frameWindow) }) }),
    stageJobs, container: runContainer.extend({ rawDiskBytes: z.number().int().positive() }),
  }),
  // A transitions run (execution design §13.5): every input's ref, selected version, binding and key by its draft input id.
  z.strictObject({ ...common, tool: z.literal("video.transitions"),
    presentationRef: inputPresentationRefSchema, presentations: z.record(z.uuid(), videoPresentationVersionSchema), versionIds: z.record(z.uuid(), fingerprint),
    bindings: z.record(z.uuid(), miniToolSourceBindingSchema), sourceKeys: z.record(z.uuid(), z.string().min(1)),
    layout: z.strictObject({ encode: z.array(frameWindow), window: z.array(frameWindow) }), stageJobs,
    profile: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive(), fps: rate, timeBase: rate, pixFmt: z.enum(["yuv420p", "yuva420p"]),
      color: z.strictObject({ matrix: z.literal("bt709"), range: z.literal("tv"), primaries: z.literal("bt709"), transfer: z.literal("bt709") }),
      codec: z.enum(["h264", "vp9"]), encode: z.strictObject({ crf: z.number().int().min(0).max(51), preset: z.string().min(1) }), alpha: z.boolean() }),
    container: runContainer,
    windowContainer: z.strictObject({ ...container, containerClass: z.literal("MiniToolContainerGl"),
      size: z.strictObject({ ...classSize, render_pixels_per_second: z.number().positive() }) }),
  }),
]);

/** The original SQL parent and its verified immutable execution plan. */
export interface MiniToolExecutionPlan { task: TaskEntity; execution: AcceptedMiniToolExecution }

/**
 * Bind every executable field to the original parent and complete persisted plan.
 * @param taskId - The immutable accepted run UUID.
 * @returns The physical parent and verified plan, including hidden history.
 * @throws {Error} When persistence, lane, identity, output mapping or hash differs.
 */
export async function readMiniToolExecutionPlan(taskId: string): Promise<MiniToolExecutionPlan> {
  const task = await taskRepo.getMiniToolExecutionTask(taskId);
  if (task === null) throw new Error("Planned video execution has no owning task");
  return executionPlanFromTask(task);
}

/**
 * Validate a frozen plan under the caller's lock.
 * @param task - The original physical parent, never replacement queue data.
 * @returns Original parent and verified executable inputs.
 * @throws {z.ZodError} When persisted fields violate their versioned contract.
 * @throws {Error} When original lane, parent, output mapping or complete plan hash differs.
 */
export async function executionPlanFromTask(task: TaskEntity): Promise<MiniToolExecutionPlan> {
  if (task.source !== "mini_tool" || task.mode !== "append") throw new Error("Planned video execution has no owning task");
  const stored = storedPlanSchema.parse(task.params.miniToolExecution);
  const draft = videoToolDraftSchema(stored.tool).parse(stored.draft);
  miniToolPlannedRequestSchema.parse({ tool: stored.tool, project_id: stored.projectId, space_id: stored.spaceId, run_id: stored.taskId,
    draft, analysis_refs: stored.analysisRefs, outputs: stored.outputs, presentation_ref: stored.presentationRef });
  const execution = { ...stored, draft } as AcceptedMiniToolExecution;
  const { requestFingerprint: _requestFingerprint, planFingerprint, ...projection } = execution;
  if (task.taskType !== miniToolTaskType(execution.tool)
    || execution.taskId !== task.id || execution.projectId !== task.projectId || execution.spaceId !== task.spaceId || execution.model !== task.model
    || !frozenInputsMatch(execution)
    || ((execution.tool === "video.extract-frames" || execution.tool === "video.split")
      && (execution.model !== execution.tool || execution.outputSeconds.length !== execution.outputs.length))
    || canonicalMiniToolValue(execution.targetNodeIds) !== canonicalMiniToolValue(execution.outputs.map((output) => output.nodeId))
    || await hashMiniToolValue(projection) !== planFingerprint) throw new Error("Planned execution differs from its original parent or complete plan");
  return { task, execution };
}

/**
 * Whether each frozen input's selected version is the one its ref and registered binding name.
 * @param execution - The plan.
 * @returns True when every input matches.
 * @throws {never} Never.
 */
function frozenInputsMatch(execution: AcceptedMiniToolExecution): boolean {
  if (execution.tool === "video.transitions") {
    const inputs = Object.keys(execution.presentationRef);
    return inputs.length === Object.keys(execution.presentations).length && inputs.every((inputId) => {
      const version = execution.presentations[inputId]; const ref = execution.presentationRef[inputId]!; const binding = execution.bindings[inputId];
      return version !== undefined && binding !== undefined && version.sourceFingerprint === binding.contentHash && version.toolInputId === ref.toolInputId
        && version.planSha256 === ref.planSha256 && version.versionId === execution.versionIds[inputId];
    });
  }
  const version = execution.presentations.source;
  return version.sourceFingerprint === execution.binding.contentHash && version.toolInputId === execution.presentationRef.source.toolInputId
    && version.planSha256 === execution.presentationRef.source.planSha256 && version.versionId === execution.versionIds.source;
}
