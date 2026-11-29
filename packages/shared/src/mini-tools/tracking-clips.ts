// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { gridSecondsAllowed, modelGrid, type ModelGrid } from "@shared/mini-tools/model-grid.js";
import type { FrameRate } from "@shared/upload/frame-grid-rate.js";

/** A range of grid frames, [start, end). */
export interface FrameRange { start: number; end: number }

/** A tracking or erase range of grid frames, [start, end) (frames-split §7.16 range row). */
export type TrackingTimeRange = FrameRange;

/** An anchor frame: its grid frame number. */
export interface TrackingAnchor { frameIndex: number }

/** The grid facts an erase check reads. */
export interface EraseGrid { fps: FrameRate; frameCount: number }

/** The one or two clips a range is tracked on: forward from the anchor, and the frames up to the anchor reversed. */
export interface TrackingClips { forward: FrameRange | null; reverse: FrameRange | null }

/**
 * The clips a range anchored at `anchor` is tracked on (execution design §10.2): the hosted tracker takes its prompt on frame
 * 0 only, so it tracks [anchor, end) forward, and, when the anchor is past the start, [start, anchor] played backwards.
 * @param range - The range, [start, end).
 * @param anchor - The anchor's ordinal inside the range.
 * @returns The clips; the reversed one lists its frames in source order.
 * @throws {RangeError} When the anchor lies outside the range.
 */
export function trackingClips(range: FrameRange, anchor: number): TrackingClips {
  if (!Number.isInteger(anchor) || anchor < range.start || anchor >= range.end) throw new RangeError("The anchor lies outside the tracking range");
  const forward = anchor < range.end - 1 || anchor === range.start ? { start: anchor, end: range.end } : null;
  const reverse = anchor > range.start ? { start: range.start, end: anchor + 1 } : null;
  return { forward, reverse };
}

/**
 * The prepare_model_input jobs a tracking clip is prepared in (execution design §10.2): a forward clip in one job; a
 * reversed clip, whose reverse filter holds every decoded frame of its window 8-bit 4:2:0 at the prepared size, in chunks
 * of at most the frames `reverseBufferBytes` holds, in source order, which a stitch then joins latest chunk first.
 * @param clip - The clip, [start, end).
 * @param order - Its order.
 * @param picture - The prepared picture's size.
 * @param picture.width - Its width.
 * @param picture.height - Its height.
 * @param reverseBufferBytes - The bytes one reversed job may hold (`encoding.reverse_buffer_bytes`).
 * @returns The jobs' windows: one for a clip prepared whole, several for a chunked reversed one.
 * @throws {never} Never.
 */
export function clipJobWindows(clip: FrameRange, order: "forward" | "reverse", picture: { width: number; height: number }, reverseBufferBytes: number): FrameRange[] {
  const most = Math.max(1, Math.floor(reverseBufferBytes / (picture.width * picture.height * 1.5)));
  if (order === "forward" || clip.end - clip.start <= most) return [clip];
  const windows: FrameRange[] = [];
  for (let start = clip.start; start < clip.end; start += most) windows.push({ start, end: Math.min(clip.end, start + most) });
  return windows;
}

/**
 * Whether an erase anchor lies inside its tracking range (execution design §10.2): range.start ≤ anchor.frameIndex < range.end.
 * @param range - The range of grid frames.
 * @param anchor - The anchor; its grid frame decides.
 * @returns True inside.
 * @throws {never} Never.
 */
export function anchorInTrackingRange(range: TrackingTimeRange, anchor: TrackingAnchor): boolean {
  return anchor.frameIndex >= range.start && anchor.frameIndex < range.end;
}

/** The eraser limits an erase range is checked against (config `executions."video.erase".model`). */
export interface EraseRangeLimits { minSeconds: number; maxSeconds: number; maxGridFps: number }

/** Why an erase selection is refused: its anchor lies outside the range, or the range's model grid lies outside the eraser's seconds. */
export type EraseRangeRefusal = "anchor" | "range";

/**
 * The one check an erase selection passes both when it is tracked and when it is erased, in the panel and at admission
 * (execution design §10.2 anchor rule, §10.4 model grid and duration rows): the anchor inside the range, then the range's
 * model grid within the eraser's seconds.
 * @param grid - The video's frame grid.
 * @param range - The range of grid frames.
 * @param anchor - The anchor.
 * @param limits - The eraser limits.
 * @returns The refusal, or the range's first frame, frame count and model grid.
 * @throws {never} Never.
 */
export function eraseRangeCheck(grid: EraseGrid, range: TrackingTimeRange, anchor: TrackingAnchor, limits: EraseRangeLimits):
  { refusal: EraseRangeRefusal } | { refusal: null; first: number; count: number; grid: ModelGrid } {
  if (!anchorInTrackingRange(range, anchor)) return { refusal: "anchor" };
  const first = Math.max(0, range.start);
  const count = Math.min(range.end, grid.frameCount) - first;
  if (count <= 0) return { refusal: "range" };
  const model = modelGrid(count, grid.fps, limits.maxGridFps);
  return gridSecondsAllowed(model, limits) ? { refusal: null, first, count, grid: model } : { refusal: "range" };
}

/** A rectangle in pixels. */
interface PixelRect { x: number; y: number; width: number; height: number }

/** An erase selection in shares of the picture: an optional box and any positive or negative points. */
export interface TrackingSelection {
  box: { x: number; y: number; width: number; height: number } | null;
  points: readonly { x: number; y: number; label: "positive" | "negative" }[];
}

/** The SAM3 prompt fields a selection becomes; a list with no entries is left out. */
export interface Sam3PromptParams {
  box_prompts?: { frame_index: 0; object_id: 1; x_min: number; y_min: number; x_max: number; y_max: number }[];
  point_prompts?: { frame_index: 0; object_id: 1; x: number; y: number; label: 1 | 0 }[];
}

/**
 * The SAM3 prompts of a selection on a prepared tracking clip (execution design §10.2 box and point paragraph, §12.6): the
 * selection's shares are mapped to the clip's pixels through the picture rectangle, on frame 0 (the anchor) for object 1,
 * a positive point labelled 1 and a negative one 0.
 * @param region - The selection in shares of the picture.
 * @param target - The prepared clip's size and the picture's rectangle in it; the whole clip when null.
 * @param target.width - The clip's width.
 * @param target.height - The clip's height.
 * @param target.displayRect - The picture's rectangle in the clip.
 * @returns The prompt fields.
 * @throws {never} Never.
 */
export function sam3PromptParams(region: TrackingSelection, target: { width: number; height: number; displayRect: PixelRect | null }): Sam3PromptParams {
  const rect = target.displayRect ?? { x: 0, y: 0, width: target.width, height: target.height };
  /**
   * A horizontal share of the picture as a clip pixel.
   * @param share - The share.
   * @returns The pixel.
   * @throws {never} Never.
   */
  const x = (share: number): number => Math.round(rect.x + share * rect.width);
  /**
   * A vertical share of the picture as a clip pixel.
   * @param share - The share.
   * @returns The pixel.
   * @throws {never} Never.
   */
  const y = (share: number): number => Math.round(rect.y + share * rect.height);
  const box = region.box;
  return {
    ...(box === null ? {} : { box_prompts: [{ frame_index: 0, object_id: 1, x_min: x(box.x), y_min: y(box.y), x_max: x(box.x + box.width), y_max: y(box.y + box.height) }] }),
    ...(region.points.length === 0 ? {} : { point_prompts: region.points.map((p) => ({ frame_index: 0 as const, object_id: 1 as const, x: x(p.x), y: y(p.y), label: p.label === "positive" ? 1 as const : 0 as const })) }),
  };
}
