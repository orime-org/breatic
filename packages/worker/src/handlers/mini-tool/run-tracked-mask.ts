// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tracked mask analysis (inner#1306 execution design §10.2, §10.3; inner#2048 §12.3, §12.4): the tracker takes its prompt
 * on frame 0 only, so the range [s, e) is tracked from the anchor a on the forward clip [a, e) and, when a > s, on [s, a]
 * played backwards. Each clip is prepared on standard-4 (`prepare:fwd`, `prepare:rev`), tracked by SAM3 (`track:fwd`,
 * `track:rev`) with the selection on its frame 0, and the two RLEs are joined (`rle_join`) into the one registered `rle`
 * artifact. Each pickup reads every job and ticket already opened before it opens any, as `runMiniToolVideoTool` does, so
 * after the first final failure nothing new opens; the analysis then ends with `TrackedMaskFailed`.
 */
import { getMiniToolsConfig, getStorageAdapter } from "@breatic/core";
import { markTold, upstreamStepRepo, type miniToolAnalysisService } from "@breatic/domain";
import { DeadlinePassed } from "@breatic/shared";
import {
  clipJobWindows, hashMiniToolValue, miniToolAnalysisRecordSchema, miniToolAnalysisResultSchema, sam3PromptParams, trackingClips,
  type MiniToolAnalysisResult,
} from "@breatic/shared/mini-tools";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";
import { advanceClip, storedRequest } from "@worker/handlers/mini-tool/container-steps.js";
import { advanceGenerate, TrackedMaskFailed, trackedCodeOf, trackedMaskFailure, type ModelStepRun, type TrackedMaskFailure } from "@worker/handlers/mini-tool/model-steps.js";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { advanceAnalysisJob } from "@worker/handlers/mini-tool/run-container-analysis.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { modelInputTarget, toolInputOf } from "@worker/handlers/video-presentation-recipes.js";

type Execution = miniToolAnalysisService.MiniToolAnalysisExecution;
type TrackedMaskResult = Extract<MiniToolAnalysisResult, { kind: "tracked_mask" }>;

/** The input ids the join binds the tracks under, fixed so a rebuilt request is the same request. */
const TRACKS = { forward: "00000000-0000-4000-8002-000000000000", reverse: "00000000-0000-4000-8007-000000000000" } as const;

/**
 * Advance one accepted tracked mask analysis through its steps.
 * @param execution - The SQL-owned accepted analysis.
 * @param deadlineAt - The task deadline.
 * @returns The complete result.
 * @throws {TrackedMaskFailed} When a step failed for good.
 * @throws {DeadlinePassed} When a step expired: its next attempt was due after the deadline, or ingest ended it there.
 * @throws {StillRunning} While a step runs.
 * @throws {AccountKeyFailure} When the payer's key row was replaced or deleted before a SAM3 call.
 * @throws {Error} When the frozen inputs are not a tracked mask or hold no route, or persistence or IO fails.
 */
export async function runMiniToolTrackedMaskAnalysis(execution: Execution, deadlineAt: number): Promise<TrackedMaskResult> {
  const record = miniToolAnalysisRecordSchema.parse(execution.record);
  const input = record.analysisInput;
  if (input.kind !== "tracked_mask") throw new Error("A tracked mask analysis requires its tracked mask input");
  const { context, params } = execution;
  const config = getMiniToolsConfig();
  // The range and the anchor are grid frames of the frozen version, read from its tool source (§7.16).
  const version = params.analysis.presentations.source;
  const tool = toolInputOf(version, params.sourceKey);
  const clips = trackingClips(input.range, input.anchor.frameIndex);
  const target = modelInputTarget(version, { crf: config.presentation.crf, preset: config.presentation.preset });
  const run: ModelStepRun = { taskId: context.taskId, projectId: context.projectId, sourceKey: params.sourceKey, log: "tracked_mask", tool: "tracked_mask",
    keyId: context.keyId ?? null,
    container: { containerClass: config.analyses.tracked_mask.preparation.container_class, limits: config.plan_limits, chunkRetries: config.encoding.chunk_retries } };
  // Its SAM3 calls take the route admission froze (inner#2048 §12.4): the payer's chosen upstream on the payer's key, else the
  // measured upstream as it was when the user pressed.
  const route = params.analysis.route;
  if (route === undefined) throw new Error("A tracked mask analysis requires its frozen route");
  const storage = await getStorageAdapter();
  const prompts = sam3PromptParams(input.region, target);
  const sides = [...(clips.forward === null ? [] : [{ order: "forward" as const, clip: clips.forward, suffix: "fwd", itemIndex: 0 }]),
    ...(clips.reverse === null ? [] : [{ order: "reverse" as const, clip: clips.reverse, suffix: "rev", itemIndex: 1 }])];

  const prepared = new Map<number, string>();
  const tracks = new Map<number, string>();
  let failure: TrackedMaskFailure | null = null;
  // The earliest moment a running step asked to be read again: a SAM3 call's next question at the upstream, or the final
  // check an ingest-side wait sleeps to; completion messages wake the analysis earlier.
  let resumeAt: number | null = null;
  /**
   * One step of one side, its value kept once it has one.
   * @param advance - The step's advance.
   * @param fail - Its failure as the analysis stores it.
   * @returns The object key, `unopened` when it would start new work, or null when it or an earlier step failed or it still runs.
   * @throws {DeadlinePassed} When the step expired.
   * @throws {Error} When persistence or IO fails.
   */
  const step = async <F extends { failed: string; expired?: true }>(advance: () => Promise<{ key: string } | F | { unopened: true }>,
    fail: (ended: F) => TrackedMaskFailure): Promise<string | "unopened" | null> => {
    if (failure !== null) return null;
    try {
      const ended = await advance();
      if ("unopened" in ended) return "unopened";
      if ("key" in ended) return ended.key;
      // An expired step is the analysis's budget ending, stored as `expired`, never a step failure.
      if (ended.expired === true) throw new DeadlinePassed();
      failure = fail(ended);
      return null;
    } catch (error) {
      if (!(error instanceof StillRunning)) throw error;
      resumeAt = Math.min(resumeAt ?? error.resumeAt, error.resumeAt);
      return null;
    }
  };
  /**
   * One pass over both sides, stage by stage: every clip's preparation, then, once both preparations ended, each clip's
   * track, so no container job runs beside a SAM3 call (execution design §12.4 waiting row).
   * @param open - Whether new work may start.
   * @returns Whether some step would start new work and was left for a pass that may.
   * @throws {DeadlinePassed} When a step expired.
   * @throws {Error} When persistence or IO fails.
   */
  const pass = async (open: boolean): Promise<boolean> => {
    let unopened = false;
    for (const side of sides) {
      if (prepared.has(side.itemIndex)) continue;
      const windows = clipJobWindows(side.clip, side.order, target, config.encoding.reverse_buffer_bytes);
      const key = await step(() => advanceClip(run, { stepKey: `prepare:${side.suffix}`, windows, order: side.order, input: tool, target,
        failed: (reason) => ({ failed: reason }) }, deadlineAt, open), (ended) => trackedMaskFailure("prepare", { reason: ended.failed }));
      if (key === "unopened") unopened = true; else if (key !== null) prepared.set(side.itemIndex, key);
    }
    if (failure !== null || prepared.size < sides.length) return unopened;
    for (const side of sides) {
      const clip = prepared.get(side.itemIndex);
      if (clip === undefined || tracks.has(side.itemIndex)) continue;
      // The selection in the clip's pixels on its frame 0, the anchor (§10.2); the RLE is read, so no mask is applied.
      const key = await step(() => advanceGenerate(run, { route, model: input.profile.id, itemIndex: side.itemIndex, stepKey: `track:${side.suffix}`, contentType: "text/plain",
        // The binding reads SAM3's object answer through its `output_field`, the RLE link (§11.2 output row).
        input: () => Promise.resolve({ prompt: input.trackingPrompt, params: {
          video: storage.publicUrl(clip), apply_mask: input.profile.params.apply_mask ?? false, ...prompts,
        } }) }, context.userId, deadlineAt, open),
      (ended) => ({ code: trackedCodeOf(ended), message: ended.message, step: "track" }));
      if (key === "unopened") unopened = true; else if (key !== null) tracks.set(side.itemIndex, key);
    }
    return unopened;
  };
  // Everything already opened is read first, so a failure anywhere is known before new work starts (frames-split §7.19).
  if (await pass(false) && failure === null) await pass(true);
  // The tracker's model step logged its failure where it ended; a container step's is first told by whoever catches this.
  if (failure !== null) {
    const ended = new TrackedMaskFailed(failure);
    throw ended.failure.step === "track" ? markTold(ended, undefined) : ended;
  }
  if (tracks.size < sides.length) throw new StillRunning(resumeAt ?? resumeAtFor(planReportingEnd(deadlineAt), Date.now()));

  // The join is registered as the result's artifact; it keeps its step position across pickups.
  const steps = await upstreamStepRepo.listSteps(context.taskId);
  const position = steps.find((step) => storedRequest(step)?.outputs[0]?.recipe.kind === "rle_join")?.position ?? steps.length;
  let join: Awaited<ReturnType<typeof advanceAnalysisJob>>;
  try {
    join = await advanceAnalysisJob(execution, deadlineAt, position,
      () => Promise.resolve([{ outputIndex: 0, modality: "text", recipe: { kind: "rle_join",
        inputs: sides.map((side) => ({ inputId: TRACKS[side.order], order: side.order, frameCount: side.clip.end - side.clip.start })), width: target.width, height: target.height } }]),
      undefined, () => Promise.resolve(sides.map((side) => ({ inputId: TRACKS[side.order], storageKey: tracks.get(side.itemIndex)! }))));
  } catch (error) {
    if (error instanceof ContainerJobFailed) throw new TrackedMaskFailed(trackedMaskFailure("join", { reason: error.reason }));
    throw error;
  }
  const asset = join.job.assets.find((entry) => entry.outputIndex === 0)?.asset;
  if (asset === undefined) throw new Error("The tracked mask join has no registered output");
  return miniToolAnalysisResultSchema.parse({
    schemaVersion: 1, kind: "tracked_mask", draftId: record.draftId, revision: record.revision, analysisRunId: record.analysisRunId, acceptedAt: record.acceptedAt,
    binding: record.binding, analysisInput: input, inputFingerprint: record.inputFingerprint,
    width: target.width, height: target.height, frameCount: input.range.end - input.range.start, fps: version.display.fps,
    anchor: input.anchor, regionFingerprint: await hashMiniToolValue(input.region),
    artifactRefs: [{ role: "rle", assetId: asset.id, canonicalURL: asset.fileUrl, contentHash: asset.contentHash, kind: asset.kind, mimeType: asset.mimeType,
      size: asset.sizeBytes, frameMetadata: null }],
  }) as TrackedMaskResult;
}
