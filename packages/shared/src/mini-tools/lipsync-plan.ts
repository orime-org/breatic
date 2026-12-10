// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lip-sync plan both sides compute (inner#2047; execution design §9.2, §9.3, §13.4, multi-person lip-sync DD): the
 * frozen timeline and the source range a run uses, both read from the source's frame grid so the panel and admission pass
 * the same grid and get the same answer, and the result-to-source mapping split into monotonic segments.
 */

import { planVideoDialogues, type VideoExecutionDialogue } from "@shared/mini-tools/video-plan.js";
import type { VideoToolSyncMode } from "@shared/mini-tools/video-draft.js";
import { lipsyncResultFrameCount, lipsyncSourceFrameAt, lipsyncSourceTickAt, type LipsyncGrid, type LipsyncTimeline } from "@shared/mini-tools/lipsync-timeline.js";
export {
  lipsyncChunkSourceWindow, lipsyncClipCropFrames, lipsyncPictureBytes, lipsyncResultFrameCount, lipsyncResultSourceFrames, lipsyncSourceSpan, lipsyncSourceTickAt,
  lipsyncSourceFrameAt, type LipsyncGrid, type LipsyncTimeline,
} from "@shared/mini-tools/lipsync-timeline.js";

/** The source grid a lip-sync plan reads: its fps, frame count and the real picture's frames before any held tail. */
export interface LipsyncPlanGrid extends LipsyncGrid { realFrameCount: number }

/**
 * The frozen timeline of a lip-sync plan (§9.2, §13.4): V is the real picture's duration `realFrameCount ÷ fps`, never the
 * grid's held tail, which only carries original audio that lip-sync replaces; the duration is the dialogue planner's.
 * @param input - The source grid, every dialogue row and the duration mode.
 * @param input.grid - The source's frame grid.
 * @param input.dialogues - The frozen dialogue rows.
 * @param input.syncMode - The duration mode.
 * @returns The timeline.
 * @throws {z.ZodError} When a row or timing value is invalid.
 */
export function lipsyncTimeline(input: { grid: LipsyncPlanGrid; dialogues: readonly VideoExecutionDialogue[]; syncMode: VideoToolSyncMode }): LipsyncTimeline {
  const videoDuration = (input.grid.realFrameCount * input.grid.fps.denominator) / input.grid.fps.numerator;
  const { duration } = planVideoDialogues({ videoDuration, dialogues: input.dialogues, syncMode: input.syncMode });
  return { duration, videoDuration, syncMode: input.syncMode };
}

/**
 * The grid frames a run uses (§9.3), half-open from 0: to the smaller of the result's frames and V's for cut_off, to V's
 * otherwise, reaching `anchor + 1` for any referenced person's anchor frame at or after that end. The held tail is never in it.
 * @param timeline - The frozen timeline.
 * @param grid - The source's frame grid.
 * @param anchorFrames - Each referenced person's anchor grid frame.
 * @returns The range.
 * @throws {never} Never.
 */
export function lipsyncUsedSourceRange(timeline: LipsyncTimeline, grid: LipsyncPlanGrid, anchorFrames: readonly number[]): { start: 0; end: number } {
  const base = timeline.syncMode === "cut_off" ? Math.min(lipsyncResultFrameCount(timeline, grid), grid.realFrameCount) : grid.realFrameCount;
  return { start: 0, end: anchorFrames.reduce((end, anchor) => (anchor >= base ? Math.max(end, anchor + 1) : end), base) };
}

/** A model's seconds as its provider rejects state them (§11.5); a null longest length bounds the range only from below. */
export interface LipsyncSecondsRange { minSeconds: number; maxSeconds: number | null }

/** Why a lip-sync draft is refused: the result lies outside the generator's seconds, or the used range outside the tracker's. */
export type LipsyncRangeRefusal = "duration" | "tracking";

/**
 * The one lip-sync range check of the panel and admission (§13.3, §13.4, §11.5): the timeline and the used range, then
 * the result's duration against the generator's seconds and the used range's seconds against the tracker's, in that
 * order, both ends included; a range with no longest length is judged on its shortest only.
 * @param grid - The source's frame grid.
 * @param dialogues - The rows with their audio durations.
 * @param syncMode - The duration mode.
 * @param anchor - The anchor grid frame.
 * @param anchor.frameIndex - Its grid frame.
 * @param generator - The lip-sync model's seconds.
 * @param tracker - The tracking model's seconds.
 * @returns The timeline, the used range, the used range's seconds the tracker's range is judged on, and the refusal, null
 * when both fit.
 * @throws {RangeError} When the anchor lies outside the grid, or what `lipsyncTimeline` throws for rows that do not fit.
 * @throws {z.ZodError} When a row or timing value is invalid.
 */
export function lipsyncRangeCheck(grid: LipsyncPlanGrid, dialogues: readonly VideoExecutionDialogue[], syncMode: VideoToolSyncMode, anchor: { frameIndex: number },
  generator: LipsyncSecondsRange, tracker: LipsyncSecondsRange): { timeline: LipsyncTimeline; usedRange: { start: 0; end: number }; usedSeconds: number; refusal: LipsyncRangeRefusal | null } {
  if (!(anchor.frameIndex >= 0 && anchor.frameIndex < grid.frameCount)) throw new RangeError("The anchor lies outside the grid");
  const timeline = lipsyncTimeline({ grid, dialogues, syncMode });
  const usedRange = lipsyncUsedSourceRange(timeline, grid, [anchor.frameIndex]);
  const usedSeconds = (usedRange.end * grid.fps.denominator) / grid.fps.numerator;
  const refusal = !withinSeconds(timeline.duration, generator) ? "duration" : !withinSeconds(usedSeconds, tracker) ? "tracking" : null;
  return { timeline, usedRange, usedSeconds, refusal };
}

/**
 * Whether seconds lie in a model's range, both ends included; a range with no longest length is judged on its shortest.
 * @param seconds - The seconds.
 * @param range - The range.
 * @returns True inside.
 * @throws {never} Never.
 */
function withinSeconds(seconds: number, range: LipsyncSecondsRange): boolean {
  return seconds >= range.minSeconds && (range.maxSeconds === null || seconds <= range.maxSeconds);
}

/** A run of result frames whose source frames move one way (frames-split §5.4, the row on measured decode work); frames, ranges half-open. */
export interface LipsyncMonotonicSegment {
  resultStart: number;
  resultEnd: number;
  /** The source frames the segment's decode passes: every frame of [0, V) for remap, else the frames it shows. */
  sourceStart: number;
  sourceEnd: number;
  direction: "forward" | "reverse";
  /** Frames decoded before `sourceStart`: the job's pre-roll (§5.4), never more than the frames before it. */
  prerollFrames: number;
}

/**
 * Split the result grid the container writes (frame k at k / fps of the source grid) into forward and reverse segments of
 * the source mapping: loop starts a forward segment at each wrap, bounce is forward while u = t mod 2V lies in [0, V] and
 * reverse after, every other mode is one forward segment. A reverse segment is decoded GOP by GOP forward once and
 * emitted reversed, so its decode work is the same as a forward pass over its interval.
 * @param timeline - The frozen timeline.
 * @param grid - The source's frame grid.
 * @param prerollFrames - The tool source's decode pre-roll (`decodePrerollFrames`, §5.4).
 * @returns The segments in result order.
 * @throws {RangeError} When the grid has no frame or the result has none.
 */
export function lipsyncMonotonicSegments(timeline: LipsyncTimeline, grid: LipsyncGrid, prerollFrames: number): LipsyncMonotonicSegment[] {
  if (grid.frameCount <= 0) throw new RangeError("Expected a presented frame");
  const count = lipsyncResultFrameCount(timeline, grid);
  if (count <= 0) throw new RangeError("Expected a result frame");
  const segments: LipsyncMonotonicSegment[] = [];
  let open: { start: number; reverse: boolean; low: number; high: number } | null = null;
  let previous = 0;
  /**
   * Close the open segment at a result frame.
   * @param end - The result frame it ends before.
   * @throws {never} Never.
   */
  const close = (end: number): void => {
    if (open === null) return;
    const [sourceStart, sourceEnd] = timeline.syncMode === "remap" ? [0, grid.frameCount] : [open.low, open.high + 1];
    segments.push({ resultStart: open.start, resultEnd: end, sourceStart, sourceEnd, direction: open.reverse ? "reverse" : "forward", prerollFrames: Math.min(prerollFrames, sourceStart) });
  };
  for (let k = 0; k < count; k += 1) {
    const { tick, reverse } = lipsyncSourceTickAt(timeline, grid.fps.numerator, k * grid.fps.denominator);
    const frame = lipsyncSourceFrameAt(timeline, grid, k);
    // A forward source tick falls back only where a loop wraps; a reverse one falls throughout.
    if (open === null || open.reverse !== reverse || (!reverse && tick < previous)) {
      close(k);
      open = { start: k, reverse, low: frame, high: frame };
    } else {
      open.low = Math.min(open.low, frame);
      open.high = Math.max(open.high, frame);
    }
    previous = tick;
  }
  close(count);
  return segments;
}
