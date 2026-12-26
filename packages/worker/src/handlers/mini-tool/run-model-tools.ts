// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The remove-background, erase, expand and lip-sync runners on the frozen plan and the frame grid (inner#1306 execution
 * design §10.4, §10.5, §11; inner#2048 §12.3, §12.4; inner#2047 §13.4, §13.6; frames-split §7.19). Each pickup walks the tool's steps on the run's container and
 * model steps, reading every job and ticket already opened before it opens any: a walk that would open new work is walked
 * again with `open` true only when nothing failed. Nothing is registered while the run runs: the erase and expand `stitch`
 * reports and the removal's pulled output are staged, and `registerReportedOutputs` registers them past the commit point.
 * The first final failure fails the run with the §12.3 mapping.
 *
 * - remove-background: prepare (`prep`, or `prep` chunks and a stitch) → generate, whose link an ft_ instance pulls into the
 *   output its grant opened before the send;
 * - erase: prepare and mask → generate → composite chunks → stitch;
 * - segment retake: the stills beside the span → generate → composite chunks → stitch;
 * - expand, window by window: window, window mask and (from the second window) condition → generate; then composite chunks →
 *   stitch.
 * - lip-sync: the used frames' preparation and the shared tracking clips; then each person on its own, its SAM3 tracks →
 *   track join → faces → clip and stem → generate; then composite chunks → stitch with every person's stem summed. Each of
 *   the two models goes out on its own frozen key row and route, never the task row's.
 */
import { z } from "zod";
import { getStorageAdapter } from "@breatic/core";
import { ingestReportService, openContainerOutputs, upstreamStepRepo, type AcceptedMiniToolExecution, type MiniToolModelRoute } from "@breatic/domain";
import { modelReadWorkKeyFor, type MiniToolPlanExact, type MiniToolPlanRecipe, type MiniToolPlanTarget } from "@breatic/shared";
import { lipsyncResultFrameCount, miniToolById, sam3PromptParams, trackingClips, videoContainerJobId, type VideoToolDraftById } from "@breatic/shared/mini-tools";
import { planReportingEnd, type Unopened } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { advanceAttempts, advanceChunks, advanceClip, advanceStaged, keyedStep, type ContainerStep, type StepEnded } from "@worker/handlers/mini-tool/container-steps.js";
import { advanceGenerate, type GenerateStep, type ModelStepEnded, type ModelStepRun } from "@worker/handlers/mini-tool/model-steps.js";
import { videoToolFailure, type VideoModelTool, type VideoToolFailure } from "@worker/handlers/mini-tool/run-failure.js";
import type { VideoToolPickup } from "@worker/handlers/mini-tool/run-video-tool.js";
import { noteSideEffects } from "@worker/handlers/side-effects.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import {
  audioRefOf, chunkInputId, chunkRefsOf, frameTarget, gridOf, modelInputTarget, segmentTarget, stitchOf, toolInputOf, windowOf, type FrameWindow,
} from "@worker/handlers/video-presentation-recipes.js";

type ModelTool = Extract<AcceptedMiniToolExecution, { tool: VideoModelTool }>;
type Removal = Extract<ModelTool, { tool: "video.remove-bg" }>;
type Erase = Extract<ModelTool, { tool: "video.erase" }>;
type Expand = Extract<ModelTool, { tool: "video.expand" }>;
type LipSync = Extract<ModelTool, { tool: "video.lip-sync" }>;
type Retake = Extract<ModelTool, { tool: "video.retake" }>;
/** Why a walk stopped before its end: it would open new work, or a step still runs until a moment. */
type Halt = { halt: "unopened" } | { halt: "waiting"; resumeAt: number };
/** How one walk of a pickup ended. */
type Walked = Halt | { halt: "reported" } | { halt: "failed"; error: VideoToolFailure };

/** A step that failed for good: it ends the walk where it is, so nothing after it opens for a run that has failed. */
class StepFailed extends Error {
  /**
   * Record the run's failure.
   * @param failure - The failure.
   */
  constructor(readonly failure: VideoToolFailure) {
    super(failure.message);
    this.name = "StepFailed";
  }
}

/** The input ids the recipes bind their objects under, fixed so a rebuilt request is the same request. */
const RLE = "00000000-0000-4000-8002-000000000000";
const RESULT = "00000000-0000-4000-8004-000000000000";
const PREVIOUS = "00000000-0000-4000-8004-000000000000";
const [HEAD_STILL, TAIL_STILL] = ["00000000-0000-4000-8010-000000000000", "00000000-0000-4000-8010-000000000001"];
/**
 * An expand window's background input id.
 * @param k - The window.
 * @returns A UUID.
 * @throws {never} Never.
 */
const backgroundOf = (k: number): string => `00000000-0000-4000-8008-${String(k).padStart(12, "0")}`;
// The VACE parameters measured in the §8 probe and fixed by execution design §10.5 model row.
const VACE_FIXED = { task: "inpainting", num_inference_steps: 30, guidance_scale: 5, flow_shift: 16, context_scale: 1 } as const;
/** Where a removal's output grant and its pulled report are kept on its generate step. */
const OUTPUT_GRANT = "removeBgOutput";
const OUTPUT_REPORT = "removeBgReport";
const grantSchema = z.looseObject({ storageKey: z.string().min(1), contentType: z.string().min(1) });
const reportSchema = z.looseObject({ storageKey: z.string().min(1), sha256: z.string().min(1), sizeBytes: z.number().int().nonnegative(), contentType: z.string().min(1) });

/**
 * A container step's failed line: its reason as it is, mapped once the walk stops at it.
 * @param reason - Why the job failed for good.
 * @returns The line.
 * @throws {never} Never.
 */
function failed(reason: string): StepEnded {
  return { failed: reason };
}

/**
 * End the walk at a step that failed for good.
 * @param tool - The run's tool.
 * @param step - The step.
 * @param ended - How it failed.
 * @param ended.failed - Its reason.
 * @param ended.expired - Whether it expired.
 * @param person - The lip-sync person the step is about, by detection number.
 * @throws {StepFailed} Always.
 */
function failedAt(tool: VideoModelTool, step: string, ended: { failed: string; expired?: true }, person?: number): never {
  throw new StepFailed(videoToolFailure(tool, step, { reason: ended.expired === true ? "expired" : ended.failed }, undefined, person));
}

/**
 * What one step advance leaves the walk: its value, or why the walk stops at it (new work it may not open, or a job or
 * call still running).
 * @param advance - The step's advance.
 * @param read - Its value from how it ended.
 * @returns The value, or the halt.
 * @throws {StepFailed} When the step failed for good.
 * @throws {AccountKeyFailure} When a model step's key row is gone before its send or recovery.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
async function walked<T extends object, V>(advance: () => Promise<T | Unopened>, read: (ended: T) => V): Promise<V | Halt> {
  try {
    const ended = await advance();
    return "unopened" in ended ? { halt: "unopened" } : read(ended);
  } catch (error) {
    if (error instanceof StillRunning) return { halt: "waiting", resumeAt: error.resumeAt };
    throw error;
  }
}

/**
 * A container step's output, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param step - The step's name in the run's failure.
 * @param advance - Its advance.
 * @param person - The lip-sync person the step is about, by detection number.
 * @returns The output key, or the halt.
 * @throws {StepFailed} When the step failed for good.
 * @throws {Error} When persistence or the job boundary fails.
 */
function container(tool: VideoModelTool, step: string, advance: () => Promise<StepEnded | Unopened>, person?: number): Promise<string | Halt> {
  return walked(advance, (ended) => ("key" in ended ? ended.key : failedAt(tool, step, ended, person)));
}

/**
 * A chunk list's outputs, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param step - The step's name in the run's failure.
 * @param advance - Its advance.
 * @returns The output keys in order, or the halt.
 * @throws {StepFailed} When the step failed for good.
 * @throws {Error} When persistence or the job boundary fails.
 */
function chunked(tool: VideoModelTool, step: string, advance: () => ReturnType<typeof advanceChunks>): Promise<string[] | Halt> {
  return walked(advance, (ended) => ("keys" in ended ? ended.keys : failedAt(tool, step, ended)));
}

/**
 * A model step's object, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param advance - Its advance.
 * @param step - The step's name in the run's failure.
 * @returns The object key, or the halt.
 * @throws {StepFailed} When the step failed for good, with its stored task row code (§12.3).
 * @throws {AccountKeyFailure} When the run's key row is gone before the step's send or recovery.
 * @throws {Error} When the run threw before ending (the queue retries it) or persistence fails.
 */
function generated(tool: VideoModelTool, advance: () => Promise<ModelStepEnded | Unopened>, step = "generate"): Promise<string | Halt> {
  return walked(advance, (ended) => {
    if ("key" in ended) return ended.key;
    if (ended.expired === true) return failedAt(tool, step, { failed: "expired", expired: true });
    throw new StepFailed({ code: "mini_tool_failed", message: ended.message, step });
  });
}

/**
 * The staged output, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param advance - The stitch's advance.
 * @returns Whether it was reported, or the halt.
 * @throws {StepFailed} When the step failed for good.
 * @throws {Error} When persistence or grants fail.
 */
function stitched(tool: VideoModelTool, advance: () => ReturnType<typeof advanceStaged>): Promise<Walked> {
  return walked(advance, (ended): Walked => ("reported" in ended ? { halt: "reported" } : failedAt(tool, "stitch", ended)));
}

/**
 * The halt of steps advanced side by side: work left unopened first, then the earliest wait.
 * @param values - Each step's value or halt.
 * @returns The halt, or null when every step gave its value.
 * @throws {never} Never.
 */
function haltOf(...values: unknown[]): Halt | null {
  const halts = values.filter((value): value is Halt => typeof value === "object" && value !== null && "halt" in value);
  const waits = halts.filter((halt): halt is Extract<Halt, { halt: "waiting" }> => halt.halt === "waiting");
  const earliest = waits.sort((a, b) => a.resumeAt - b.resumeAt)[0];
  return halts.find((halt) => halt.halt === "unopened") ?? earliest ?? null;
}

/**
 * The name prefix of a tool's one output, as its spec declares it.
 * @param tool - The run's tool.
 * @returns The prefix.
 * @throws {Error} When the spec declares no output.
 */
function outputPrefix(tool: VideoModelTool): string {
  const output = miniToolById(tool)?.outputs?.[0];
  if (output === undefined) throw new Error(`${tool} declares no output`);
  return output.namePrefix;
}

/**
 * Chunk outputs bound as a stitch's inputs, in order.
 * @param keys - The chunks' object keys.
 * @returns The bound inputs.
 * @throws {never} Never.
 */
function chunkInputs(keys: readonly string[]): { inputId: string; storageKey: string }[] {
  return keys.map((storageKey, chunk) => ({ inputId: chunkInputId(chunk), storageKey }));
}

/**
 * The staged stitch of an erase, expand or segment retake: its composite chunks joined into the run's one output under the tool's prefix.
 * @param plan - The erase, expand or retake.
 * @param run - Its run.
 * @param input - Its tool source.
 * @param output - The output target.
 * @param chunks - The composite chunks' keys, which the stitch retires.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns Whether it was reported, or the halt.
 * @throws {StepFailed} When the step failed for good.
 * @throws {Error} When persistence or grants fail.
 */
function stitchComposite(plan: Erase | Expand | Retake, run: ModelStepRun, input: ReturnType<typeof toolInputOf>, output: MiniToolPlanTarget & { format?: "mp4-h264" | "webm-vp9" },
  chunks: string[], userId: string, deadlineAt: number, open: boolean): Promise<Walked> {
  return stitched(plan.tool, () => advanceStaged(run, { stepKey: "stitch", namePrefix: outputPrefix(plan.tool), container: output.format === "webm-vp9" ? "webm" : "mp4",
    retire: chunks, build: () => Promise.resolve({ recipe: stitchOf(input, plan.composite, output, true), inputs: [...input.inputs, ...chunkInputs(chunks)] }) },
  userId, deadlineAt, open));
}

/**
 * The run its model and container steps read.
 * @param execution - The frozen run.
 * @param keyId - The payer's key row its model calls go out on.
 * @param container - The container policy its steps run on.
 * @param container.containerClass - The class.
 * @param container.limits - The output limits.
 * @param container.chunkRetries - The frozen retries.
 * @returns The run.
 * @throws {never} Never.
 */
function runOf(execution: ModelTool, keyId: string | null, container: ModelStepRun["container"]): ModelStepRun {
  return { taskId: execution.taskId, projectId: execution.projectId, sourceKey: execution.sourceKey, tool: execution.tool,
    log: execution.tool.slice("video.".length).replace("-", "_"), keyId, container };
}

/** What a model-input preparation reads: the frozen version, its chunk windows and encode, and whether it keeps the audio. */
interface Preparation { version: ModelTool["presentations"]["source"]; chunks: readonly FrameWindow[]; encode: { crf: number; preset: MiniToolPlanTarget["preset"] }; audio: boolean }

/**
 * The model-input preparation of a removal or a lip-sync run (frames-split §5.3 model-input row, §5.4 job identities): one
 * `prepare_model_input` job over the frozen grid window, or `chunk_encode` jobs and a `stitch` that retires them.
 * @param run - The run.
 * @param preparation - The frozen version, chunks, encode and whether the original's audio is kept.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns The prepared object's key, or the halt.
 * @throws {Error} When persistence or the job boundary fails.
 */
async function prepareModelInput(run: ModelStepRun, preparation: Preparation, deadlineAt: number, open: boolean): Promise<string | Halt> {
  const { taskId, sourceKey } = run;
  const tool = run.tool as VideoModelTool;
  const { version, chunks, audio } = preparation;
  const input = toolInputOf(version, sourceKey);
  const target = modelInputTarget(version, preparation.encode);
  /**
   * One preparation job under its §5.4 ids.
   * @param jobId - Its job id per attempt.
   * @param recipe - Its recipe.
   * @param bound - The inputs it binds besides the tool source (a stitch's chunks).
   * @param retire - The chunks it consumes.
   * @returns The step.
   * @throws {never} Never.
   */
  const unit = (jobId: (attempt: number) => string, recipe: MiniToolPlanRecipe, bound: { inputId: string; storageKey: string }[] = [], retire: string[] = []): ContainerStep => ({
    contentType: "video/mp4", jobId, outputKey: (id) => modelReadWorkKeyFor(sourceKey, id, "video/mp4"), failed, retire,
    build: () => Promise.resolve({ recipe, inputs: [...(audio ? input.inputs : input.inputs.slice(0, 1)), ...bound] }) });
  if (chunks.length === 1) {
    return container(tool, "prepare", () => advanceAttempts(run, unit((attempt) => videoContainerJobId({ kind: "prep", taskId, input: 0, attempt }),
      { kind: "prepare_model_input", ...windowOf(input, chunks[0]!, target), ...(audio ? audioRefOf(input) : { audio: false }) }), deadlineAt, open));
  }
  const keys = await chunked(tool, "prepare", () => advanceChunks(run, chunks.map((window, chunk) => unit((attempt) => videoContainerJobId({ kind: "prep-chunk", taskId, input: 0, chunk, attempt }),
    { kind: "chunk_encode", ...windowOf(input, window, target) })), deadlineAt, open));
  if (!Array.isArray(keys)) return keys;
  return container(tool, "prepare", () => advanceAttempts(run, unit((attempt) => videoContainerJobId({ kind: "prep-stitch", taskId, input: 0, attempt }),
    stitchOf(input, chunks, target, audio), chunkInputs(keys), keys), deadlineAt, open));
}

/**
 * The removal's generate step as it is stored.
 * @param taskId - The run.
 * @param stepId - The step.
 * @returns The step.
 * @throws {Error} When the step is gone.
 */
async function generateStepOf(taskId: string, stepId: string): Promise<upstreamStepRepo.UpstreamStep> {
  const step = (await upstreamStepRepo.listSteps(taskId)).find((candidate) => candidate.id === stepId);
  if (step === undefined) throw new Error("A removal lost its generate step");
  return step;
}

/**
 * One walk of a removal: its model input prepared, then its one model call, whose link an ft_ instance pulls into the
 * output its grant opened before the send; the pull loop stages the Worker's report on the step, never registering it here
 * (§12.4), and a report `ingestReportRefusal` refuses ends the run with its reason.
 * @param plan - The removal.
 * @param keyId - The payer's key row.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns How the walk ended.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
async function walkRemoval(plan: Removal, keyId: string | null, userId: string, deadlineAt: number, open: boolean): Promise<Walked> {
  const run = runOf(plan, keyId, { containerClass: plan.preparation.containerClass, limits: plan.preparation.limits, chunkRetries: plan.preparation.chunkRetries });
  const { preparation } = plan;
  const prepared = await prepareModelInput(run, { version: plan.presentations.source, chunks: preparation.chunks, encode: preparation.encode, audio: true }, deadlineAt, open);
  if (typeof prepared !== "string") return prepared;
  const storage = await getStorageAdapter();
  const step: GenerateStep = {
    model: plan.model, itemIndex: 0, stepKey: "generate:0", contentType: "video/webm", route: plan.route,
    input: () => Promise.resolve({ prompt: "", params: { ...plan.body, video: storage.publicUrl(prepared) } }),
    // The output's grant is opened before the call goes out, so the pulled bytes land on a key this run was granted; it lasts
    // until the plan's reporting end, the end of the ft_ that pulls the returned link into it.
    beforeSend: async (stepId) => {
      if ((await generateStepOf(plan.taskId, stepId)).output[OUTPUT_GRANT] !== undefined) return;
      const [grant] = await openContainerOutputs({ projectId: plan.projectId, actingUserId: userId, taskId: plan.taskId, deadlineAt: planReportingEnd(deadlineAt),
        outputs: [{ modality: "video", namePrefix: outputPrefix(plan.tool), container: "webm" }] });
      if (grant === undefined) throw new Error("The removal output requires its upload grant");
      await upstreamStepRepo.recordInline(stepId, { [OUTPUT_GRANT]: grant }, 0);
    },
    // The pull loop stages the ft_'s report on the step (`removeBgReport`); the commit point registers it.
    stagedInto: async (stepId) => grantSchema.parse((await generateStepOf(plan.taskId, stepId)).output[OUTPUT_GRANT]),
  };
  const output = await generated(plan.tool, () => advanceGenerate(run, step, userId, deadlineAt, open));
  return typeof output === "string" ? { halt: "reported" } : output;
}

/**
 * One walk of an erase (execution design §10.4).
 * @param plan - The erase.
 * @param keyId - The payer's key row.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns How the walk ended.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
async function walkErase(plan: Erase, keyId: string | null, userId: string, deadlineAt: number, open: boolean): Promise<Walked> {
  const run = runOf(plan, keyId, plan.container);
  const tool = plan.tool;
  // Every recipe reads the frozen version's grid frames from its tool source (§7.16).
  const version = plan.presentations.source;
  const input = toolInputOf(version, plan.sourceKey);
  const source = input.inputs.slice(0, 1);
  const target = modelInputTarget(version, plan.container.encode);
  const range = { startFrame: plan.range.start, frameCount: plan.range.end - plan.range.start };
  const prepared = await container(tool, "prepare", () => advanceAttempts(run, keyedStep(run, "prepare", { contentType: "video/mp4", failed,
    build: () => Promise.resolve({ recipe: { kind: "prepare_model_input", ...windowOf(input, plan.range, target), audio: false, model: plan.grid }, inputs: source }) }), deadlineAt, open));
  const mask = await container(tool, "mask", () => advanceAttempts(run, keyedStep(run, "mask", { contentType: "video/mp4", failed,
    build: () => Promise.resolve({ recipe: { kind: "bria_mask", inputId: RLE, fps: version.display.fps, range, model: plan.grid, target: { width: target.width, height: target.height } },
      inputs: [{ inputId: RLE, storageKey: plan.tracking.rleKey }] }) }), deadlineAt, open));
  const before = haltOf(prepared, mask);
  if (before !== null) return before;
  const storage = await getStorageAdapter();
  const result = await generated(tool, () => advanceGenerate(run, { route: plan.route, model: plan.model, itemIndex: 0, stepKey: "generate:0", contentType: "video/mp4",
    rejection: plan.asyncRejection,
    input: () => Promise.resolve({ prompt: "", params: { video: storage.publicUrl(prepared as string), mask_video: storage.publicUrl(mask as string), copy_audio: false } }) },
  userId, deadlineAt, open));
  if (typeof result !== "string") return result;
  const output = segmentTarget(version, plan.container.encode);
  const chunks = await chunked(tool, "composite", () => advanceChunks(run, plan.composite.map((window, k) => keyedStep(run, `composite:${k}`, { contentType: "video/mp4", failed,
    build: () => Promise.resolve({ recipe: { kind: "model_composite", mode: "erase", ...windowOf(input, window, { ...output, format: undefined }),
      result: RESULT, rle: RLE, range, model: plan.grid, matte: plan.matte, rleSize: { width: target.width, height: target.height } },
    inputs: [...source, { inputId: RESULT, storageKey: result }, { inputId: RLE, storageKey: plan.tracking.rleKey }] }) })), deadlineAt, open));
  if (!Array.isArray(chunks)) return chunks;
  return stitchComposite(plan, run, input, output, chunks, userId, deadlineAt, open);
}

/**
 * One walk of a segment retake (inner#2262 design §4.1): the stills beside the span, the model's clip between them, the
 * composite chunks that lay it over the span, and the stitch with the original's audio.
 * @param plan - The retake.
 * @param keyId - The payer's key row.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns How the walk ended.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
async function walkRetake(plan: Retake, keyId: string | null, userId: string, deadlineAt: number, open: boolean): Promise<Walked> {
  const run = runOf(plan, keyId, plan.container);
  const tool = plan.tool;
  const version = plan.presentations.source;
  const input = toolInputOf(version, plan.sourceKey);
  const source = input.inputs.slice(0, 1);
  // 8-bit and within the area the model takes (design §4.3); the source is opaque, so no alpha.
  const target = { ...frameTarget(version), ...plan.still, pngBitDepth: 8 as const, alpha: "none" as const };
  /**
   * One still's step.
   * @param stepKey - Its key, and its name in the run's failure.
   * @param frameIndex - The grid frame it shows.
   * @returns Its object's key, or the halt.
   * @throws {Error} When persistence or the job boundary fails.
   */
  const still = (stepKey: string, frameIndex: number): Promise<string | Halt> => container(tool, stepKey, () => advanceAttempts(run, keyedStep(run, stepKey, { contentType: "image/png", failed,
    build: () => Promise.resolve({ recipe: { kind: "frame", inputId: input.inputId, grid: input.grid, source: input.source, frameIndex, target }, inputs: source }) }), deadlineAt, open));
  // One after the other, as erase advances its preparation and mask: each step is claimed on the task row in turn.
  const head = await still("head", plan.head);
  const tail = plan.tail === null ? null : await still("tail", plan.tail);
  const before = haltOf(head, tail);
  if (before !== null) return before;
  const stills = { head: head as string, tail: tail as string | null };
  const storage = await getStorageAdapter();
  const result = await generated(tool, () => advanceGenerate(run, { route: plan.route, model: plan.model, itemIndex: 0, stepKey: "generate:0", contentType: "video/mp4",
    input: () => Promise.resolve({ prompt: plan.prompt, params: { duration: plan.seconds, resolution: plan.resolution, generate_audio: false, image: storage.publicUrl(stills.head),
      ...(stills.tail === null ? {} : { end_image: storage.publicUrl(stills.tail) }) } }) },
  userId, deadlineAt, open));
  if (typeof result !== "string") return result;
  const output = segmentTarget(version, plan.container.encode);
  const range = { startFrame: plan.range.start, frameCount: plan.range.end - plan.range.start };
  const ends = { head: { inputId: HEAD_STILL, frameIndex: plan.head }, ...(plan.tail === null ? {} : { tail: { inputId: TAIL_STILL, frameIndex: plan.tail } }) };
  const bound = [...source, { inputId: RESULT, storageKey: result }, { inputId: HEAD_STILL, storageKey: stills.head },
    ...(stills.tail === null ? [] : [{ inputId: TAIL_STILL, storageKey: stills.tail }])];
  const chunks = await chunked(tool, "composite", () => advanceChunks(run, plan.composite.map((window, k) => keyedStep(run, `composite:${k}`, { contentType: "video/mp4", failed,
    build: () => Promise.resolve({ recipe: { kind: "model_composite", mode: "retake", ...windowOf(input, window, { ...output, format: undefined }), result: RESULT, range, ...ends },
      inputs: bound }) })), deadlineAt, open));
  if (!Array.isArray(chunks)) return chunks;
  return stitchComposite(plan, run, input, output, chunks, userId, deadlineAt, open);
}

/**
 * a − b for exact times.
 * @param a - The later.
 * @param b - The earlier.
 * @returns The difference.
 * @throws {never} Never.
 */
function minus(a: MiniToolPlanExact, b: MiniToolPlanExact): MiniToolPlanExact {
  return { numerator: a.numerator * b.denominator - b.numerator * a.denominator, denominator: a.denominator * b.denominator };
}

/**
 * The sign of an exact time minus a grid frame boundary.
 * @param time - The time.
 * @param frame - The grid frame boundary.
 * @param fps - The grid rate.
 * @returns Negative before it, 0 on it, positive after it.
 * @throws {never} Never.
 */
function againstFrame(time: MiniToolPlanExact, frame: number, fps: MiniToolPlanExact): number {
  const difference = BigInt(time.numerator) * BigInt(fps.numerator) - BigInt(frame) * BigInt(fps.denominator) * BigInt(time.denominator);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

/**
 * The grid frames a window's span shows (execution design §10.5): from the frame covering its start to the last frame
 * starting before its end, at least one, inside [0, frameCount).
 * @param span - The span in presentation seconds.
 * @param span.start - Its start.
 * @param span.end - Its end.
 * @param fps - The grid rate.
 * @param frameCount - The grid's frames.
 * @returns The frame window.
 * @throws {never} Never.
 */
function spanFrames(span: { start: MiniToolPlanExact; end: MiniToolPlanExact }, fps: MiniToolPlanExact, frameCount: number): FrameWindow {
  /**
   * The grid frame count at a time, floor or ceiling.
   * @param time - The time.
   * @param up - Whether to round up.
   * @returns The frame boundary.
   * @throws {never} Never.
   */
  const frames = (time: MiniToolPlanExact, up: boolean): number => {
    const n = BigInt(time.numerator) * BigInt(fps.numerator);
    const d = BigInt(time.denominator) * BigInt(fps.denominator);
    return Number(up ? (n + d - 1n) / d : n / d);
  };
  const start = Math.min(frameCount - 1, Math.max(0, frames(span.start, false)));
  const last = Math.min(frameCount - 1, frames(span.end, true) - 1);
  return { start, end: Math.max(start, last) + 1 };
}

/**
 * One walk of an expand (execution design §10.5): window by window, each window's input, mask and (from the second) the
 * previous result's frame at its start, then its VACE call; then the composite chunks and the stitch.
 * @param plan - The expand.
 * @param keyId - The payer's key row.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns How the walk ended.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
async function walkExpand(plan: Expand, keyId: string | null, userId: string, deadlineAt: number, open: boolean): Promise<Walked> {
  const run = runOf(plan, keyId, plan.container);
  const tool = plan.tool;
  const version = plan.presentations.source;
  const { display } = version;
  const input = toolInputOf(version, plan.sourceKey);
  const source = input.inputs.slice(0, 1);
  const encoded = segmentTarget(version, plan.container.encode);
  const storage = await getStorageAdapter();
  const results: string[] = [];
  for (const [k, window] of plan.windows.entries()) {
    const frames = spanFrames(window.span, display.fps, display.frameCount);
    const model = { fps: plan.modelFps, frameCount: plan.modelFps * window.duration };
    const layer: MiniToolPlanTarget = { ...encoded, width: plan.sourceRoi.width, height: plan.sourceRoi.height, displayRect: null, format: undefined };
    const windowInput = await container(tool, "window", () => advanceAttempts(run, keyedStep(run, `window:${k}`, { contentType: "video/mp4", failed,
      build: () => Promise.resolve({ recipe: { kind: "model_window", ...windowOf(input, frames, layer), model, frame: plan.frame, sourceRoi: plan.sourceRoi,
        fill: [127, 127, 127], span: window.span }, inputs: source }) }), deadlineAt, open));
    const windowMask = await container(tool, "window_mask", () => advanceAttempts(run, keyedStep(run, `window_mask:${k}`, { contentType: "video/mp4", failed,
      build: () => Promise.resolve({ recipe: { kind: "model_window_mask", model, frame: plan.frame, sourceRoi: plan.sourceRoi, span: window.span }, inputs: [] }) }), deadlineAt, open));
    const previous = plan.windows[k - 1];
    const condition = previous === undefined ? undefined : await container(tool, "condition", () => advanceAttempts(run, keyedStep(run, `condition:${k}`, { contentType: "image/png", failed,
      build: () => Promise.resolve({ recipe: { kind: "frame_at", inputId: PREVIOUS, time: minus(window.span.start, previous.span.start), target: plan.frame },
        inputs: [{ inputId: PREVIOUS, storageKey: results[k - 1]! }] }) }), deadlineAt, open));
    const halt = haltOf(windowInput, windowMask, condition);
    if (halt !== null) return halt;
    const result = await generated(tool, () => advanceGenerate(run, { route: plan.route, model: plan.model, itemIndex: k, stepKey: `generate:${k}`, contentType: "video/mp4",
      input: () => Promise.resolve({ prompt: plan.prompt, params: { video: storage.publicUrl(windowInput as string), mask_video: storage.publicUrl(windowMask as string),
        ...VACE_FIXED, size: plan.size, duration: window.duration, seed: plan.seed, ...(condition === undefined ? {} : { image: storage.publicUrl(condition as string) }) } }) },
    userId, deadlineAt, open));
    if (typeof result !== "string") return result;
    results.push(result);
  }
  const output: MiniToolPlanTarget & { format?: "mp4-h264" | "webm-vp9" } = { ...encoded, width: plan.layout.width, height: plan.layout.height,
    displayRect: { x: plan.layout.sourceX, y: plan.layout.sourceY, width: display.width, height: display.height } };
  const chunks = await chunked(tool, "composite", () => advanceChunks(run, plan.composite.map((chunk, c) => {
    // The windows whose span overlaps the chunk's grid time [start / fps, end / fps).
    const shown = plan.windows.flatMap((window, k) => (againstFrame(window.span.start, chunk.end, display.fps) < 0 && againstFrame(window.span.end, chunk.start, display.fps) > 0 ? [k] : []));
    return keyedStep(run, `composite:${c}`, { contentType: "video/mp4", failed,
      build: () => Promise.resolve({ recipe: { kind: "model_composite" as const, mode: "expand" as const, ...windowOf(input, chunk, { ...output, format: undefined }),
        backgrounds: shown.map((k) => ({ inputId: backgroundOf(k), window: plan.windows[k]!.span, crop: plan.targetRoi })) },
      inputs: [...source, ...shown.map((k) => ({ inputId: backgroundOf(k), storageKey: results[k]! }))] }) });
  }), deadlineAt, open));
  if (!Array.isArray(chunks)) return chunks;
  return stitchComposite(plan, run, input, output, chunks, userId, deadlineAt, open);
}

/**
 * A fixed lip-sync input id for a role and an index, so a rebuilt request is the same request.
 * @param role - The role.
 * @param index - The person, row or track side.
 * @returns A UUID.
 * @throws {never} Never.
 */
const lipSyncInput = (role: number, index: number): string => `00000000-0000-4000-80${String(role).padStart(2, "0")}-${String(index).padStart(12, "0")}`;
const TRACK = 2;
const FACES = 3;
const PERSON_RESULT = 4;
const ROW = 5;
const STEM = 6;
const TRACK_REV = 7;
const PREPARED = lipSyncInput(9, 0);

/** Dialogue starts are placed on a microsecond grid: finer than one audio sample, and always a safe-integer fraction. */
const START_DENOMINATOR = 1_000_000;

/**
 * A dialogue row's start as an exact time on the microsecond grid; a float such as 0.30000000000000004 lands on 0.3.
 * @param seconds - The row's non-negative start.
 * @returns The exact time.
 * @throws {never} Never.
 */
const startOf = (seconds: number): MiniToolPlanExact => ({ numerator: Math.round(seconds * START_DENOMINATOR), denominator: START_DENOMINATOR });

/** What one person of a lip-sync run left the composite: its result, faces table and joined track; and its stem. */
interface PersonObjects { result: string; faces: string; track: string; stem: string }

/**
 * One walk of a lip-sync run (execution design §9, §10.2, §13.4). The used frames' preparation and the shared tracking clips
 * (`prepare:fwd`, the anchor onwards unless it is frame 0, whose clip is the preparation itself; `prepare:rev`, the frames up
 * to the anchor reversed) run for every person; only once all of them ended does any SAM3 track open (§12.4 waiting row).
 * Each person then goes on by itself, so one person's failure is read even while another's work is unopened: its tracks
 * (item 2p forward, 2p + 1 reversed), their join, its faces, its clip and stem, and its generation (item p). The composite
 * waits for every person; the stitch sums every stem. Each model's calls go out on that model's frozen key row and route.
 * @param plan - The lip-sync run.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns How the walk ended.
 * @throws {AccountKeyFailure} When a model's key row is gone before a step's send or recovery.
 * @throws {Error} When the plan freezes no key for a model, or persistence, grants or the job boundary fail.
 */
async function walkLipSync(plan: LipSync, userId: string, deadlineAt: number, open: boolean): Promise<Walked> {
  const tool = plan.tool;
  /**
   * The run a model's steps go out on: its own frozen key row and route (§13.4), never the task row's key.
   * @param model - The catalog model.
   * @returns The run and the route.
   * @throws {Error} When the plan froze no key for the model.
   */
  const onKeys = (model: string): { run: ModelStepRun; route: MiniToolModelRoute } => {
    const frozen = plan.modelKeys[model];
    if (frozen === undefined) throw new Error(`The lip-sync plan froze no key for ${model}`);
    return { run: runOf(plan, frozen.keyId, plan.container), route: frozen.route };
  };
  const run = runOf(plan, null, plan.container);
  const tracker = onKeys(plan.tracking.model);
  const lipsync = onKeys(plan.model);
  const version = plan.presentations.source;
  const input = toolInputOf(version, plan.sourceKey);
  const source = input.inputs.slice(0, 1);
  const target = modelInputTarget(version, plan.container.encode);
  // A stem is as long as the person video: the result's frames on the source grid, exactly (§13.4).
  const { fps } = version.display;
  const stemDuration: MiniToolPlanExact = { numerator: lipsyncResultFrameCount(plan.timeline, version.display) * fps.denominator, denominator: fps.numerator };
  const clips = trackingClips({ start: 0, end: plan.usedRange.end }, plan.persons[0]!.anchor.frameIndex);
  // The model reads the stems, so the preparation carries no audio.
  const prepared = await prepareModelInput(run, { version, chunks: plan.layout.preparation, encode: plan.container.encode, audio: false }, deadlineAt, open);
  /**
   * A shared tracking clip's prepared video in the jobs the plan froze; the forward clip from frame 0 is the preparation.
   * @param order - The clip.
   * @returns Its key, the halt, or null when the run tracks no such clip.
   * @throws {Error} When the plan froze no windows for the clip, or persistence or the job boundary fails.
   */
  const clipOf = async (order: "forward" | "reverse"): Promise<string | Halt | null> => {
    const clip = clips[order];
    if (clip === null) return null;
    if (order === "forward" && clip.start === 0) return prepared;
    const windows = plan.layout.tracking[order];
    if (windows.length === 0) throw new Error(`The lip-sync plan froze no ${order} tracking clip`);
    return container(tool, "prepare", () => advanceClip(run, { stepKey: order === "forward" ? "prepare:fwd" : "prepare:rev", windows, order, input, target, failed }, deadlineAt, open));
  };
  const shared = { forward: await clipOf("forward"), reverse: await clipOf("reverse") };
  const before = haltOf(prepared, shared.forward, shared.reverse);
  if (before !== null) return before;
  const preparedKey = prepared as string;
  const sides = ([["forward", shared.forward, TRACK], ["reverse", shared.reverse, TRACK_REV]] as const).flatMap(([order, key, role], side) =>
    (key === null ? [] : [{ order, clip: key as string, role, side, suffix: order === "forward" ? "fwd" : "rev", frameCount: clips[order]!.end - clips[order]!.start }]));
  const storage = await getStorageAdapter();
  const draft = plan.draft as VideoToolDraftById["video.lip-sync"];
  /**
   * One person's steps, as far as they go.
   * @param p - The person's place in the plan.
   * @returns Its objects, or why it stopped.
   * @throws {Error} When persistence, grants or the job boundary fail.
   */
  const person = async (p: number): Promise<PersonObjects | Halt> => {
    const { personId, detectionNumber, anchorFaceBox } = plan.persons[p]!;
    const tracks: (string | Halt)[] = [];
    for (const side of sides) {
      // The person's anchor face box in the clip's pixels on its frame 0, the anchor (§10.2); the RLE is read, so no mask.
      tracks.push(await generated(tool, () => advanceGenerate(tracker.run, { route: tracker.route, model: plan.tracking.model, itemIndex: p * 2 + side.side,
        stepKey: `track:${side.suffix}:${p}`, contentType: "text/plain", failure: { step: "track", person: detectionNumber },
        input: () => Promise.resolve({ prompt: "person", params: { video: storage.publicUrl(side.clip), apply_mask: false,
          ...sam3PromptParams({ box: anchorFaceBox, points: [] }, target) } }) }, userId, deadlineAt, open), "track"));
    }
    const trackHalt = haltOf(...tracks);
    if (trackHalt !== null) return trackHalt;
    const track = await container(tool, "join", () => advanceAttempts(run, keyedStep(run, `track_join:${p}`, { contentType: "text/plain", failed,
      build: () => Promise.resolve({ recipe: { kind: "rle_join", inputs: sides.map((side) => ({ inputId: lipSyncInput(side.role, 0), order: side.order, frameCount: side.frameCount })),
        width: target.width, height: target.height }, inputs: sides.map((side, at) => ({ inputId: lipSyncInput(side.role, 0), storageKey: tracks[at] as string })) }) }), deadlineAt, open), detectionNumber);
    if (typeof track !== "string") return track;
    const faces = await container(tool, "faces", () => advanceAttempts(run, keyedStep(run, `faces:${p}`, { contentType: "text/plain", failed,
      // The detector profile admission froze, never today's configuration.
      build: () => Promise.resolve({ recipe: { kind: "lipsync_faces", inputId: PREPARED, track: lipSyncInput(TRACK, 0), profile: plan.faceProfile },
        inputs: [{ inputId: PREPARED, storageKey: preparedKey }, { inputId: lipSyncInput(TRACK, 0), storageKey: track }] }) }), deadlineAt, open), detectionNumber);
    if (typeof faces !== "string") return faces;
    const clip = await container(tool, "clip", () => advanceAttempts(run, keyedStep(run, `clip:${p}`, { contentType: "video/mp4", failed,
      build: () => Promise.resolve({ recipe: { kind: "lipsync_clip", inputId: PREPARED, faces: lipSyncInput(FACES, 0), track: lipSyncInput(TRACK, 0), cropSize: plan.cropSize,
        timeline: plan.timeline, grid: gridOf(version), encode: plan.container.encode },
      inputs: [{ inputId: PREPARED, storageKey: preparedKey }, { inputId: lipSyncInput(FACES, 0), storageKey: faces }, { inputId: lipSyncInput(TRACK, 0), storageKey: track }] }) }), deadlineAt, open), detectionNumber);
    const stem = await container(tool, "stem", () => advanceAttempts(run, keyedStep(run, `stem:${p}`, { contentType: "audio/mp4", failed, build: () => {
      // Each of the person's rows from its registered audio, placed at its start over the result (§9.2).
      const rows = plan.dialogues.filter((row) => row.personId === personId).map((row, at) => {
        const url = draft.inputs.find((candidate) => candidate.inputId === row.audioInputId)?.url;
        const storageKey = url === undefined ? null : storage.keyFromUrl(url);
        if (storageKey === null) throw new Error(`The lip-sync row ${row.dialogueId} has no stored audio`);
        return { inputId: lipSyncInput(ROW, at), storageKey, startTime: startOf(row.startTime) };
      });
      return Promise.resolve({ recipe: { kind: "lipsync_stem", rows: rows.map(({ inputId, startTime }) => ({ inputId, startTime })), duration: stemDuration },
        inputs: rows.map(({ inputId, storageKey }) => ({ inputId, storageKey })) });
    } }), deadlineAt, open), detectionNumber);
    const media = haltOf(clip, stem);
    if (media !== null) return media;
    const result = await generated(tool, () => advanceGenerate(lipsync.run, { route: lipsync.route, model: plan.model, itemIndex: p, stepKey: `generate:${p}`, contentType: "video/mp4",
      failure: { step: "generate", person: detectionNumber },
      input: () => Promise.resolve({ prompt: "", params: { video: storage.publicUrl(clip as string), audio: storage.publicUrl(stem as string) } }) }, userId, deadlineAt, open));
    if (typeof result !== "string") return result;
    return { result, faces, track, stem: stem as string };
  };
  const people: (PersonObjects | Halt)[] = [];
  // In the plan's order, its people's detection order, so of several failures the smallest detection number is told.
  for (const p of plan.persons.keys()) people.push(await person(p));
  const halt = haltOf(...people);
  if (halt !== null) return halt;
  const objects = people as PersonObjects[];
  // A transparent original's chunks are VP9 WebM with alpha, as its stitch is (§7.17 lipsync_composite row).
  const output = segmentTarget(version, plan.container.encode);
  const contentType = output.format === "webm-vp9" ? "video/webm" : "video/mp4";
  const roles = [{ role: "result", id: PERSON_RESULT }, { role: "faces", id: FACES }, { role: "track", id: TRACK }] as const;
  const chunks = await chunked(tool, "composite", () => advanceChunks(run, plan.layout.composite.map((window, k) => keyedStep(run, `composite:${k}`, { contentType, failed,
    // The chunk's frames are result frames; the container maps each through the timeline to the grid frame it shows.
    build: () => Promise.resolve({ recipe: { kind: "lipsync_composite", ...windowOf(input, window, output), timeline: plan.timeline,
      persons: objects.map((_person, at) => ({ result: lipSyncInput(PERSON_RESULT, at), faces: lipSyncInput(FACES, at), track: lipSyncInput(TRACK, at), cropSize: plan.cropSize })),
      prepared: { width: target.width, height: target.height, displayRect: target.displayRect }, rawDiskBytes: plan.container.rawDiskBytes, feather: plan.faceFeather },
    inputs: [...source, ...objects.flatMap((objectsOf, at) => roles.map(({ role, id }) => ({ inputId: lipSyncInput(id, at), storageKey: objectsOf[role] })))] }) })), deadlineAt, open));
  if (!Array.isArray(chunks)) return chunks;
  return stitched(tool, () => advanceStaged(run, { stepKey: "stitch", namePrefix: outputPrefix(tool), container: output.format === "webm-vp9" ? "webm" : "mp4", retire: chunks,
    // Every person's stem summed over the result replaces the original's audio (§9.2).
    build: () => Promise.resolve({ recipe: { kind: "stitch", inputId: input.inputId, grid: input.grid, target: output, chunks: chunkRefsOf(plan.layout.composite),
      audio: { kind: "mix", inputs: objects.map((_person, at) => lipSyncInput(STEM, at)) } },
    inputs: [...source, ...chunkInputs(chunks), ...objects.map((objectsOf, at) => ({ inputId: lipSyncInput(STEM, at), storageKey: objectsOf.stem }))] }) },
  userId, deadlineAt, open));
}

/**
 * One pickup of a remove-background, erase, expand, segment retake or lip-sync run: walked once reading only what is opened, then, when that walk would
 * open new work and nothing failed, walked again opening it (frames-split §7.19).
 * @param execution - The frozen run.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param keyId - The payer's key row the run's model calls go out on; null on our keys. A lip-sync run reads each model's own
 *   frozen key row instead.
 * @returns The output's outcome, if it settled, and whether a step still runs.
 * @throws {AccountKeyFailure} When the run's key row is gone before a model step's send or recovery.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
export async function runMiniToolModelTool(execution: ModelTool, userId: string, deadlineAt: number, keyId: string | null): Promise<VideoToolPickup> {
  /**
   * One walk of the run's tool, to its end or to the first step that failed for good.
   * @param open - Whether new work may start.
   * @returns How it ended.
   * @throws {Error} When persistence, grants or the job boundary fail.
   */
  const walk = async (open: boolean): Promise<Walked> => {
    try {
      switch (execution.tool) {
        case "video.remove-bg": return await walkRemoval(execution, keyId, userId, deadlineAt, open);
        case "video.erase": return await walkErase(execution, keyId, userId, deadlineAt, open);
        case "video.expand": return await walkExpand(execution, keyId, userId, deadlineAt, open);
        case "video.retake": return await walkRetake(execution, keyId, userId, deadlineAt, open);
        // A lip-sync run's two models each go out on their own frozen key row; the task row's key is shown only (§13.4).
        case "video.lip-sync": return await walkLipSync(execution, userId, deadlineAt, open);
      }
    } catch (error) {
      if (error instanceof StepFailed) return { halt: "failed", error: error.failure };
      throw error;
    }
  };
  let ended = await walk(false);
  if (ended.halt === "unopened") ended = await walk(true);
  const pickup: VideoToolPickup = { results: new Map(), waiting: false };
  if (ended.halt === "failed") pickup.results.set(0, { status: "failed", error: { ...ended.error } });
  else if (ended.halt === "reported") pickup.results.set(0, { status: "reported" });
  else {
    pickup.waiting = true;
    if (ended.halt === "waiting") pickup.resumeAt = ended.resumeAt;
  }
  return pickup;
}

/**
 * Register a removal's staged output past its commit point (frames-split §7.19): the report the ingest Worker gave on the
 * pulled bytes, registered through `applyIngestReport` against the grant it was pulled into, its presentation deadline
 * counted from this registration. A registration is cached on the step, so registering again reads it back.
 * @param execution - The removal.
 * @param deadlineAt - The presentation deadline.
 * @returns The registered asset's id.
 * @throws {Error} When the run staged no output, or its registration is refused or unavailable.
 */
export async function registerRemovalOutput(execution: Removal, deadlineAt: number): Promise<string> {
  const step = (await upstreamStepRepo.listSteps(execution.taskId)).find((candidate) => candidate.kind === "generate");
  if (step === undefined || step.output[OUTPUT_REPORT] === undefined) throw new Error("A reported removal has no staged output");
  const cached = step.output["miniToolAsset:0"];
  if (cached !== undefined) return z.uuid().parse(cached);
  const report = reportSchema.parse(step.output[OUTPUT_REPORT]);
  const outcome = await ingestReportService.applyIngestReport({ ...(report as z.infer<typeof reportSchema> & Record<string, unknown>), outcome: "completed" },
    { presentation: { deadlineAt } });
  noteSideEffects(outcome, { taskId: execution.taskId, stepId: step.id, key: report.storageKey });
  if (outcome.status !== "registered" && outcome.status !== "already_registered") throw new Error(`Removal output registration failed: ${outcome.status}`);
  const assetId = z.uuid().parse(outcome.assetId);
  await upstreamStepRepo.recordInline(step.id, { "miniToolAsset:0": assetId }, 0);
  return assetId;
}
