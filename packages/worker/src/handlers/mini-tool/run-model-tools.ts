// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The remove-background, erase and expand runners on the frozen plan and the frame grid (inner#1306 execution design §10.4,
 * §10.5, §11; inner#2048 §12.3, §12.4; frames-split §7.19). Each pickup walks the tool's steps on the run's container and
 * model steps, reading every job and ticket already opened before it opens any: a walk that would open new work is walked
 * again with `open` true only when nothing failed. Nothing is registered while the run runs: the erase and expand `stitch`
 * reports and the removal's pulled output are staged, and `registerReportedOutputs` registers them past the commit point.
 * The first final failure fails the run with the §12.3 mapping.
 *
 * - remove-background: prepare (`prep`, or `prep` chunks and a stitch) → generate, whose link is pulled into the output its
 *   grant opened before the send;
 * - erase: prepare and mask → generate → composite chunks → stitch;
 * - expand, window by window: window, window mask and (from the second window) condition → generate; then composite chunks →
 *   stitch.
 */
import { z } from "zod";
import { getStorageAdapter, logger } from "@breatic/core";
import { backendUploadService, ingestReportService, openContainerOutputs, upstreamStepRepo, type AcceptedMiniToolExecution } from "@breatic/domain";
import { modelReadWorkKeyFor, type MiniToolPlanExact, type MiniToolPlanRecipe, type MiniToolPlanTarget } from "@breatic/shared";
import { miniToolById, videoContainerJobId } from "@breatic/shared/mini-tools";
import { planReadUntil, type Unopened } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { advanceAttempts, advanceChunks, advanceStaged, keyedStep, type ContainerStep, type StepEnded } from "@worker/handlers/mini-tool/container-steps.js";
import { advanceGenerate, recordLanded, recordUnlanded, type GenerateStep, type ModelStepEnded, type ModelStepRun } from "@worker/handlers/mini-tool/model-steps.js";
import { videoToolFailure, type VideoModelTool, type VideoToolFailure } from "@worker/handlers/mini-tool/run-failure.js";
import type { VideoToolPickup } from "@worker/handlers/mini-tool/run-video-tool.js";
import { noteSideEffects } from "@worker/handlers/side-effects.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import {
  audioRefOf, chunkInputId, modelInputTarget, segmentTarget, stitchOf, toolInputOf, windowOf, type FrameWindow,
} from "@worker/handlers/video-presentation-recipes.js";

type ModelTool = Extract<AcceptedMiniToolExecution, { tool: VideoModelTool }>;
type Removal = Extract<ModelTool, { tool: "video.remove-bg" }>;
type Erase = Extract<ModelTool, { tool: "video.erase" }>;
type Expand = Extract<ModelTool, { tool: "video.expand" }>;
/** Why a walk stopped before its end: it would open new work, a step still runs, or the run failed. */
type Halt = { halt: "unopened" } | { halt: "waiting" } | { halt: "failed"; error: VideoToolFailure };
/** How one walk of a pickup ended. */
type Walked = Halt | { halt: "reported" };

/** The input ids the recipes bind their objects under, fixed so a rebuilt request is the same request. */
const RLE = "00000000-0000-4000-8002-000000000000";
const RESULT = "00000000-0000-4000-8004-000000000000";
const PREVIOUS = "00000000-0000-4000-8004-000000000000";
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
 * The failure halt of a step.
 * @param tool - The run's tool.
 * @param step - The step.
 * @param ended - How it failed.
 * @param ended.failed - Its reason.
 * @param ended.expired - Whether it expired.
 * @returns The halt.
 * @throws {never} Never.
 */
function failedAt(tool: VideoModelTool, step: string, ended: { failed: string; expired?: true }): Halt {
  return { halt: "failed", error: videoToolFailure(tool, step, { reason: ended.expired === true ? "expired" : ended.failed }) };
}

/**
 * What one step advance leaves the walk: its value, or why the walk stops at it (new work it may not open, a job or call
 * still running, or the run's failure).
 * @param advance - The step's advance.
 * @param read - Its value, or its failure halt, from how it ended.
 * @returns The value, or the halt.
 * @throws {AccountKeyFailure} When a model step's key row is gone before its send or recovery.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
async function walked<T extends object, V>(advance: () => Promise<T | Unopened>, read: (ended: T) => V | Halt): Promise<V | Halt> {
  try {
    const ended = await advance();
    return "unopened" in ended ? { halt: "unopened" } : read(ended);
  } catch (error) {
    if (error instanceof StillRunning) return { halt: "waiting" };
    throw error;
  }
}

/**
 * A container step's output, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param step - The step's name in the run's failure.
 * @param advance - Its advance.
 * @returns The output key, or the halt.
 * @throws {Error} When persistence or the job boundary fails.
 */
function container(tool: VideoModelTool, step: string, advance: () => Promise<StepEnded | Unopened>): Promise<string | Halt> {
  return walked(advance, (ended) => ("key" in ended ? ended.key : failedAt(tool, step, ended)));
}

/**
 * A chunk list's outputs, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param step - The step's name in the run's failure.
 * @param advance - Its advance.
 * @returns The output keys in order, or the halt.
 * @throws {Error} When persistence or the job boundary fails.
 */
function chunked(tool: VideoModelTool, step: string, advance: () => ReturnType<typeof advanceChunks>): Promise<string[] | Halt> {
  return walked(advance, (ended) => ("keys" in ended ? ended.keys : failedAt(tool, step, ended)));
}

/**
 * A model step's object, or why the walk stops at it: its stored task row code when it failed (§12.3).
 * @param tool - The run's tool.
 * @param advance - Its advance.
 * @returns The object key, or the halt.
 * @throws {AccountKeyFailure} When the run's key row is gone before the step's send or recovery.
 * @throws {Error} When the run threw before ending (the queue retries it) or persistence fails.
 */
function generated(tool: VideoModelTool, advance: () => Promise<ModelStepEnded | Unopened>): Promise<string | Halt> {
  return walked(advance, (ended) => {
    if ("key" in ended) return ended.key;
    if (ended.expired === true) return failedAt(tool, "generate", { failed: "expired", expired: true });
    return { halt: "failed", error: { code: "mini_tool_failed", message: ended.message, step: "generate" } };
  });
}

/**
 * The staged output, or why the walk stops at it.
 * @param tool - The run's tool.
 * @param advance - The stitch's advance.
 * @returns Whether it was reported, or the halt.
 * @throws {Error} When persistence or grants fail.
 */
function stitched(tool: VideoModelTool, advance: () => ReturnType<typeof advanceStaged>): Promise<Walked> {
  return walked(advance, (ended): Walked => ("reported" in ended ? { halt: "reported" } : failedAt(tool, "stitch", ended)));
}

/**
 * The first halt of steps advanced side by side: a failure first, then work left unopened, then a wait.
 * @param values - Each step's value or halt.
 * @returns The halt, or null when every step gave its value.
 * @throws {never} Never.
 */
function haltOf(...values: unknown[]): Halt | null {
  const halts = values.filter((value): value is Halt => typeof value === "object" && value !== null && "halt" in value);
  return halts.find((halt) => halt.halt === "failed") ?? halts.find((halt) => halt.halt === "unopened") ?? halts[0] ?? null;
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
 * The staged stitch of an erase or expand: its composite chunks joined into the run's one output under the tool's prefix.
 * @param plan - The erase or expand.
 * @param run - Its run.
 * @param input - Its tool source.
 * @param output - The output target.
 * @param chunks - The composite chunks' keys, which the stitch retires.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns Whether it was reported, or the halt.
 * @throws {Error} When persistence or grants fail.
 */
function stitchComposite(plan: Erase | Expand, run: ModelStepRun, input: ReturnType<typeof toolInputOf>, output: MiniToolPlanTarget & { format?: "mp4-h264" | "webm-vp9" },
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

/**
 * The model-input preparation of a removal (frames-split §5.3 model-input row, §5.4 job identities): one `prepare_model_input`
 * job over the frozen grid window, or `chunk_encode` jobs and a `stitch` that retires them.
 * @param plan - The removal.
 * @param run - Its run.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns The prepared object's key, or the halt.
 * @throws {Error} When persistence or the job boundary fails.
 */
async function prepareModelInput(plan: Removal, run: ModelStepRun, deadlineAt: number, open: boolean): Promise<string | Halt> {
  const { taskId, preparation } = plan;
  const version = plan.presentations.source;
  const input = toolInputOf(version, plan.sourceKey);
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
    contentType: "video/mp4", jobId, outputKey: (id) => modelReadWorkKeyFor(plan.sourceKey, id, "video/mp4"), failed, retire,
    build: () => Promise.resolve({ recipe, inputs: [...input.inputs, ...bound] }) });
  const chunks = preparation.chunks;
  if (chunks.length === 1) {
    return container(plan.tool, "prepare", () => advanceAttempts(run, unit((attempt) => videoContainerJobId({ kind: "prep", taskId, input: 0, attempt }),
      { kind: "prepare_model_input", ...windowOf(input, chunks[0]!, target), ...audioRefOf(input) }), deadlineAt, open));
  }
  const keys = await chunked(plan.tool, "prepare", () => advanceChunks(run, chunks.map((window, chunk) => unit((attempt) => videoContainerJobId({ kind: "prep-chunk", taskId, input: 0, chunk, attempt }),
    { kind: "chunk_encode", ...windowOf(input, window, target) })), deadlineAt, open));
  if (!Array.isArray(keys)) return keys;
  return container(plan.tool, "prepare", () => advanceAttempts(run, unit((attempt) => videoContainerJobId({ kind: "prep-stitch", taskId, input: 0, attempt }),
    stitchOf(input, chunks, target, true), chunkInputs(keys), keys), deadlineAt, open));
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
 * One walk of a removal: its model input prepared, then its one model call, whose link the ingest Worker pulls into the
 * output its grant opened before the send; the Worker's report is staged on the step, never registered here (§12.4), and a
 * report `ingestReportRefusal` refuses ends the run with its reason.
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
  const prepared = await prepareModelInput(plan, run, deadlineAt, open);
  if (typeof prepared !== "string") return prepared;
  const storage = await getStorageAdapter();
  const step: GenerateStep = {
    model: plan.model, itemIndex: 0, stepKey: "generate:0", contentType: "video/webm", route: plan.route,
    input: () => Promise.resolve({ prompt: "", params: { ...plan.body, video: storage.publicUrl(prepared) } }),
    // The output's grant is opened before the call goes out, so the pulled bytes land on a key this run was granted; it lasts
    // as long as the pull of the returned link may (`land`).
    beforeSend: async (stepId) => {
      if ((await generateStepOf(plan.taskId, stepId)).output[OUTPUT_GRANT] !== undefined) return;
      const [grant] = await openContainerOutputs({ projectId: plan.projectId, actingUserId: userId, taskId: plan.taskId, deadlineAt: planReadUntil(deadlineAt),
        outputs: [{ modality: "video", namePrefix: outputPrefix(plan.tool), container: "webm" }] });
      if (grant === undefined) throw new Error("The removal output requires its upload grant");
      await upstreamStepRepo.recordInline(stepId, { [OUTPUT_GRANT]: grant }, 0);
    },
    // The returned link is a finished answer: pulling it starts no new upstream work, so the pull is bounded by the plan's read
    // end, as the erase and expand steps pull theirs (`pullDerived` in model-steps.ts).
    land: async (link, stepId) => {
      const grant = grantSchema.parse((await generateStepOf(plan.taskId, stepId)).output[OUTPUT_GRANT]);
      let measured: Awaited<ReturnType<typeof backendUploadService.transferUrlToGrant>>;
      try {
        measured = await backendUploadService.transferUrlToGrant(link, { storageKey: grant.storageKey, contentType: grant.contentType, projectId: plan.projectId,
          actingUserId: userId, deadlineAt: planReadUntil(deadlineAt) });
      } catch (error) {
        logger.error({ err: error, ctx: { taskId: plan.taskId, stepId } }, "mini_tool_remove_bg_output_fetch_failed");
        return recordUnlanded(run, step, stepId, grant.storageKey, link, { code: "failed", message: "tool_failed" }, false);
      }
      // A written output refused for its size is the run's final failure, never pulled again (frames-split §7.19).
      const refused = ingestReportService.ingestReportRefusal(measured.sizeBytes);
      if (refused !== null) return recordUnlanded(run, step, stepId, grant.storageKey, link, { code: refused, message: refused }, false);
      await upstreamStepRepo.recordInline(stepId, { [OUTPUT_REPORT]: { ...measured, storageKey: grant.storageKey } }, 0);
      return recordLanded(run, step, stepId, grant.storageKey, link, false);
    },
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
 * One pickup of a remove-background, erase or expand run: walked once reading only what is opened, then, when that walk would
 * open new work and nothing failed, walked again opening it (frames-split §7.19).
 * @param execution - The frozen run.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @param keyId - The payer's key row the run's model calls go out on; null on our keys.
 * @returns The output's outcome, if it settled, and whether a step still runs.
 * @throws {AccountKeyFailure} When the run's key row is gone before a model step's send or recovery.
 * @throws {Error} When persistence, grants or the job boundary fail.
 */
export async function runMiniToolModelTool(execution: ModelTool, userId: string, deadlineAt: number, keyId: string | null): Promise<VideoToolPickup> {
  /**
   * One walk of the run's tool.
   * @param open - Whether new work may start.
   * @returns How it ended.
   * @throws {Error} When persistence, grants or the job boundary fail.
   */
  const walk = (open: boolean): Promise<Walked> => (execution.tool === "video.remove-bg" ? walkRemoval(execution, keyId, userId, deadlineAt, open)
    : execution.tool === "video.erase" ? walkErase(execution, keyId, userId, deadlineAt, open) : walkExpand(execution, keyId, userId, deadlineAt, open));
  let ended = await walk(false);
  if (ended.halt === "unopened") ended = await walk(true);
  const pickup: VideoToolPickup = { results: new Map(), waiting: false };
  if (ended.halt === "failed") pickup.results.set(0, { status: "failed", error: { ...ended.error } });
  else if (ended.halt === "reported") pickup.results.set(0, { status: "reported" });
  else pickup.waiting = true;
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
