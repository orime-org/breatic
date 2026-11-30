// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import type { FrameRate } from "@shared/upload/frame-grid-rate.js";
import {
  videoToolDialogueRowSchema, videoToolSyncModeSchema, videoToolTimelineClipSchema, type VideoToolSyncMode, type VideoToolTimelineClip,
} from "@shared/mini-tools/video-draft.js";

/** The frame grid a plan is made on (frames-split §4.1): its fps and frame count. */
export interface VideoPlanGrid { fps: FrameRate; frameCount: number }
/** The first, last or current frame; the current one is the player's grid frame number (§4.3). */
export interface VideoFrameRequest { mode: "first" | "last" | "current"; frameIndex?: number }
/** One frame output: a grid frame number, no seconds (§10.8). */
export interface VideoFrameOutput { outputIndex: number; frameIndex: number }
/** One split output: a grid frame range [start, end). */
export interface VideoSplitOutput { outputIndex: number; start: number; end: number }

const frameCount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const gridSchema = z.object({ fps: z.object({ numerator: z.number().int().positive(), denominator: z.number().int().positive() }), frameCount });
const frameNumber = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// The first, last or current frame (frames-split §10.6: the interval mode is removed).
const frameRequestSchema = z.strictObject({
  mode: z.enum(["first", "last", "current"]),
  frameIndex: frameNumber.optional(),
}).superRefine((request, ctx) => {
  if (request.mode === "current" && request.frameIndex === undefined) ctx.addIssue({ code: "custom", path: ["frameIndex"], message: "Current frame selection requires its grid frame" });
});

/**
 * Plans the frame output on the grid (§10.7 frame extraction row): first is frame 0, last is frameCount − 1, current is the player's
 * grid frame; one output each.
 * @param source - The selected P's grid.
 * @param request - The selected frame mode and, for the current frame, its grid frame number.
 * @returns The frame output with its stable index.
 * @throws {z.ZodError} When the grid or selection is invalid.
 * @throws {RangeError} When the current frame lies outside the grid.
 */
export function planVideoFrames(source: VideoPlanGrid, request: VideoFrameRequest): VideoFrameOutput[] {
  const grid = gridSchema.parse(source);
  const selection = frameRequestSchema.parse(request);
  const frameIndex = selection.mode === "first" ? 0 : selection.mode === "last" ? grid.frameCount - 1 : selection.frameIndex!;
  if (frameIndex >= grid.frameCount) throw new RangeError("The current frame lies outside the grid");
  return [{ outputIndex: 0, frameIndex }];
}

/**
 * Plans the split on the grid (§10.7 split row): cuts are grid frames; 0 and frameCount are dropped, duplicates removed and
 * the rest sorted, giving N + 1 ranges [k0, k1) with the last ending at frameCount.
 * @param source - The selected P's grid.
 * @param cuts - The cut frames, manual or scene-detected, already snapped to grid frames.
 * @returns N plus one ranges for N distinct inner cuts.
 * @throws {z.ZodError} When the grid or a cut is not a non-negative integer.
 * @throws {RangeError} When a cut lies beyond frameCount.
 */
export function planVideoSplit(source: VideoPlanGrid, cuts: readonly number[]): VideoSplitOutput[] {
  const grid = gridSchema.parse(source);
  const requested = z.array(frameNumber).parse(cuts);
  if (requested.some((cut) => cut > grid.frameCount)) throw new RangeError("Split cut lies beyond the grid");
  const inner = [...new Set(requested.filter((cut) => cut > 0 && cut < grid.frameCount))].sort((a, b) => a - b);
  const boundaries = [0, ...inner, grid.frameCount];
  return boundaries.slice(0, -1).map((start, outputIndex) => ({ outputIndex, start, end: boundaries[outputIndex + 1]! }));
}

/**
 * Groups a complete ordered output plan by the caller's per-job capacity.
 * @param outputs - Every planned output, retaining its global identity.
 * @param chunkSize - The existing container's configured capacity.
 * @returns Ordered chunks whose concatenation is the complete output sequence.
 * @throws {z.ZodError} When the per-job capacity is invalid.
 */
export function chunkVideoOutputs<T>(outputs: readonly T[], chunkSize: number): T[][] {
  const capacity = z.number().int().positive().parse(chunkSize);
  return Array.from({ length: Math.ceil(outputs.length / capacity) }, (_, index) => outputs.slice(index * capacity, (index + 1) * capacity));
}

// A frozen dialogue row: its person, its audio input and the audio's registered duration, never the client's (§9.2).
const executionDialogueSchema = videoToolDialogueRowSchema.omit({ analysisRunId: true }).extend({
  personId: z.string().min(1), audioInputId: z.string().uuid(), duration: z.number().positive(),
});
export type VideoExecutionDialogue = z.infer<typeof executionDialogueSchema>;
export interface VideoDialoguePlan { duration: number; dialogues: VideoExecutionDialogue[] }
export interface VideoDialoguePlanInput { videoDuration: number; dialogues: readonly VideoExecutionDialogue[]; syncMode: VideoToolSyncMode }

/**
 * Applies one duration mode to every explicitly positioned dialogue row (§9.2): A is the latest row end; cut_off takes
 * min(V, A), silence max(V, A) and the other modes A.
 * @param input - The source duration, all dialogue rows and selected mode.
 * @returns The complete voice timeline and final video duration.
 * @throws {z.ZodError} When a source, row or timing value is invalid.
 */
export function planVideoDialogues(input: VideoDialoguePlanInput): VideoDialoguePlan {
  const request = z.strictObject({
    videoDuration: z.number().positive(), syncMode: videoToolSyncModeSchema,
    dialogues: z.array(executionDialogueSchema).min(1).refine((rows) => new Set(rows.map((row) => row.dialogueId)).size === rows.length),
  }).parse(input);
  const audioEnd = z.number().positive().parse(request.dialogues.reduce((end, row) => Math.max(end, row.startTime + row.duration), 0));
  const duration = request.syncMode === "cut_off" ? Math.min(request.videoDuration, audioEnd) : request.syncMode === "silence" ? Math.max(request.videoDuration, audioEnd) : audioEnd;
  return { duration, dialogues: request.dialogues };
}

/** An exact rational frame rate, the grid's (§4.1). */
export type VideoFrameRate = FrameRate;
/** Each draft input's grid rate, by input id: the rate of its selected version's grid. */
export type VideoClipRates = Readonly<Record<string, VideoFrameRate>>;
/**
 * One clip of the frame-grid timeline (execution design §13.5): where it starts and how many frames it lasts on the output
 * grid, and its trimmed frames `[inFrame, outFrame)` on its own grid.
 */
export interface VideoFramePlannedClip { clipId: string; inputId: string; startFrame: number; frameCount: number; inFrame: number; outFrame: number }
/** The overlap window of a non-Cut transition, in output frames. */
export interface VideoFrameTransitionWindow { startFrame: number; frameCount: number; kind: "fade" | "wipeLeft" | "wipeRight" }
/** The two-clip transition timeline on the output frame grid, the first clip's grid. */
export interface VideoFrameTimeline { fps: VideoFrameRate; frameCount: number; clips: VideoFramePlannedClip[]; window: VideoFrameTransitionWindow | null }

const clipSequenceSchema = z.array(videoToolTimelineClipSchema).refine((clips) => new Set(clips.map((clip) => clip.clipId)).size === clips.length);

/**
 * A grid rate, checked.
 * @param value - The rate.
 * @returns It as an exact rate.
 * @throws {RangeError} When it is not a positive rational.
 */
function positiveRate(value: unknown): VideoFrameRate {
  const parsed = gridSchema.shape.fps.safeParse(value);
  if (!parsed.success) throw new RangeError("A grid rate is a positive rational");
  return parsed.data;
}

/**
 * The rate a clip's input is on.
 * @param rates - The rates by input id.
 * @param inputId - The clip's input.
 * @returns Its exact rate.
 * @throws {RangeError} When the input has no positive rational rate.
 */
function rateOf(rates: VideoClipRates, inputId: string): VideoFrameRate {
  if (!Object.hasOwn(rates, inputId)) throw new RangeError("Every clip's input has its grid rate");
  return positiveRate(rates[inputId]);
}

/**
 * The output frames a clip's trimmed frames cover (frames-split §7.16): the fewest output frames after which the frame
 * `clipFrameOnOutput` shows reaches the clip's out-point, ceil(length · clip period ÷ output period).
 * @param length - The clip's trimmed frames on its own grid.
 * @param clipFps - The clip's grid rate.
 * @param outputFps - The output grid rate.
 * @returns The output frame count.
 * @throws {RangeError} When it is no safe integer.
 */
function coveredOutputFrames(length: number, clipFps: VideoFrameRate, outputFps: VideoFrameRate): number {
  const top = BigInt(length) * BigInt(clipFps.denominator) * BigInt(outputFps.numerator);
  const bottom = BigInt(clipFps.numerator) * BigInt(outputFps.denominator);
  const frames = Number((top + bottom - 1n) / bottom);
  if (!Number.isSafeInteger(frames)) throw new RangeError("A clip lies beyond whole output frames");
  return frames;
}

/**
 * Whether a trimmed clip covers no output frame, which {@link planVideoTimeline} refuses; the panel checks it before any node
 * is made.
 * @param clip - The trimmed clip, its in and out on its own grid.
 * @param clipFps - The clip's grid rate.
 * @param outputFps - The output grid rate.
 * @returns True when the clip has no output frame.
 * @throws {RangeError} When a rate is not a positive rational.
 */
export function timelineClipLacksOutputFrame(clip: Pick<VideoToolTimelineClip, "in" | "out">, clipFps: VideoFrameRate, outputFps: VideoFrameRate): boolean {
  return clip.out <= clip.in || coveredOutputFrames(clip.out - clip.in, positiveRate(clipFps), positiveRate(outputFps)) === 0;
}

/**
 * The output frames of each clip of an ordered pair, on the first clip's grid.
 * @param pair - The two clips.
 * @param rates - Each input's grid rate.
 * @returns The output grid rate and each clip's output frames.
 * @throws {RangeError} When a clip's input has no rate or a clip covers no output frame.
 */
function pairOutputFrames(pair: readonly [VideoToolTimelineClip, VideoToolTimelineClip], rates: VideoClipRates): { fps: VideoFrameRate; frames: [number, number] } {
  const fps = rateOf(rates, pair[0].inputId);
  const frames = pair.map((clip) => coveredOutputFrames(clip.out - clip.in, rateOf(rates, clip.inputId), fps)) as [number, number];
  if (frames.some((count) => count === 0)) throw new RangeError("A timeline clip lasts at least one output frame");
  return { fps, frames };
}

/**
 * A transition length's output frames: the nearest whole frame, a tie going down, at least one (execution design §13.5).
 * @param seconds - The stored length.
 * @param fps - The output grid rate.
 * @returns The window's frames.
 * @throws {RangeError} When it is no safe integer.
 */
function transitionFrames(seconds: number, fps: VideoFrameRate): number {
  // `+ 0` turns the -0 that ceil gives for (-0.5, 0] into 0.
  const frames = Math.max(1, Math.ceil(seconds * (fps.numerator / fps.denominator) - 0.5) + 0);
  if (!Number.isSafeInteger(frames)) throw new RangeError("A transition lies beyond whole output frames");
  return frames;
}

/**
 * Plans the two-clip transition timeline on the output frame grid (execution design §13.5; frames-split §7.16, §7.17). The
 * output grid is the first clip's; each clip keeps its in and out on its own grid and lasts the output frames that cover
 * them; the transition's seconds round to the output grid (nearest, a tie going down, at least one frame), its window
 * starts where the first clip ends less the window and the second clip starts with the window; a Cut has no window and the
 * second clip starts where the first ends. The preview and the worker share it.
 * @param clips - The two ordered clips; the first one's transition joins them.
 * @param rates - Each input's grid rate.
 * @returns The frame-grid timeline.
 * @throws {z.ZodError} When clip data is invalid.
 * @throws {RangeError} When there are not two clips, a clip's input has no rate, a clip has no frame, or the window exceeds a clip.
 */
export function planVideoTimeline(clips: readonly VideoToolTimelineClip[], rates: VideoClipRates): VideoFrameTimeline {
  const sequence = clipSequenceSchema.parse(clips);
  if (sequence.length !== 2) throw new RangeError("A transition timeline has two clips");
  const pair = sequence as [VideoToolTimelineClip, VideoToolTimelineClip];
  const { fps, frames } = pairOutputFrames(pair, rates);
  const [first, second] = pair.map((clip, at): VideoFramePlannedClip => ({
    clipId: clip.clipId, inputId: clip.inputId, startFrame: 0, frameCount: frames[at]!, inFrame: clip.in, outFrame: clip.out,
  })) as [VideoFramePlannedClip, VideoFramePlannedClip];
  const transition = pair[0].transition;
  const windowFrames = transition.kind === "cut" ? 0 : transitionFrames(transition.duration, fps);
  if (windowFrames > first.frameCount || windowFrames > second.frameCount) throw new RangeError("Timeline overlaps exceed the adjacent clip ranges");
  const secondStart = first.frameCount - windowFrames;
  return {
    fps, frameCount: secondStart + second.frameCount, clips: [first, { ...second, startFrame: secondStart }],
    window: transition.kind === "cut" ? null : { startFrame: secondStart, frameCount: windowFrames, kind: transition.kind },
  };
}

/**
 * The length range of a non-Cut transition (canvas design §4 transitions row; frames-split §7.17), in seconds, the unit the
 * draft stores: from one output frame to half the shorter trimmed clip counted on the output grid (the first clip's).
 * @param clips - The two ordered clips.
 * @param rates - Each input's grid rate.
 * @returns The smallest and largest length, or null when half the shorter clip is under one output frame.
 * @throws {z.ZodError} When clip data is invalid.
 * @throws {RangeError} When there are not two clips, a clip's input has no rate or a clip has no frame.
 */
export function transitionDurationBounds(clips: readonly VideoToolTimelineClip[], rates: VideoClipRates): { min: number; max: number } | null {
  const sequence = clipSequenceSchema.parse(clips);
  if (sequence.length !== 2) throw new RangeError("A transition joins two clips");
  const { fps, frames } = pairOutputFrames(sequence as [VideoToolTimelineClip, VideoToolTimelineClip], rates);
  const min = fps.denominator / fps.numerator;
  const max = ((Math.min(...frames) / 2) * fps.denominator) / fps.numerator;
  return max < min ? null : { min, max };
}

const CUT: VideoToolTimelineClip["transition"] = { kind: "cut", duration: 0 };

/**
 * Decide every junction from its length bounds, the last clip and every Cut carrying a Cut.
 * @param clips - The ordered clips.
 * @param rates - Each input's grid rate.
 * @param decide - The junction's next transition from its bounds.
 * @returns The clips with the decided transitions.
 * @throws {z.ZodError} When clip data is invalid.
 * @throws {RangeError} When a clip's input has no rate or a clip has no frame.
 */
function junctions(clips: readonly VideoToolTimelineClip[], rates: VideoClipRates,
  decide: (clip: VideoToolTimelineClip, bounds: { min: number; max: number } | null) => VideoToolTimelineClip["transition"]): VideoToolTimelineClip[] {
  return clips.map((clip, index) => {
    const next = clips[index + 1];
    if (clip.transition.kind === "cut" || next === undefined) return clip.transition.kind === "cut" && clip.transition.duration === 0 ? clip : { ...clip, transition: CUT };
    const transition = decide(clip, transitionDurationBounds([clip, next], rates));
    return transition === clip.transition ? clip : { ...clip, transition };
  });
}

/**
 * The clips with every transition that no longer fits made a Cut (frames-split §5.4: the panel and admission share one
 * check): a junction keeps its type and stored seconds while they lie within {@link transitionDurationBounds} of the two
 * clips it joins; the last clip carries no transition.
 * @param clips - The ordered clips.
 * @param rates - Each input's grid rate.
 * @returns The clips, each junction kept or made a Cut.
 * @throws {z.ZodError} When clip data is invalid.
 * @throws {RangeError} When a clip's input has no rate or a clip has no frame.
 */
export function fitTransitions(clips: readonly VideoToolTimelineClip[], rates: VideoClipRates): VideoToolTimelineClip[] {
  return junctions(clips, rates, (clip, bounds) => bounds !== null && clip.transition.duration >= bounds.min && clip.transition.duration <= bounds.max ? clip.transition : CUT);
}

/**
 * The clips after an edit inside the timeline Dialog (canvas design §4 transitions row): each junction keeps its type with
 * its seconds held within {@link transitionDurationBounds} of the two clips it joins; a junction no transition fits becomes
 * a Cut, and the last clip carries no transition.
 * @param clips - The ordered clips.
 * @param rates - Each input's grid rate.
 * @returns The clips, each junction held or made a Cut.
 * @throws {z.ZodError} When clip data is invalid.
 * @throws {RangeError} When a clip's input has no rate or a clip has no frame.
 */
export function clampTransitions(clips: readonly VideoToolTimelineClip[], rates: VideoClipRates): VideoToolTimelineClip[] {
  return junctions(clips, rates, (clip, bounds) => {
    if (bounds === null) return CUT;
    const duration = Math.min(bounds.max, Math.max(bounds.min, clip.transition.duration));
    return duration === clip.transition.duration ? clip.transition : { kind: clip.transition.kind, duration };
  });
}
