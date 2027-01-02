// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomInt } from "node:crypto";
import { z } from "zod";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError, generationAdmissionRepo, withActorAdmission, env, getMiniToolsConfig, getNodeTaskConfig, projectAuthService, type MiniToolsConfig, type DbTx } from "@breatic/core";
import {
  canEditContent,
  TaskStatus, ceilToCreditCent, decodePrerollFrames, extractPromptText, t,
  type MiniToolPlanDetectorProfile, type MiniToolPlanTarget, type TaskEntity, type TaskStatusType, type VideoPresentationVersion,
} from "@breatic/shared";
import {
  batchVideoRunOutputs, canonicalMiniToolValue, clipJobWindows, estimateAudioEncodeSeconds, fitTransitions, lipsyncMonotonicSegments, lipsyncPictureBytes,
  lipsyncResultSourceFrames, lipsyncSourceSpan, miniToolById, miniToolChargeTo, miniToolTaskType, miniToolPlannedRequestSchema, estimateVideoJobSeconds,
  hashMiniToolValue, planModelWindows, planTransitionChunks, planVideoEncodeChunks, planVideoTimeline, plannedStageJobs, planVideoFrames, planVideoSplit,
  trackingClips, transitionOutputProfile, videoCarrierGeometry, videoExpandLayout, type FrameWindow, type FramesExecutionLayout, type InputPresentationRef,
  type LipsyncExecutionLayout, type LipsyncTimeline, type ModelGrid, type RetakePlan, type ModelWindow, type MiniToolPlannedRequest, type MiniToolPresentationRef, type MiniToolSourceBinding,
  type MiniToolStageJobs, type TransitionExecutionLayout, type TransitionOutputProfile, type VideoDecodeKey, type VideoEncodeChunk, type VideoEncodeKey,
  type VideoEncoderRates, type VideoExecutionDialogue, type VideoExpandLayout, type VideoFrameTimeline, type VideoJobWork,
} from "@breatic/shared/mini-tools";
import { resolveSource, toolSourceObjects } from "@domain/mini-tool/analysis.service.js";
import { presentsTransparent, selectedToolInput } from "@domain/mini-tool/selected-tool-input.js";
import { prepareVideoRemoveBackground, type PreparedVideoRemoveBackground } from "@domain/mini-tool/remove-background-preparation.service.js";
import { eraseTracking, expandBox, type EraseTracking, type ExpandBox } from "@domain/mini-tool/erase-expand-admission.js";
import { retakeLimits, retakePlan, retakePrompt } from "@domain/mini-tool/retake-admission.js";
import { assertOpaqueSource, eraseModelLimits, eraseRangeGrid, trackingClipSeconds } from "@domain/mini-tool/tracking-range.js";
import {
  lipsyncClipCropBytes, lipsyncCompositeChunks, lipSyncDialogues, lipSyncModel, lipSyncPeople, rawDiskBytes, lipSyncTimeline, type LipSyncPerson,
} from "@domain/mini-tool/lipsync-admission.js";
import { transitionSourceWindow } from "@domain/mini-tool/transition-source-window.js";
import { admitModelCall, miniToolRunRoute, type MiniToolModelRoute } from "@domain/mini-tool/model-call-admission.js";
import { resolveKeys, type ResolvedKeys } from "@domain/provider/provider-keys.js";
import { videoEncoderRates } from "@domain/asset/video-encoder-rates.js";
import { containerCostUsd } from "@domain/credit/container-cost.js";
import { creditsForUsd } from "@domain/credit/usage-cost.js";
import { MIN_TASK_CREDIT_COST } from "@domain/model-catalog/model-catalog.js";
import * as taskRepo from "@domain/task/task.repo.js";
import * as presentationPinService from "@domain/presentation/presentation-pin.service.js";
import type { MiniToolHold } from "@domain/mini-tool/mini-tool-hold.js";

/** Frozen common planning facts owned by the physical SQL task. */
interface ExecutionPlan {
  schemaVersion: 1; taskId: string; projectId: string; spaceId: string; targetNodeIds: string[];
  binding: MiniToolSourceBinding; sourceKey: string; draft: MiniToolPlannedRequest["draft"];
  analysisRefs: MiniToolPlannedRequest["analysis_refs"]; outputs: MiniToolPlannedRequest["outputs"][number][];
  model: string; credits: number; requestFingerprint: string; planFingerprint: string;
  /** Who pays, frozen at admission from the platform-funded set; the runner reads it (frames-split §5.5). */
  chargeTo: "platform" | "user";
}
/** A frozen standard-4 container policy: class, precheck floor, size, prices and output limits. */
export type MiniToolContainerPolicy = { containerClass: "MiniToolContainerStd4"; precheckSeconds: number; size: MiniToolsConfig["classes"][string]; prices: MiniToolsConfig["prices"]; limits: MiniToolsConfig["plan_limits"] };
/** The model input a removal sends: prepared from the source by this run's preparation `<taskId>:prep:0`. */
export type PreparedModelInputRef = { kind: "prepared"; inputId: "source"; job: string };
/** The standard-4 policy every model tool's container steps run on, with the encoder start, encode parameters and chunk retries. */
export type MiniToolRunContainer = MiniToolContainerPolicy & { startSeconds: number; encode: { crf: number; preset: MiniToolPlanTarget["preset"] }; chunkRetries: number };
/**
 * What every planned video execution freezes about its tool input (§7.11): the ref and the selected version, whose display
 * grid, tool source and source keyframe statistics the runner reads.
 */
type FrozenToolInput = {
  presentationRef: MiniToolPresentationRef;
  presentations: Record<"source", VideoPresentationVersion>;
  versionIds: Record<"source", string>;
};
/** The GL class a transition's overlap windows render on (execution design §13.5), frozen as a container policy. */
export type MiniToolGlContainerPolicy = Omit<MiniToolContainerPolicy, "containerClass"> & { containerClass: "MiniToolContainerGl" };
/** One model's frozen payer key row (null on our keys) and the route that key gives (inner#2047 execution design §13.4). */
export interface MiniToolModelKeys { keyId: string | null; route: MiniToolModelRoute }
/**
 * A lip-sync run (execution design §9.2, §9.3, §13.4): the timeline and the used grid frames, the rows with their registered
 * durations, the people they name, the tracker, the crop and feather, the face detector profile its faces jobs run, the
 * container layout and its stage counts, the raw disk budget, and per model (the lip-sync model and the tracker) the key row and route its calls go out on.
 */
export type LipSyncExecution = {
  tool: "video.lip-sync"; modelKeys: Record<string, MiniToolModelKeys>; timeline: LipsyncTimeline; usedRange: { start: 0; end: number };
  dialogues: VideoExecutionDialogue[]; persons: LipSyncPerson[]; tracking: { model: string }; cropSize: number; faceFeather: number;
  faceProfile: MiniToolPlanDetectorProfile; layout: LipsyncExecutionLayout; stageJobs: MiniToolStageJobs[]; container: MiniToolRunContainer & { rawDiskBytes: number };
};
/**
 * A transitions run (execution design §13.5; frames-split §5.4, §7.17): each clip input's ref, selected version, binding and
 * key by its draft input id, the chunk layout on the output grid, the output profile, and the classes its encode and
 * window jobs run on.
 */
export type TransitionsExecution = {
  tool: "video.transitions";
  presentationRef: InputPresentationRef;
  presentations: Record<string, VideoPresentationVersion>;
  versionIds: Record<string, string>;
  bindings: Record<string, MiniToolSourceBinding>;
  sourceKeys: Record<string, string>;
  layout: TransitionExecutionLayout; stageJobs: MiniToolStageJobs[]; profile: TransitionOutputProfile;
  container: MiniToolRunContainer; windowContainer: MiniToolGlContainerPolicy;
};
/**
 * The original server-owned execution stored under tasks.params.miniToolExecution. A model tool freezes the route its
 * model calls take (inner#2048 execution design §12.4): the payer's while the payer's key pays, the measured upstream
 * otherwise; its `credits` are only what we pay.
 */
export type AcceptedMiniToolExecution = ExecutionPlan & (TransitionsExecution | (FrozenToolInput & (
  | { tool: "video.extract-frames" | "video.split"; layout: FramesExecutionLayout;
    /** The container jobs each stage sends, counted from `layout` at admission (§97 D12-1); absent on plans admitted before. */
    stageJobs?: MiniToolStageJobs[];
    /** The standard-4 policy and the encoder start seconds every job of the layout pays, frozen at admission. */
    container: MiniToolRunContainer;
    /** Each output's planned work in seconds without job start, frozen at admission. */
    outputSeconds: number[] }
  | { tool: "video.remove-bg"; route: MiniToolModelRoute;
    body: Omit<PreparedVideoRemoveBackground["params"], "video"> & { video: PreparedModelInputRef };
    /** The standard-4 model-input preparation (§5.3): its policy, presentation-frame chunk windows and encode parameters. */
    preparation: MiniToolContainerPolicy & { chunks: FrameWindow[]; chunkRetries: number; encode: { crf: number; preset: MiniToolPlanTarget["preset"] } };
    stageJobs: MiniToolStageJobs[] }
  | { tool: "video.erase"; route: MiniToolModelRoute;
    /** The tracking analysis the run reads and its RLE (execution design §10.4 request row). */
    tracking: EraseTracking;
    /** The range's presentation frames and the model grid over them (§10.4 model grid row). */
    range: FrameWindow; grid: ModelGrid;
    asyncRejection: { path: string; equals: unknown }; matte: { dilate: number; feather: number };
    /** The composite chunks over the whole presentation (§10.4 steps row). */
    composite: FrameWindow[]; stageJobs: MiniToolStageJobs[]; container: MiniToolRunContainer }
  | ({ tool: "video.expand"; route: MiniToolModelRoute;
    /** The even target layout (§10.5 geometry row), the resolved prompt, the frozen seed and the windows on the presentation. */
    layout: VideoExpandLayout; prompt: string; seed: number; windows: ModelWindow[]; modelFps: number;
    composite: FrameWindow[]; stageJobs: MiniToolStageJobs[]; container: MiniToolRunContainer } & ExpandBox)
  | ({ tool: "video.retake"; route: MiniToolModelRoute;
    /** The span, the stills' grid frames and size, what the model is asked for and the plain-text prompt (inner#2262 design §4.2, §4.3). */
    range: FrameWindow; prompt: string;
    composite: FrameWindow[]; stageJobs: MiniToolStageJobs[]; container: MiniToolRunContainer } & Omit<RetakePlan, "last">)
  | LipSyncExecution
)));
/** The plan facts every tool shares, before its tool-specific fields. */
type ExecutionCommon = Omit<ExecutionPlan, "binding" | "sourceKey" | "model" | "credits" | "requestFingerprint" | "planFingerprint" | "chargeTo">;
/** The complete executable projection hashed before its two identity fields are attached. */
type ExecutionProjection = AcceptedMiniToolExecution extends infer T ? T extends unknown ? Omit<T, "requestFingerprint" | "planFingerprint"> : never : never;
/** A prepared plan and the account key row its model calls go out on, null on our keys (inner#2048 §12.4). */
interface PreparedExecution { plan: ExecutionProjection; keyId: string | null }
/** Frames a second in a retake model's result, for the composite's estimate only: the composite counts the real ones. */
const RETAKE_RESULT_FPS = 24;
/** The narrow admission response, without prescribing terminal public result projection. */
export interface MiniToolExecutionAdmission { taskId: string; status: TaskStatusType }
/** The immutable task namespace, separate from analysis and worker-only steps. */
export interface MiniToolExecutionTaskParams extends Record<string, unknown> { miniToolExecution: AcceptedMiniToolExecution }
const replayIdentitySchema = z.object({
  schemaVersion: z.literal(1), tool: z.enum(["video.remove-bg", "video.extract-frames", "video.split", "video.erase", "video.expand", "video.retake", "video.lip-sync", "video.transitions"]),
  taskId: z.uuid(), projectId: z.uuid(), spaceId: z.uuid(), requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
const statusSchema = z.enum(TaskStatus);

/**
 * Return an accepted run before consulting changed registrations, drafts or prices.
 * @param task - The original physical parent.
 * @param request - The complete press-frozen request.
 * @param userId - The current editor.
 * @param fingerprint - Canonical whole-request identity.
 * @returns Original identity and current computation status.
 * @throws {ConflictError} When lane, actor or request identity differs.
 * @throws {z.ZodError} When the persisted computation status is invalid.
 */
function replay(task: TaskEntity, request: MiniToolPlannedRequest, userId: string, fingerprint: string): MiniToolExecutionAdmission {
  const identity = replayIdentitySchema.safeParse(task.params.miniToolExecution);
  if (task.source !== "mini_tool" || task.taskType !== miniToolTaskType(request.tool) || task.userId !== userId
    || task.projectId !== request.project_id || task.spaceId !== request.space_id || !identity.success || identity.data.tool !== request.tool
    || identity.data.taskId !== task.id || identity.data.projectId !== task.projectId
    || identity.data.spaceId !== task.spaceId || identity.data.requestFingerprint !== fingerprint) throw new ConflictError(t("server.idempotency.mismatch"));
  return { taskId: task.id, status: statusSchema.parse(task.status) };
}

/**
 * The frozen standard-4 policy of a container step.
 * @param containerClass - The configured class.
 * @param precheckSeconds - The step's precheck floor.
 * @param config - The acceptance snapshot.
 * @returns The policy.
 * @throws {Error} When the class is not configured.
 */
function containerPolicy(containerClass: string, precheckSeconds: number, config: MiniToolsConfig): MiniToolContainerPolicy {
  const size = config.classes[containerClass];
  if (size === undefined || containerClass !== "MiniToolContainerStd4") throw new Error(`Container class ${containerClass} is not a configured standard-4 class`);
  return { containerClass, precheckSeconds, size, prices: config.prices, limits: config.plan_limits };
}

/**
 * The one container quote rule (§5.4), for every container step, retries included: frozen seconds are the larger of the
 * precheck floor and the planned work; credits are those seconds at the frozen price, ceiled to the credit cent, never
 * under the task minimum.
 * @param policy - The frozen container policy.
 * @param plannedSeconds - The planned work's seconds over every job of the step.
 * @returns The credits.
 * @throws {Error} When pricing facts are invalid.
 */
function containerCredits(policy: Pick<MiniToolContainerPolicy, "precheckSeconds" | "size" | "prices">, plannedSeconds: number): number {
  const usd = containerCostUsd({ wallMs: Math.max(policy.precheckSeconds, plannedSeconds) * 1000, cpuUsec: null }, policy.size, policy.prices);
  return Math.max(ceilToCreditCent(creditsForUsd(usd, env.CREDIT_MULTIPLIER)), MIN_TASK_CREDIT_COST);
}

/**
 * The planned seconds of a layout: every batch job's start plus its outputs' work, every encoded output's work plus one
 * start per chunk job and one for its stitch.
 * @param layout - The layout.
 * @param seconds - Each output's frozen work, by output index.
 * @param startSeconds - The encoder's start seconds.
 * @returns The seconds.
 * @throws {never} Never.
 */
function layoutSeconds(layout: FramesExecutionLayout, seconds: ReadonlyMap<number, number>, startSeconds: number): number {
  /**
   * One output's frozen work.
   * @param index - The output index.
   * @returns Its seconds, 0 when not frozen.
   * @throws {never} Never.
   */
  const work = (index: number): number => seconds.get(index) ?? 0;
  return layout.batches.reduce((total, batch) => total + startSeconds + batch.reduce((sum, index) => sum + work(index), 0), 0)
    + layout.encodes.reduce((total, encode) => total + work(encode.outputIndex) + startSeconds * (encode.chunks.length + 1), 0);
}

/**
 * The seconds one container job may take: the configured share of the task budget.
 * @param config - The snapshot.
 * @returns The seconds.
 * @throws {Error} When the task configuration cannot be read.
 */
export function shareSeconds(config: MiniToolsConfig): number {
  return config.encoding.chunk_share * (getNodeTaskConfig().default_budget_ms / 1000);
}

/**
 * The decode-rate key a job reads its frames with (§5.4 estimate row): the edit file's tier when tools read it, else the
 * original's `sourceDecodeKey`, both frozen in the selected version's tool source.
 * @param version - The selected version.
 * @returns The key.
 * @throws {never} Never.
 */
function toolDecodeKey(version: VideoPresentationVersion): VideoDecodeKey {
  return version.toolSource.edit?.tier ?? version.toolSource.sourceDecodeKey;
}

/**
 * The decode pre-roll every job reading the tool source pays (§5.4 estimate row, §7.16): none on the all-intra edit file,
 * up to the largest keyframe interval on the original.
 * @param version - The selected version.
 * @returns The pre-roll frames.
 * @throws {never} Never.
 */
function prerollOf(version: VideoPresentationVersion): number {
  const { toolSource, display } = version;
  return decodePrerollFrames({ toolSource: toolSource.edit === null ? "original" : "edit", keyframes: toolSource.keyframes, fps: display.fps });
}

/**
 * The work of one job over a span of grid frames read from the tool source (§5.4 estimate row): the display geometry in and
 * out, the tool source's decode key and pre-roll, never a tone map (only an edit-file encode tone maps).
 * @param version - The selected version.
 * @param count - The span's frame count.
 * @param encodeKey - What the job encodes to.
 * @returns The job work.
 * @throws {never} Never.
 */
function spanWork(version: VideoPresentationVersion, count: number, encodeKey: VideoEncodeKey = "playback"): VideoJobWork {
  const { width, height } = version.display;
  return { encodedFrames: Math.max(count, 1), prerollFrames: prerollOf(version), sourceWidth: width, sourceHeight: height,
    outputWidth: width, outputHeight: height, decodeKey: toolDecodeKey(version), encodeKey, toneMap: false };
}

/**
 * One grid frame's work on the tool source, without the pre-roll: `planVideoEncodeChunks` adds each chunk's own pre-roll
 * (§5.4 chunking row), so a per-frame cost that already spread a span's pre-roll would count it twice.
 * @param version - The selected version.
 * @param rates - The frozen encoder rates.
 * @returns The seconds per frame.
 * @throws {RangeError} When a size or rate is out of range.
 */
function frameWorkSeconds(version: VideoPresentationVersion, rates: VideoEncoderRates): number {
  return estimateVideoJobSeconds({ ...spanWork(version, 1), prerollFrames: 0 }, rates) - rates.startSeconds;
}

/**
 * The exact §5.4 job layout of a run: each output's work on the tool source, stable batches within the per-job cap and the
 * chunk share, chunk windows for an output that alone exceeds the share, then one stitch for it.
 * @param outputs - The verified outputs.
 * @param version - The selected version.
 * @param config - The acceptance snapshot.
 * @param tool - The tool.
 * @returns The layout and each output's work seconds.
 * @throws {AppError} When an output that cannot be chunked alone exceeds the share.
 * @throws {RangeError} When the work or the configuration is out of range.
 */
export function runLayout(outputs: MiniToolPlannedRequest["outputs"][number][], version: VideoPresentationVersion,
  config: MiniToolsConfig, tool: "video.extract-frames" | "video.split"): { layout: FramesExecutionLayout; works: number[] } {
  const rates = videoEncoderRates(config);
  const spans = outputs.map(({ recipe }) => ("frameIndex" in recipe ? { first: recipe.frameIndex, count: 1 } : "range" in recipe ? { first: recipe.range.start, count: recipe.range.end - recipe.range.start } : { first: 0, count: 1 }));
  const works = spans.map(({ count }) => estimateVideoJobSeconds(spanWork(version, count), rates) - rates.startSeconds);
  const share = shareSeconds(config);
  const perJob = config.executions[tool].max_outputs_per_job;
  const { batches, oversized } = batchVideoRunOutputs(works, { maxOutputsPerJob: perJob, shareSeconds: share, fixedSeconds: rates.startSeconds });
  // Only a segment is encoded in chunks; any other output over one share has no layout that fits (§5.4 limit row).
  if (oversized.some((index) => outputs[index]!.recipe.kind !== "segment")) throw runTooLong(config);
  const encodes = oversized.map((index) => {
    const { first, count } = spans[index]!;
    const chunks = planVideoEncodeChunks({ frameCount: count, frameSeconds: frameWorkSeconds(version, rates), prerollFrames: prerollOf(version), targetSeconds: share - rates.startSeconds })
      .map((chunk) => ({ start: chunk.start + first, end: chunk.end + first }));
    return { outputIndex: outputs[index]!.outputIndex, chunks };
  });
  return { layout: { batches: batches.map((batch) => batch.map((index) => outputs[index]!.outputIndex)), encodes }, works };
}

/**
 * Refuse a run whose largest stage sends more standard-4 jobs at once than the parallel cap, with its reason (§97 D12-1;
 * frames-split §5.4).
 * @param stages - The planned stages and their job counts.
 * @param config - The acceptance snapshot.
 * @throws {AppError} When a stage exceeds the cap.
 */
function assertWithinParallelCap(stages: readonly MiniToolStageJobs[], config: MiniToolsConfig): void {
  if (stages.some((stage) => stage.jobs > config.encoding.max_parallel_chunks)) throw runTooLong(config);
}

/**
 * The refusal of a run that cannot be laid out within the parallel cap and the chunk share (frames-split §5.4).
 * @param config - The acceptance snapshot.
 * @returns The error.
 * @throws {never} Never.
 */
function runTooLong(config: MiniToolsConfig): AppError {
  return new AppError(400, t("server.mini_tool.runTooLong", { max: config.encoding.max_parallel_chunks }));
}

/**
 * The model-input preparation of a removal (§5.3, §5.4): the whole grid in one standard-4 job, or chunk windows plus a
 * stitch when it exceeds the chunk share.
 * @param version - The selected version.
 * @param config - The acceptance snapshot.
 * @returns The chunk windows and the planned seconds.
 * @throws {RangeError} When the work is out of range.
 */
function preparationLayout(version: VideoPresentationVersion, config: MiniToolsConfig): { chunks: VideoEncodeChunk[]; seconds: number } {
  const rates = videoEncoderRates(config);
  const { frameCount } = version.display;
  const work = estimateVideoJobSeconds(spanWork(version, frameCount), rates) - rates.startSeconds;
  const share = shareSeconds(config);
  if (rates.startSeconds + work <= share) return { chunks: [{ start: 0, end: frameCount }], seconds: rates.startSeconds + work };
  const chunks = planVideoEncodeChunks({ frameCount, frameSeconds: frameWorkSeconds(version, rates), prerollFrames: prerollOf(version), targetSeconds: share - rates.startSeconds });
  return { chunks, seconds: work + rates.startSeconds * (chunks.length + 1) };
}

/**
 * The display duration of a selected version: its grid frames over its fps.
 * @param version - The selected version.
 * @returns The seconds.
 * @throws {never} Never.
 */
function gridSeconds(version: VideoPresentationVersion): number {
  const { frameCount, fps } = version.display;
  return (frameCount * fps.denominator) / fps.numerator;
}

/**
 * Seconds to decode and convert one pixel of the tool source at its frozen decode key.
 * @param version - The selected version.
 * @param rates - The encoder rates.
 * @returns The seconds per pixel.
 * @throws {never} Never.
 */
function decodePixelSeconds(version: VideoPresentationVersion, rates: VideoEncoderRates): number {
  return 1 / rates.decodeConvertPixelsPerSecond[toolDecodeKey(version)];
}

/**
 * The composite chunks of a model run over the whole grid (frames-split §5.4): one job when it fits the chunk share, else
 * even chunks of it, each paying the tool source's pre-roll.
 * @param version - The selected version.
 * @param frameSeconds - One output frame's composite work.
 * @param config - The acceptance snapshot.
 * @returns The chunks.
 * @throws {RangeError} When the work is out of range.
 */
function compositeChunks(version: VideoPresentationVersion, frameSeconds: number, config: MiniToolsConfig): FrameWindow[] {
  const startSeconds = config.encoding.encoder.start_seconds;
  const share = shareSeconds(config);
  const { frameCount } = version.display;
  if (startSeconds + frameCount * frameSeconds <= share) return [{ start: 0, end: frameCount }];
  return planVideoEncodeChunks({ frameCount, frameSeconds, prerollFrames: prerollOf(version), targetSeconds: share - startSeconds });
}

/**
 * The frozen standard-4 policy of a model run's container steps.
 * @param settings - The tool's configured container class and precheck.
 * @param settings.container_class - The class.
 * @param settings.precheck_seconds - The precheck floor.
 * @param config - The acceptance snapshot.
 * @returns The policy with the encoder start, encode parameters and chunk retries.
 * @throws {Error} When the class is not configured.
 */
function runContainer(settings: { container_class: string; precheck_seconds: number }, config: MiniToolsConfig): MiniToolRunContainer {
  return { ...containerPolicy(settings.container_class, settings.precheck_seconds, config), startSeconds: config.encoding.encoder.start_seconds,
    encode: { crf: config.presentation.crf, preset: config.presentation.preset }, chunkRetries: config.encoding.chunk_retries };
}

/**
 * The keys a model tool's calls go out on, resolved once at the start of its preparation (inner#2048 §12.4): the
 * payer's for the model while its key is live, ours otherwise.
 * @param projectId - The run's Project; its Studio's payer supplies the keys.
 * @param model - The catalog model the run calls.
 * @returns The media's keys.
 * @throws {ProviderKeySealBroken} When the payer's sealed key cannot be opened here.
 */
async function modelRunKeys(projectId: string, model: string): Promise<{ media: ResolvedKeys }> {
  return { media: await resolveKeys({ projectId }, { kind: "media", model }) };
}

/**
 * What a model call adds to the hold (inner#2048 §12.4 freeze row): its price when our keys pay it, nothing when the
 * payer's key does.
 * @param credits - Its admitted price.
 * @param keys - The run's keys.
 * @param keys.media - The media's keys.
 * @returns The credits we hold for it.
 * @throws {never} Never.
 */
function oursOf(credits: number, keys: { media: ResolvedKeys }): number {
  return keys.media.keyId === null ? credits : 0;
}

/**
 * Admit a removal over its selected tool input (§5.3): the model body takes the prepared model input of this run's
 * preparation `<taskId>:prep:0`; the quote is the preparation's container quote plus the model's when our keys pay it.
 * @param request - The fresh removal request.
 * @param common - The plan facts every tool shares.
 * @returns The plan projection and the key row.
 * @throws {ValidationError} When the tool input is not the selected, ready one.
 * @throws {AppError} When the model is unavailable on the run's keys, the source too long or the preparation over the parallel cap.
 * @throws {Error} When ingest or pricing fails.
 */
async function prepareRemoval(request: Extract<MiniToolPlannedRequest, { tool: "video.remove-bg" }>, common: ExecutionCommon): Promise<PreparedExecution> {
  const config = structuredClone(getMiniToolsConfig());
  const settings = config.executions["video.remove-bg"];
  const keys = await modelRunKeys(request.project_id, settings.model);
  const prepared = await prepareVideoRemoveBackground(request.draft.source, settings.model);
  const version = await selectedToolInput(request.presentation_ref.source, prepared.binding, prepared.sourceKey, config);
  const modelCredits = await admitModelCall(prepared.model, { params: prepared.params, durations: { video: [gridSeconds(version)] }, sources: ["video"] }, keys);
  const layout = preparationLayout(version, config);
  const stageJobs = plannedStageJobs({ preparation: layout.chunks });
  assertWithinParallelCap(stageJobs, config);
  const preparation = { ...containerPolicy(settings.preparation.container_class, settings.preparation.precheck_seconds, config), chunks: layout.chunks,
    chunkRetries: config.encoding.chunk_retries, encode: { crf: config.presentation.crf, preset: config.presentation.preset } };
  const plan: ExecutionProjection = { ...common, tool: request.tool, binding: prepared.binding, sourceKey: prepared.sourceKey, model: prepared.model,
    route: miniToolRunRoute(keys), body: { ...prepared.params, video: { kind: "prepared", inputId: "source", job: `${request.run_id}:prep:0` } },
    presentationRef: request.presentation_ref, presentations: { source: version }, versionIds: { source: version.versionId }, preparation, stageJobs,
    chargeTo: miniToolChargeTo(request.tool), credits: containerCredits(preparation, layout.seconds) + oursOf(modelCredits, keys) };
  return { plan, keyId: keys.media.keyId };
}

/**
 * The selected tool input of a model run, refusing a transparent source (execution design §10.4 transparent source row:
 * neither Bria nor VACE takes alpha).
 * @param request - The fresh request.
 * @param config - The acceptance snapshot.
 * @returns The source and its selected version.
 * @throws {AppError} When the source presents with transparency.
 * @throws {ValidationError} When the tool input is not the selected one.
 * @throws {Error} When ingest fails.
 */
async function modelRunSource(request: Extract<MiniToolPlannedRequest, { tool: "video.erase" | "video.expand" | "video.retake" }>, config: MiniToolsConfig): Promise<{
  binding: MiniToolSourceBinding; sourceKey: string; version: VideoPresentationVersion;
}> {
  const { binding, sourceKey } = await resolveSource(request.draft.source);
  const version = await selectedToolInput(request.presentation_ref.source, binding, sourceKey, config);
  assertOpaqueSource(version);
  return { binding, sourceKey, version };
}

/**
 * Admit an erase run (execution design §10.4): the anchor inside the range, the one completed tracking analysis made for
 * this selection, the model grid over the range within Bria's seconds; the quote is the prepare, mask, composite and
 * stitch container work, plus Bria over the grid's seconds when our keys pay it.
 * @param request - The fresh erase request.
 * @param common - The plan facts every tool shares.
 * @returns The plan projection and the key row.
 * @throws {AppError} When a check refuses the run with its reason, or the deployment offers no erase.
 * @throws {ValidationError} When the tool input is not the selected, ready one.
 * @throws {Error} When ingest, a read or pricing fails.
 */
async function prepareErase(request: Extract<MiniToolPlannedRequest, { tool: "video.erase" }>, common: ExecutionCommon): Promise<PreparedExecution> {
  const config = structuredClone(getMiniToolsConfig());
  const settings = config.executions["video.erase"];
  if (settings === undefined) throw new AppError(400, t("server.mini_tool.unavailable"));
  const keys = await modelRunKeys(request.project_id, settings.model.name);
  const limits = eraseModelLimits(settings.model);
  if (limits === null) throw new AppError(503, t("server.mini_tool.unavailable"));
  const { binding, sourceKey, version } = await modelRunSource(request, config);
  const { params } = request.draft;
  const { first, count, grid } = eraseRangeGrid(version.display, params.range, params.anchor, limits);
  const tracking = await eraseTracking(request, request.project_id, binding.canonicalURL);
  const modelCredits = await admitModelCall(settings.model.name, { params: {}, durations: { video: [grid.frameCount / grid.rate] }, sources: ["video"] }, keys);
  const rates = videoEncoderRates(config);
  const pixels = version.display.width * version.display.height;
  const decode = pixels * decodePixelSeconds(version, rates);
  const encode = pixels / rates.encodePixelsPerSecond;
  // A composite frame decodes the source and, inside the range, the result, and encodes the output (§10.4 composite row).
  const frameSeconds = 2 * decode + encode;
  const composite = compositeChunks(version, frameSeconds, config);
  const range = { start: first, end: first + count };
  const stageJobs = plannedStageJobs({ preparation: range, composite });
  assertWithinParallelCap(stageJobs, config);
  const container = runContainer(settings, config);
  const prepare = estimateVideoJobSeconds(spanWork(version, count), rates);
  const mask = rates.startSeconds + grid.frameCount * encode;
  // The preparation and the mask are one job each and never chunked: either over one chunk share refuses the run, as a
  // composite chunk over it would (frames-split §5.4 dispatch row).
  if (Math.max(prepare, mask) > shareSeconds(config)) throw runTooLong(config);
  const seconds = prepare + mask + composite.reduce((total, chunk) => total + rates.startSeconds + (chunk.end - chunk.start) * frameSeconds, 0)
    + estimateAudioEncodeSeconds(gridSeconds(version), { startSeconds: rates.startSeconds, aacEncodeSecondsPerSecond: config.encoding.encoder.aac_encode_seconds_per_second });
  const plan: ExecutionProjection = { ...common, tool: request.tool, binding, sourceKey, presentationRef: request.presentation_ref, presentations: { source: version },
    versionIds: { source: version.versionId }, chargeTo: miniToolChargeTo(request.tool), model: settings.model.name, route: miniToolRunRoute(keys),
    tracking, range, grid, asyncRejection: settings.model.async_rejection, matte: settings.matte, composite, stageJobs, container,
    credits: containerCredits(container, seconds) + oursOf(modelCredits, keys) };
  return { plan, keyId: keys.media.keyId };
}

/**
 * Admit an expand run (execution design §10.5): the source within the duration limit, the even target within the long-side
 * limit, the standard frame and its two rectangles, the resolved prompt, a random seed and the windows over the whole
 * presentation; the quote is every window's three container jobs, the composite and stitch, plus each window's VACE price
 * when our keys pay it.
 * @param request - The fresh expand request.
 * @param common - The plan facts every tool shares.
 * @returns The plan projection and the key row.
 * @throws {AppError} When a check refuses the run with its reason, or the deployment offers no expand.
 * @throws {ValidationError} When the tool input is not the selected, ready one.
 * @throws {Error} When ingest, a read or pricing fails.
 */
async function prepareExpand(request: Extract<MiniToolPlannedRequest, { tool: "video.expand" }>, common: ExecutionCommon): Promise<PreparedExecution> {
  const config = structuredClone(getMiniToolsConfig());
  const settings = config.executions["video.expand"];
  if (settings === undefined) throw new AppError(400, t("server.mini_tool.unavailable"));
  const keys = await modelRunKeys(request.project_id, settings.model.name);
  const { binding, sourceKey, version } = await modelRunSource(request, config);
  const { display } = version;
  const videoSeconds = gridSeconds(version);
  if (videoSeconds > settings.max_duration_seconds) throw new AppError(400, t("server.mini_tool.expandTooLong", { max: settings.max_duration_seconds }));
  const layout = videoExpandLayout(request.draft.params.frame, display, settings.max_target_side);
  if (layout.overSide) throw new AppError(400, t("server.mini_tool.expandTooLarge", { max: settings.max_target_side }));
  const box = expandBox(layout, display);
  const prompt = extractPromptText(request.draft.params.prompt).trim() || (miniToolById("video.expand")?.prompt?.defaultText ?? "");
  const windows = planModelWindows({ fps: display.fps, frameCount: display.frameCount }, settings.model.max_window_seconds, settings.model.overlap_seconds);
  let modelCredits = 0;
  for (const window of windows) {
    modelCredits += await admitModelCall(settings.model.name, { params: { duration: window.duration }, durations: { video: [window.duration] }, sources: ["video"] }, keys);
  }
  const rates = videoEncoderRates(config);
  const decode = decodePixelSeconds(version, rates);
  const standard = box.frame.width * box.frame.height;
  // A composite frame decodes the source and up to two overlapping backgrounds, and encodes the target.
  const compositeFrameSeconds = (display.width * display.height + 2 * standard) * decode + layout.width * layout.height / rates.encodePixelsPerSecond;
  const composite = compositeChunks(version, compositeFrameSeconds, config);
  // Each window is its own stage of up to three jobs and counts toward the parallel cap (§12.4 stage job counts row).
  const stageJobs = plannedStageJobs({ windows: windows.length, composite });
  assertWithinParallelCap(stageJobs, config);
  const container = runContainer(settings, config);
  // Each window renders its grid in the standard frame and its mask, a later window takes one condition frame; then each
  // composite chunk and the stitch (§10.5 quote row).
  const windowSeconds = windows.reduce((total, window, k) => {
    const frames = settings.model.model_fps * window.duration;
    return total + rates.startSeconds + frames * (display.width * display.height * decode + standard / rates.encodePixelsPerSecond)
      + rates.startSeconds + frames * standard / rates.encodePixelsPerSecond + (k > 0 ? rates.startSeconds + standard * decode : 0);
  }, 0);
  const seconds = windowSeconds + composite.reduce((total, chunk) => total + rates.startSeconds + (chunk.end - chunk.start) * compositeFrameSeconds, 0)
    + estimateAudioEncodeSeconds(videoSeconds, { startSeconds: rates.startSeconds, aacEncodeSecondsPerSecond: config.encoding.encoder.aac_encode_seconds_per_second });
  const plan: ExecutionProjection = { ...common, tool: request.tool, binding, sourceKey, presentationRef: request.presentation_ref, presentations: { source: version },
    versionIds: { source: version.versionId }, chargeTo: miniToolChargeTo(request.tool), model: settings.model.name, route: miniToolRunRoute(keys),
    layout, ...box, prompt, seed: randomInt(0, 2 ** 31 - 1), windows, modelFps: settings.model.model_fps, composite, stageJobs, container,
    credits: containerCredits(container, seconds) + oursOf(modelCredits, keys) };
  return { plan, keyId: keys.media.keyId };
}

/**
 * Admit a segment retake (inner#2262 design §4): an opaque source whose shape the model takes, a span of 4 to 30 s, a
 * prompt (asked for by `acceptMiniToolExecution`, so a quote is given before it is written); the quote is the stills', composite and stitch container work, plus the model's clip when our keys pay it.
 * @param request - The fresh retake request.
 * @param common - The plan facts every tool shares.
 * @returns The plan projection and the key row.
 * @throws {AppError} When a check refuses the run with its reason, or the deployment offers no retake.
 * @throws {ValidationError} When the tool input is not the selected, ready one.
 * @throws {Error} When ingest, a read or pricing fails.
 */
async function prepareRetake(request: Extract<MiniToolPlannedRequest, { tool: "video.retake" }>, common: ExecutionCommon): Promise<PreparedExecution> {
  const config = structuredClone(getMiniToolsConfig());
  const settings = config.executions["video.retake"];
  if (settings === undefined) throw new AppError(400, t("server.mini_tool.unavailable"));
  const keys = await modelRunKeys(request.project_id, settings.model.name);
  const limits = retakeLimits(settings.model);
  if (limits === null) throw new AppError(503, t("server.mini_tool.unavailable"));
  const { binding, sourceKey, version } = await modelRunSource(request, config);
  const { range } = request.draft.params;
  const { head, tail, seconds, resolution, still } = retakePlan(version.display, range, limits);
  // The price does not depend on the prompt, so a quote is given while it is still being written; admission asks for one.
  const prompt = extractPromptText(request.draft.params.prompt).trim();
  const modelCredits = await admitModelCall(settings.model.name,
    { params: { duration: seconds, resolution, generate_audio: false }, durations: {}, sources: ["image"] }, keys);
  const rates = videoEncoderRates(config);
  const pixels = version.display.width * version.display.height;
  const decode = pixels * decodePixelSeconds(version, rates);
  // A composite frame decodes the source and, inside the span, the result, and encodes the output.
  const frameSeconds = 2 * decode + pixels / rates.encodePixelsPerSecond;
  const composite = compositeChunks(version, frameSeconds, config);
  const stills = tail === null ? 1 : 2;
  const stageJobs = plannedStageJobs({ stills, composite });
  assertWithinParallelCap(stageJobs, config);
  const container = runContainer(settings, config);
  // Each chunk that meets the span reads the whole result once more, for the colour of its first and last frame.
  const fits = composite.filter((chunk) => chunk.start < range.end && chunk.end > range.start).length;
  const containerSeconds = stills * estimateVideoJobSeconds(spanWork(version, 1), rates) + fits * seconds * RETAKE_RESULT_FPS * decode
    + composite.reduce((total, chunk) => total + rates.startSeconds + (chunk.end - chunk.start) * frameSeconds, 0)
    + estimateAudioEncodeSeconds(gridSeconds(version), { startSeconds: rates.startSeconds, aacEncodeSecondsPerSecond: config.encoding.encoder.aac_encode_seconds_per_second });
  const plan: ExecutionProjection = { ...common, tool: request.tool, binding, sourceKey, presentationRef: request.presentation_ref, presentations: { source: version },
    versionIds: { source: version.versionId }, chargeTo: miniToolChargeTo(request.tool), model: settings.model.name, route: miniToolRunRoute(keys),
    range, head, tail, seconds, resolution, still, prompt, composite, stageJobs, container,
    credits: containerCredits(container, containerSeconds) + oursOf(modelCredits, keys) };
  return { plan, keyId: keys.media.keyId };
}

/**
 * The lip-sync container layout (execution design §9.3, §10.2, §13.4; frames-split §5.4): the preparation of the used grid
 * frames, the tracking clips' preparation jobs, the composite chunks within the chunk share and the raw disk budget, and
 * the planned seconds of every container job (preparation, tracking preparation, each person's faces, clip and stem, the
 * composite chunks and the stitch).
 * @param version - The selected version.
 * @param timing - The frozen timeline, the used grid frames and the referenced people's count, crop, class and anchor.
 * @param timing.timeline - The timeline.
 * @param timing.usedRange - The used grid frames [0, end).
 * @param timing.usedRange.start - Its start, 0.
 * @param timing.usedRange.end - Its end, a grid frame.
 * @param timing.persons - The referenced people.
 * @param timing.cropSize - The model's crop side.
 * @param timing.containerClass - The lip-sync jobs' container class, whose disk bounds their raw frames.
 * @param timing.anchor - The people analysis's anchor frame, from which the tracking clips are cut (§10.2).
 * @param config - The acceptance snapshot.
 * @returns The layout, its planned seconds and the frozen raw disk budget.
 * @throws {AppError} When one job alone would exceed one chunk share, or a clip's crops its raw disk.
 * @throws {RangeError} When the work or the configuration is out of range, or the anchor lies outside the used frames.
 */
export function lipSyncLayout(version: VideoPresentationVersion,
  timing: { timeline: LipsyncTimeline; usedRange: { start: 0; end: number }; persons: number; cropSize: number; containerClass: string; anchor: number }, config: MiniToolsConfig):
  { layout: LipsyncExecutionLayout; seconds: number; rawDiskBytes: number } {
  const rates = videoEncoderRates(config);
  const share = shareSeconds(config);
  const used = timing.usedRange.end;
  const preroll = prerollOf(version);
  const grid = { fps: version.display.fps, frameCount: version.display.frameCount };
  const prepareWork = estimateVideoJobSeconds(spanWork(version, used), rates) - rates.startSeconds;
  const preparation = rates.startSeconds + prepareWork <= share ? [{ start: 0, end: used }]
    : planVideoEncodeChunks({ frameCount: used, frameSeconds: frameWorkSeconds(version, rates), prerollFrames: preroll, targetSeconds: share - rates.startSeconds });
  const { width, height } = version.display;
  const picture = width * height;
  /**
   * Seconds to decode and convert this many tool-source pixels at its frozen decode key.
   * @param pixels - The pixels.
   * @returns The seconds.
   * @throws {never} Never.
   */
  const decode = (pixels: number): number => pixels * decodePixelSeconds(version, rates);
  const crop = timing.cropSize * timing.cropSize;
  const sources = lipsyncResultSourceFrames(timing.timeline, grid);
  const resultFrames = sources.length;
  const highest = sources.reduce((top, frame) => Math.max(top, frame), 0);
  // A stem and the stitch each encode one AAC track over the result; the stitch copies the composite chunks' packets.
  const audio = estimateAudioEncodeSeconds(timing.timeline.duration, { startSeconds: rates.startSeconds, aacEncodeSecondsPerSecond: config.encoding.encoder.aac_encode_seconds_per_second });
  const faces = rates.startSeconds + used * (decode(picture) + picture / config.encoding.encoder.face_detect_pixels_per_second);
  const clip = rates.startSeconds + (highest + 1) * decode(picture) + resultFrames * (crop / rates.encodePixelsPerSecond);
  const size = config.classes[timing.containerClass];
  if (size === undefined) throw new Error(`Container class ${timing.containerClass} is not configured`);
  const diskBytes = rawDiskBytes(size.disk_gb, config.encoding.raw_disk_share);
  if (lipsyncClipCropBytes(sources, timing.cropSize) > diskBytes) throw new AppError(400, t("server.mini_tool.lipSyncStepTooLong"));
  /**
   * One composite chunk's job seconds: its source window decoded once from the keyframe before it, every person's result
   * and the encode over its result frames.
   * @param window - The chunk's result frames.
   * @returns The seconds, its start included.
   * @throws {RangeError} When the window is empty.
   */
  const chunkSeconds = (window: FrameWindow): number => {
    const span = lipsyncSourceSpan(sources, window);
    return rates.startSeconds + (span.end - span.start + Math.min(preroll, span.start)) * decode(picture)
      + (window.end - window.start) * (decode(timing.persons * crop) + picture / rates.encodePixelsPerSecond);
  };
  const sourceBytes = lipsyncPictureBytes(width, height, presentsTransparent(version));
  let composite: FrameWindow[];
  try {
    composite = lipsyncCompositeChunks({ sources, segments: lipsyncMonotonicSegments(timing.timeline, grid, preroll), seconds: chunkSeconds, shareSeconds: share,
      rawBytes: (span) => (span.end - span.start) * sourceBytes, diskBytes });
  } catch (error) {
    if (error instanceof RangeError) throw new AppError(400, t("server.mini_tool.lipSyncStepTooLong"));
    throw error;
  }
  const compositeSeconds = composite.map(chunkSeconds);
  // §10.2: the anchor is tracked on [a, e) and, when a > 0, on [0, a] reversed; a forward clip other than the preparation
  // itself is prepared in one job, a reversed one in the chunks the frozen reverse buffer holds, then stitched.
  const clips = trackingClips({ start: 0, end: used }, timing.anchor);
  const tracking = { forward: clips.forward === null || clips.forward.start === 0 ? [] : [clips.forward],
    reverse: clips.reverse === null ? [] : clipJobWindows(clips.reverse, "reverse", videoCarrierGeometry(version.display, Number.MAX_SAFE_INTEGER), config.encoding.reverse_buffer_bytes) };
  const trackingJobs = [...tracking.forward, ...tracking.reverse].map((window) => estimateVideoJobSeconds(spanWork(version, window.end - window.start), rates));
  // Every single job fits one share, as every chunk of the preparation does (frames-split §5.4 dispatch row).
  if (Math.max(faces, clip, audio, ...compositeSeconds, ...trackingJobs) > share) throw new AppError(400, t("server.mini_tool.lipSyncStepTooLong"));
  const trackingWork = trackingJobs.reduce((total, seconds) => total + seconds, 0) + (tracking.reverse.length > 1 ? rates.startSeconds : 0);
  const seconds = prepareWork + rates.startSeconds * (preparation.length + (preparation.length > 1 ? 1 : 0)) + trackingWork + timing.persons * (faces + clip + audio)
    + compositeSeconds.reduce((total, chunk) => total + chunk, 0) + audio;
  return { layout: { preparation, persons: timing.persons, composite, tracking }, seconds, rawDiskBytes: diskBytes };
}

/**
 * Admit a lip-sync run (inner#2047): the configured model, the caps, the referenced people, the
 * registered audio durations, the timeline and the used grid frames are checked and frozen. Each of the two models goes
 * out on its own keys, resolved once here: the plan freezes per model the key row and the route those keys give, and the
 * quote is each person's one lip-sync call and one SAM3 call per tracking clip, each only when our keys pay it, plus the
 * standard-4 container work.
 * @param request - The fresh lip-sync request.
 * @param common - The plan facts every tool shares.
 * @returns The plan projection and the key row shown on the task row: the lip-sync model's, else the tracker's.
 * @throws {AppError} When a check refuses the run with its reason, or a model is unavailable on its keys.
 * @throws {ValidationError} When the source, an audio or the tool input is not the registered, selected one.
 * @throws {Error} When ingest, a read or pricing fails.
 */
async function prepareLipSync(request: Extract<MiniToolPlannedRequest, { tool: "video.lip-sync" }>, common: ExecutionCommon): Promise<PreparedExecution> {
  const config = structuredClone(getMiniToolsConfig());
  const { settings, model } = lipSyncModel(request, config.executions["video.lip-sync"]);
  if (request.outputs.length > settings.max_outputs) throw new ValidationError(t("server.mini_tool.tooManyOutputs", { max: settings.max_outputs }));
  const generatorKeys = await modelRunKeys(request.project_id, model.name);
  const trackerKeys = await modelRunKeys(request.project_id, settings.tracking.model);
  const { binding, sourceKey } = await resolveSource(request.draft.source);
  const version = await selectedToolInput(request.presentation_ref.source, binding, sourceKey, config);
  const persons = await lipSyncPeople(request, request.project_id);
  const dialogues = await lipSyncDialogues(request);
  const { timeline, usedRange } = lipSyncTimeline(request, version.display, dialogues, settings, model);
  const generation = await admitModelCall(model.name, { params: {}, durations: { video: [timeline.duration], audio: [timeline.duration] }, sources: ["video", "audio"] }, generatorKeys);
  const anchor = persons[0]!.anchor.frameIndex;
  const { layout, seconds: layoutWork, rawDiskBytes: diskBytes } = lipSyncLayout(version,
    { timeline, usedRange, persons: persons.length, cropSize: model.crop_size, containerClass: settings.container_class, anchor }, config);
  // §10.2, §13.4: each person is tracked on the anchor's forward and reversed clips, one SAM3 call per clip, prompted with
  // `person` from the anchor face box.
  let tracking = 0;
  for (const seconds of trackingClipSeconds(version.display, trackingClips({ start: 0, end: usedRange.end }, anchor))) {
    tracking += await admitModelCall(settings.tracking.model, { params: { video: binding.canonicalURL, apply_mask: false }, prompt: "person",
      durations: { video: [seconds] }, sources: ["video"] }, trackerKeys);
  }
  // The person jobs' starts beside the layout's own: each person's track join (§13.4 stage counts row).
  const seconds = layoutWork + persons.length * config.encoding.encoder.start_seconds;
  const stageJobs = plannedStageJobs(layout);
  // The reversed tracking chunks cover [0, anchor] whatever the outputs are, so their refusal names the anchor (§10.2).
  if (stageJobs.some((stage) => stage.stage === "track_prepare" && stage.jobs > config.encoding.max_parallel_chunks)) {
    throw new AppError(400, t("server.mini_tool.lipSyncAnchorTooLate"));
  }
  assertWithinParallelCap(stageJobs, config);
  const container = { ...runContainer(settings, config), rawDiskBytes: diskBytes };
  const modelKeys: Record<string, MiniToolModelKeys> = {
    [model.name]: { keyId: generatorKeys.media.keyId, route: miniToolRunRoute(generatorKeys) },
    [settings.tracking.model]: { keyId: trackerKeys.media.keyId, route: miniToolRunRoute(trackerKeys) },
  };
  const plan: ExecutionProjection = { ...common, tool: request.tool, binding, sourceKey, presentationRef: request.presentation_ref, presentations: { source: version },
    versionIds: { source: version.versionId }, chargeTo: miniToolChargeTo(request.tool), model: model.name, modelKeys, container, layout, stageJobs,
    timeline, usedRange, dialogues, persons, cropSize: model.crop_size, faceFeather: settings.face_feather, tracking: { model: settings.tracking.model },
    // The face detector profile is frozen here, so a configuration change after admission never changes this run.
    faceProfile: config.analyses.people.profile,
    credits: containerCredits(container, seconds) + persons.length * (oursOf(generation, generatorKeys) + oursOf(tracking, trackerKeys)) };
  return { plan, keyId: generatorKeys.media.keyId ?? trackerKeys.media.keyId };
}

/**
 * Admit a transitions run (execution design §13.5; frames-split §5.4, §7.17): each clip's registered input and selected
 * tool input, the output profile of the two in timeline order, the timeline on the output grid with each clip's in and out
 * on its own grid, the panel's own length bound, the chunks and their stage counts, and the encode and window classes. The
 * quote is the encode work, priced on standard-4, and the overlap window's work with its GL render, priced on the GL class.
 * @param request - The fresh request.
 * @param common - The shared facts.
 * @returns The projection; no model is called, so no key row.
 * @throws {AppError} When the deployment offers no transitions, or a stage exceeds the parallel cap.
 * @throws {ValidationError} When a clip's source, tool input or timing does not fit the request.
 * @throws {Error} When a read fails or the GL class has no render rate.
 */
async function prepareTransitions(request: Extract<MiniToolPlannedRequest, { tool: "video.transitions" }>, common: ExecutionCommon): Promise<PreparedExecution> {
  const config = structuredClone(getMiniToolsConfig());
  const settings = config.executions["video.transitions"];
  if (settings === undefined) throw new AppError(400, t("server.mini_tool.unavailable"));
  if (request.outputs.length > settings.max_outputs) throw new ValidationError(t("server.mini_tool.tooManyOutputs", { max: settings.max_outputs }));
  const foreign = new ValidationError(t("server.mini_tool.foreignSource"));
  const { binding, sourceKey } = await resolveSource(request.draft.source);
  const { clips } = request.draft.params;
  const inputs = await Promise.all(clips.map(async (clip) => {
    const input = request.draft.inputs.find((candidate) => candidate.inputId === clip.inputId);
    const ref = request.presentation_ref[clip.inputId];
    if (input === undefined || ref === undefined) throw foreign;
    // Only the URL names the registered source; the rest of the draft source shape is the host's.
    const resolved = await resolveSource({ ...request.draft.source, canonicalURL: input.url });
    const version = await selectedToolInput(ref, resolved.binding, resolved.sourceKey, config);
    if (clip.out > version.display.frameCount) throw foreign;
    return { inputId: clip.inputId, ...resolved, version };
  }));
  const [first, second] = inputs as [typeof inputs[number], typeof inputs[number]];
  const encode = { crf: config.presentation.crf, preset: config.presentation.preset };
  /**
   * What a clip's selected version gives the output profile: its display size and grid fps, and whether it is transparent.
   * @param version - The clip's selected version.
   * @returns The clip plan.
   * @throws {never} Never.
   */
  const clipPlan = (version: VideoPresentationVersion): { display: { width: number; height: number; fps: VideoPresentationVersion["display"]["fps"] }; alpha: boolean } =>
    ({ display: { width: version.display.width, height: version.display.height, fps: version.display.fps }, alpha: presentsTransparent(version) });
  const profile = transitionOutputProfile(clipPlan(first.version), clipPlan(second.version), { encode });
  const rates = Object.fromEntries(inputs.map((input) => [input.inputId, input.version.display.fps]));
  let timeline: VideoFrameTimeline;
  try {
    timeline = planVideoTimeline(clips, rates);
    // §13.5: the panel's own length bound, checked again with the same function; a junction it would make a Cut does not fit.
    if (fitTransitions(clips, rates).slice(0, -1).some((clip, index) => clip.transition.kind !== clips[index]!.transition.kind)) {
      throw new RangeError("A transition exceeds its duration bounds");
    }
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof z.ZodError)) throw error;
    throw foreign;
  }
  const rateCard = videoEncoderRates(config);
  const outputPixels = profile.width * profile.height;
  const gl = config.classes[settings.window_container_class];
  const renderRate = gl?.render_pixels_per_second;
  if (gl === undefined || settings.window_container_class !== "MiniToolContainerGl" || renderRate === undefined) {
    throw new Error(`Container class ${settings.window_container_class} is not the configured GL class with a render rate`);
  }
  /**
   * Seconds to decode one grid frame of a clip at its display size and its tool source's decode key.
   * @param version - The clip's selected version.
   * @returns The seconds.
   * @throws {never} Never.
   */
  const decodeFrame = (version: VideoPresentationVersion): number => version.display.width * version.display.height * decodePixelSeconds(version, rateCard);
  /**
   * One output frame's work, by the same per-clip cost the quote sums: each clip it shows decoded at that clip's own size
   * and tier, its encode, and a window frame's render.
   * @param frame - The output frame.
   * @param window - Whether it lies in the overlap window.
   * @returns The seconds.
   * @throws {never} Never.
   */
  const frameSeconds = (frame: number, window: boolean): number => timeline.clips.reduce((total, clip, at) =>
    frame >= clip.startFrame && frame < clip.startFrame + clip.frameCount ? total + decodeFrame(inputs[at]!.version) : total, 0)
    + outputPixels / rateCard.encodePixelsPerSecond + (window ? outputPixels / renderRate : 0);
  // §13.8: a window chunk writes both clips' and the rendered raw RGBA picture of each of its frames to the GL class's disk.
  const maxWindowFrames = Math.floor(rawDiskBytes(gl.disk_gb, config.encoding.raw_disk_share) / (3 * outputPixels * 4));
  if (timeline.window !== null && maxWindowFrames === 0) throw new AppError(400, t("server.mini_tool.clipsTooLarge"));
  const layout = planTransitionChunks(timeline, { targetSeconds: shareSeconds(config) - rateCard.startSeconds, frameSeconds, ...(maxWindowFrames > 0 ? { maxWindowFrames } : {}) });
  const stageJobs = plannedStageJobs(layout);
  assertWithinParallelCap(stageJobs, config);
  const container = runContainer(settings, config);
  const windowContainer: MiniToolGlContainerPolicy = { containerClass: "MiniToolContainerGl", precheckSeconds: settings.precheck_seconds, size: gl, prices: config.prices, limits: config.plan_limits };
  /**
   * One chunk's job seconds: each clip's grid frames it shows decoded once, pre-roll included, at that clip's size and tier
   * (the frames the container reads, §13.5), its output frames encoded and, in the window, rendered; its start included.
   * @param chunk - The chunk's output frames.
   * @param window - Whether it is a window chunk.
   * @returns The seconds.
   * @throws {RangeError} When a frame lies outside a clip's grid.
   */
  const chunkSeconds = (chunk: FrameWindow, window: boolean): number => rateCard.startSeconds
    + (chunk.end - chunk.start) * (outputPixels / rateCard.encodePixelsPerSecond + (window ? outputPixels / renderRate : 0))
    + timeline.clips.reduce((total, clip, at) => {
      const low = Math.max(chunk.start, clip.startFrame);
      const high = Math.min(chunk.end, clip.startFrame + clip.frameCount);
      if (high <= low) return total;
      const { version } = inputs[at]!;
      const frames = transitionSourceWindow(version.display, clip, { start: low, end: high }, profile.fps);
      return total + (frames.end - frames.start + Math.min(prerollOf(version), frames.start)) * decodeFrame(version);
    }, 0);
  let encodeSeconds: number;
  let windowSeconds: number;
  try {
    encodeSeconds = layout.encode.reduce((total, chunk) => total + chunkSeconds(chunk, false), 0)
      + estimateAudioEncodeSeconds((timeline.frameCount * profile.fps.denominator) / profile.fps.numerator,
        { startSeconds: rateCard.startSeconds, aacEncodeSecondsPerSecond: config.encoding.encoder.aac_encode_seconds_per_second });
    windowSeconds = layout.window.reduce((total, chunk) => total + chunkSeconds(chunk, true), 0);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw foreign;
  }
  /**
   * One value per clip input, by input id.
   * @param pick - The value of an input.
   * @returns The record.
   * @throws {never} Never.
   */
  const byInput = <T>(pick: (input: typeof first) => T): Record<string, T> => Object.fromEntries(inputs.map((input) => [input.inputId, pick(input)]));
  const plan: ExecutionProjection = { ...common, tool: request.tool, binding, sourceKey, presentationRef: request.presentation_ref,
    presentations: byInput((input) => input.version), versionIds: byInput((input) => input.version.versionId), bindings: byInput((input) => input.binding),
    sourceKeys: byInput((input) => input.sourceKey), layout, stageJobs, profile, model: request.tool, container, windowContainer, chargeTo: miniToolChargeTo(request.tool),
    // The window's jobs run on the GL class and are priced on it; a Cut has no window and runs on standard-4 alone.
    credits: containerCredits(container, encodeSeconds) + (layout.window.length === 0 ? 0 : containerCredits(windowContainer, windowSeconds)) };
  return { plan, keyId: null };
}

/**
 * Verify current registered bytes and receipt, then rederive every exact recipe using shared planners; a model tool
 * resolves its keys first (inner#2048 §12.4), so the quote and the admission freeze the same number.
 * @param request - A fresh complete press snapshot.
 * @returns The immutable server plan before its independent fingerprints, and the key row its model calls go out on.
 * @throws {ValidationError} When source, readiness, receipt or any ordered recipe differs.
 * @throws {Error} When current metadata or bounded compact delivery fails.
 */
async function prepare(request: MiniToolPlannedRequest): Promise<PreparedExecution> {
  const common: ExecutionCommon = { schemaVersion: 1, taskId: request.run_id, projectId: request.project_id, spaceId: request.space_id,
    targetNodeIds: request.outputs.map((output) => output.nodeId), draft: request.draft, analysisRefs: request.analysis_refs, outputs: request.outputs };
  if (request.tool === "video.remove-bg") return prepareRemoval(request, common);
  if (request.tool === "video.erase") return prepareErase(request, common);
  if (request.tool === "video.expand") return prepareExpand(request, common);
  if (request.tool === "video.retake") return prepareRetake(request, common);
  if (request.tool === "video.lip-sync") return prepareLipSync(request, common);
  if (request.tool === "video.transitions") return prepareTransitions(request, common);
  const config = structuredClone(getMiniToolsConfig());
  const maxOutputs = config.executions[request.tool].max_outputs;
  if (request.outputs.length > maxOutputs) throw new ValidationError(t("server.mini_tool.tooManyOutputs", { max: maxOutputs }));
  const { binding, sourceKey } = await resolveSource(request.draft.source);
  const version = await selectedToolInput(request.presentation_ref.source, binding, sourceKey, config);
  // Planned on the selected grid by frame number alone (frames-split §10.7, §10.8).
  const grid = { fps: version.display.fps, frameCount: version.display.frameCount };
  let outputs: MiniToolPlannedRequest["outputs"][number][];
  try {
    outputs = request.tool === "video.extract-frames"
      ? planVideoFrames(grid, request.draft.params).map(({ outputIndex, frameIndex }) => ({ outputIndex, nodeId: request.outputs[outputIndex]?.nodeId ?? "", recipe: { kind: "frame" as const, frameIndex } }))
      : planVideoSplit(grid, request.draft.params.cuts).map(({ outputIndex, start, end }) => ({ outputIndex, nodeId: request.outputs[outputIndex]?.nodeId ?? "", recipe: { kind: "segment" as const, range: { start, end } } }));
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof z.ZodError)) throw error;
    throw new ValidationError(t("server.mini_tool.foreignSource"));
  }
  if (outputs.length > maxOutputs || canonicalMiniToolValue(outputs) !== canonicalMiniToolValue(request.outputs)) throw new ValidationError(t("server.mini_tool.foreignSource"));
  const settings = config.executions[request.tool];
  return { plan: framesPlan(request, common, { binding, sourceKey, version, outputs, settings, config }), keyId: null };
}

/**
 * The frames-shaped plan of extract-frames and split (§5.4): the job layout, its stage counts, the
 * frozen container policy and payer, and the quote (0 for a platform-funded tool, §5.5).
 * @param request - The fresh request.
 * @param common - The plan facts every tool shares.
 * @param input - The bound source, its selected version, the verified outputs, the tool's settings and the snapshot.
 * @param input.binding - The registered source.
 * @param input.sourceKey - Its storage key.
 * @param input.version - The selected version.
 * @param input.outputs - The verified outputs.
 * @param input.settings - The tool's container class and precheck.
 * @param input.settings.container_class - The class.
 * @param input.settings.precheck_seconds - The precheck floor.
 * @param input.config - The acceptance snapshot.
 * @returns The plan projection.
 * @throws {AppError} When a stage exceeds the parallel cap.
 * @throws {RangeError} When the work is out of range.
 */
function framesPlan(request: Extract<MiniToolPlannedRequest, { tool: "video.extract-frames" | "video.split" }>, common: ExecutionCommon,
  input: { binding: MiniToolSourceBinding; sourceKey: string; version: VideoPresentationVersion; outputs: MiniToolPlannedRequest["outputs"][number][];
    settings: { container_class: string; precheck_seconds: number }; config: MiniToolsConfig }): ExecutionProjection {
  const { binding, sourceKey, version, outputs, settings, config } = input;
  const { layout, works } = runLayout(outputs, version, config, request.tool);
  const stageJobs = plannedStageJobs(layout);
  assertWithinParallelCap(stageJobs, config);
  const container = { ...containerPolicy(settings.container_class, settings.precheck_seconds, config),
    startSeconds: config.encoding.encoder.start_seconds,
    // §93 D5-2: the run's encode parameters and the server's per-job retry cap, frozen (§5.4).
    encode: { crf: config.presentation.crf, preset: config.presentation.preset }, chunkRetries: config.encoding.chunk_retries };
  const seconds = layoutSeconds(layout, new Map(outputs.map((output, index) => [output.outputIndex, works[index]!])), container.startSeconds);
  const chargeTo = miniToolChargeTo(request.tool);
  return { ...common, tool: request.tool, binding, sourceKey, presentationRef: request.presentation_ref, presentations: { source: version },
    versionIds: { source: version.versionId }, layout, stageJobs, outputSeconds: works, model: request.tool, container, chargeTo,
    // A platform-funded tool quotes 0 and holds nothing (frames-split §5.5 configuration row).
    credits: chargeTo === "platform" ? 0 : containerCredits(container, seconds) };
}

/**
 * Quote a fresh planned run by the admission's own computation, with no side effect (§97 D26-1): the credits admission would
 * freeze for this body, task minimum included; a body admission refuses is refused the same way.
 * @param body - The fresh press-frozen request.
 * @param userId - The authenticated actor.
 * @returns The credits we hold (only what our keys pay, inner#2048 §12.4) and whether the payer's key pays the model calls.
 * @throws {NotFoundError} When the actor is not a member of the project.
 * @throws {ForbiddenError} When a viewer or commenter asks.
 * @throws {AppError} When admission would refuse the body.
 * @throws {Error} When a read fails.
 */
export async function quoteMiniToolExecution(body: MiniToolPlannedRequest, userId: string): Promise<{ credits: number; ownKey: boolean }> {
  const request = miniToolPlannedRequestSchema.parse(structuredClone(body));
  const role = await projectAuthService.loadProjectRole(userId, request.project_id);
  if (role === null) throw new NotFoundError(t("server.error.not_found"));
  if (!canEditContent(role)) throw new ForbiddenError(t("server.error.forbidden"));
  const { plan, keyId } = await prepare(request);
  return { credits: plan.credits, ownKey: keyId !== null };
}

/**
 * Admit or replay one complete execution through the existing task, hold and queue owners. A run that spends credits
 * holds its estimate in the transaction that claims its task row (inner#1968 design 3.10 U9), so a refusal leaves nothing.
 * @param body - The press-frozen inputs.
 * @param userId - The authenticated initiating actor.
 * @param start - Existing application's row and queue adapter; only a durable winner calls it.
 * @param hold - The application's credit admission, asked inside the claim.
 * @param accessVersion - The original authenticated access epoch.
 * @param admitStorage - The application's storage gate, asked for a run not accepted before and outside the claim, so
 *   that telling the admin outlives the refusal.
 * @returns Original identity and current status.
 * @throws {NotFoundError} When current Project membership is absent.
 * @throws {ForbiddenError} When a viewer or commenter starts work.
 * @throws {ConflictError} When an identity is occupied.
 * @throws {ValidationError} When source, receipt or exact plan is invalid.
 * @throws {Error} When preparation, persistence or startup fails; whatever the storage gate throws.
 */
export async function acceptMiniToolExecution(body: MiniToolPlannedRequest, userId: string, start: (accepted: AcceptedMiniToolExecution) => Promise<"pending" | "failed">,
  hold: MiniToolHold, accessVersion = 0, admitStorage: () => Promise<void> = async () => undefined): Promise<MiniToolExecutionAdmission> {
  const request = miniToolPlannedRequestSchema.parse(structuredClone(body));
  const role = await projectAuthService.loadProjectRole(userId, request.project_id);
  if (role === null) throw new NotFoundError(t("server.error.not_found"));
  if (!canEditContent(role)) throw new ForbiddenError(t("server.error.forbidden"));
  const fingerprint = await hashMiniToolValue(request);
  const previous = await taskRepo.getMiniToolExecutionTask(request.run_id);
  if (previous !== null) return replay(previous, request, userId, fingerprint);
  if (request.tool === "video.retake") retakePrompt(request.draft.params.prompt);
  const prepared = await prepare(request);
  await admitStorage();
  const claim = await withActorAdmission(userId, async (tx, identity) => {
    await generationAdmissionRepo.assertOpen(tx);
    return claimPrepared(prepared, request, userId, fingerprint, tx, hold, identity.accessVersion);
  }, accessVersion);
  if (!claim.inserted) {
    const winner = await taskRepo.getMiniToolExecutionTask(request.run_id);
    if (winner === null) throw new ConflictError(t("server.idempotency.mismatch"));
    return replay(winner, request, userId, fingerprint);
  }
  await start(claim.accepted);
  const current = await taskRepo.getMiniToolExecutionTask(request.run_id);
  if (current === null) throw new Error("Accepted execution task disappeared");
  return { taskId: current.id, status: statusSchema.parse(current.status) };
}

/**
 * Fingerprint and claim a fully verified plan, initializing its public output slots atomically.
 * @param prepared - Complete server-owned executable facts and the key row its model calls go out on, recorded on the task.
 * @param request - The run's identity.
 * @param userId - The new execution's actor.
 * @param fingerprint - Complete request fingerprint.
 * @param tx - The admission transaction; the run's execution pin and its credit hold are written in it (§7.15).
 * @param hold - The application's credit admission; its refusal rolls the claim back (inner#1968 design 3.10 U9).
 * @param accessVersion - The original authenticated access epoch.
 * @returns The frozen plan and whether its task UUID was claimed.
 * @throws {Error} When hashing, task or pin persistence fails, or the hold is refused.
 */
async function claimPrepared(prepared: PreparedExecution, request: MiniToolPlannedRequest, userId: string, fingerprint: string, tx: DbTx,
  hold: MiniToolHold, accessVersion: number): Promise<{ accepted: AcceptedMiniToolExecution; inserted: boolean }> {
  const { plan, keyId } = prepared;
  const accepted = { ...plan, requestFingerprint: fingerprint, planFingerprint: await hashMiniToolValue(plan) } as AcceptedMiniToolExecution;
  const inserted = await taskRepo.claimMiniToolExecutionTask({ id: request.run_id, userId, admittedAccessVersion: accessVersion, projectId: request.project_id, spaceId: request.space_id,
    taskType: miniToolTaskType(request.tool), model: accepted.model, params: { miniToolExecution: accepted }, keyId,
    result: { miniToolExecution: { schemaVersion: 1, runId: accepted.taskId, status: "pending", planFingerprint: accepted.planFingerprint,
      resultVersion: 0, sourceBindings: [accepted.binding], outputs: accepted.outputs.map((output) => ({ ...output, result: null })), usage: [], billingState: "idle", error: null } },
  }, tx);
  // Every input's edit file stays alive until the run ends (§7.15 execution row, §7.19): a transition pins both clips.
  if (inserted) {
    const inputs = accepted.tool === "video.transitions"
      ? Object.entries(accepted.presentationRef).map(([inputId, ref]) => ({ toolInputId: ref.toolInputId, version: accepted.presentations[inputId]! }))
      : [{ toolInputId: accepted.presentationRef.source.toolInputId, version: accepted.presentations.source }];
    for (const { toolInputId, version } of inputs) {
      await presentationPinService.acquire({ holderKind: "execution", holderId: accepted.taskId, toolInputId, objectKeys: toolSourceObjects(version) }, tx);
    }
    if (accepted.credits !== 0) await hold(accepted.taskId, accepted.credits, tx);
  }
  return { accepted, inserted };
}
