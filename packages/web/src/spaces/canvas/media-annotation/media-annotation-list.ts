// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a media node's annotation dialog lists and draws (inner#2222 design §3.2, §4): the threads
 * written on the picture the node shows now, whole-media notes first and then by time; and, on
 * video, a pin or drawing only on the frame it was made on.
 */

import type { ThreadData } from '@blocknote/core/comments';

import { readMediaAnnotationAnchor, type MediaAnnotationAnchor, type MediaAnnotationNodeType } from '@breatic/shared';

import { preparationFailureKey } from '@web/spaces/canvas/video-presentation/VideoPreparationNotice';
import {
  frameIndexOfMediaTime,
  frameMidpointSeconds,
  gridSeconds,
  type BrowserFrameGrid,
} from '@web/spaces/canvas/video-presentation/frame-grid-time';

/** The part of a BlockNote thread the dialog reads. */
export type MediaAnnotationThread = Pick<ThreadData, 'id' | 'resolved' | 'deletedAt' | 'metadata' | 'comments' | 'createdAt'>;

/** One listed thread with its anchor. */
export interface ListedMediaAnnotation<T extends MediaAnnotationThread = MediaAnnotationThread> {
  id: string;
  anchor: MediaAnnotationAnchor;
  thread: T;
}

/** How to list a node's threads. */
export interface ListOptions {
  readonly kind: MediaAnnotationNodeType;
  /** The node's `content` now; undefined while it has no picture. */
  readonly content: string | undefined;
}

/**
 * What to tell someone sent to a thread the dialog does not list (inner#2342): a live thread on media the node no
 * longer shows comes back when that media is restored from History, so it is not called deleted; someone who only
 * reads has no History to restore from, so they are told only where it is.
 * @param threads - Every thread on the node, deleted ones included.
 * @param threadId - The thread asked for.
 * @param readOnly - Whether the user only reads.
 * @returns The message key to show.
 * @throws {never} Never.
 */
export function missingThreadNotice(
  threads: readonly MediaAnnotationThread[],
  threadId: string,
  readOnly: boolean,
): 'annotation.mention.earlierMedia' | 'annotation.mention.earlierMediaReadOnly' | 'annotation.mention.threadGone' {
  const stored = threads.find((thread) => thread.id === threadId);
  if (stored === undefined || stored.deletedAt !== undefined) return 'annotation.mention.threadGone';
  return readOnly ? 'annotation.mention.earlierMediaReadOnly' : 'annotation.mention.earlierMedia';
}

/**
 * The threads the dialog lists, in its order.
 * @param threads - Every thread on the node.
 * @param options - The node's kind and picture.
 * @returns The live threads on the current picture: whole-media notes, then by start time, then by when they were written.
 * @throws {never} Never.
 */
export function listMediaAnnotations<T extends MediaAnnotationThread>(threads: readonly T[], options: ListOptions): ListedMediaAnnotation<T>[] {
  if (options.content === undefined) return [];
  const listed: ListedMediaAnnotation<T>[] = [];
  for (const thread of threads) {
    if (thread.deletedAt !== undefined) continue;
    const anchor = readMediaAnnotationAnchor(thread.metadata, options.kind);
    if (anchor === null || anchor.media !== options.content) continue;
    listed.push({ id: thread.id, anchor, thread });
  }
  return listed.sort(
    (a, b) => startOf(a.anchor) - startOf(b.anchor) || a.thread.createdAt.getTime() - b.thread.createdAt.getTime(),
  );
}

/**
 * The listed threads not yet resolved, which is all the dialog shows while resolved ones are hidden.
 * @param listed - The listed threads.
 * @returns Those not resolved, in the same order.
 * @throws {never} Never.
 */
export function openOnly<T extends MediaAnnotationThread>(listed: readonly ListedMediaAnnotation<T>[]): ListedMediaAnnotation<T>[] {
  return listed.filter((item) => !item.thread.resolved);
}

/**
 * Where a thread sorts on the time axis: a whole-media note before every time.
 * @param anchor - The anchor.
 * @returns Its start, or minus infinity.
 * @throws {never} Never.
 */
function startOf(anchor: MediaAnnotationAnchor): number {
  return anchor.time === null ? Number.NEGATIVE_INFINITY : anchor.time.start;
}

/** What decides whether a thread's pin and drawings are on the picture now. */
export interface PictureState {
  readonly kind: MediaAnnotationNodeType;
  /** The playhead, in seconds. */
  readonly playhead: number;
  /** The video's frame rate. */
  readonly fps: number;
  /** Whether this thread is the selected one. */
  readonly selected: boolean;
}

/**
 * Whether a thread's pin and drawings show on the picture: always on an image; on video, on the
 * frame they were made on (within half a frame) or while the thread is selected.
 * @param anchor - The thread's anchor.
 * @param state - The picture's state.
 * @returns True when they show.
 * @throws {never} Never.
 */
export function showsOnPicture(anchor: MediaAnnotationAnchor, state: PictureState): boolean {
  if (anchor.pin === null && anchor.marks.length === 0) return false;
  if (state.kind !== 'video' || state.selected) return true;
  return anchor.frame !== null && Math.abs(state.playhead - anchor.frame) < 0.5 / state.fps;
}

/**
 * The start of the grid frame a presented time shows, which is what a pin or drawing made on it
 * is stored at (`frame-grid-time.ts`).
 * @param seconds - A presented frame's media time.
 * @param grid - The selected version's grid.
 * @returns The frame's start in seconds.
 * @throws {never} Never.
 */
export function frameStartOf(seconds: number, grid: BrowserFrameGrid): number {
  return gridSeconds(grid, frameIndexOfMediaTime(seconds, grid));
}

/**
 * Where a jump to a frame seeks: the middle of that frame, or of a neighbour, held to the grid
 * (`frame-grid-time.ts`).
 * @param seconds - A frame's start, or the frame shown now as a presented media time.
 * @param grid - The selected version's grid.
 * @param step - 0 for that frame, -1 for the one before, 1 for the one after.
 * @returns The seconds to seek.
 * @throws {never} Never.
 */
export function frameSeek(seconds: number, grid: BrowserFrameGrid, step: -1 | 0 | 1): number {
  const index = Math.min(grid.frameCount - 1, Math.max(0, frameIndexOfMediaTime(seconds, grid) + step));
  return frameMidpointSeconds(index, grid.fps);
}

/**
 * Where selecting an annotation puts the playhead (inner#2222 DD §7.2): the middle of the frame its pin or drawing
 * is on (its stored start while the grid is not known), so they lie over the picture they were made on; otherwise
 * its time, a range's start; nowhere for a whole-media note with nothing on the picture.
 * @param anchor - The annotation's anchor.
 * @param grid - The selected version's grid, null before it is known or on audio.
 * @returns The seconds to seek, or undefined.
 * @throws {never} Never.
 */
export function selectionSeek(anchor: MediaAnnotationAnchor, grid: BrowserFrameGrid | null): number | undefined {
  // The stored frame is the start of its frame in seconds; the grid, once known, lands in its middle.
  if (anchor.frame !== null) return grid === null ? anchor.frame : frameSeek(anchor.frame, grid, 0);
  return anchor.time?.start;
}

/**
 * Whether the playhead stands where selecting the annotation would put it (inner#2222 DD §7.2): on its frame, at its
 * time, or anywhere for a note with nowhere to seek.
 * @param anchor - The annotation's anchor.
 * @param playhead - The playhead, in seconds.
 * @param grid - The selected version's grid, null before it is known or on audio.
 * @returns Whether selecting it needs no seek.
 * @throws {never} Never.
 */
export function standsAt(anchor: MediaAnnotationAnchor, playhead: number, grid: BrowserFrameGrid | null): boolean {
  const at = selectionSeek(anchor, grid);
  if (at === undefined) return true;
  // The stored frame is its start; the seek target is its middle, which rounds to the next frame.
  if (anchor.frame !== null && grid !== null) return frameIndexOfMediaTime(playhead, grid) === frameIndexOfMediaTime(anchor.frame, grid);
  return playhead === at;
}

/**
 * The selection the dialog acts on: none once the selected annotation is no longer shown (hidden as resolved,
 * deleted, or written on another picture), as inner#2222 DD §7.2 has a deleted thread leave nothing selected.
 * @param shown - The annotations shown.
 * @param selectedId - The one picked last, or null.
 * @returns It while shown, else null.
 * @throws {never} Never.
 */
export function shownSelection(shown: readonly ListedMediaAnnotation[], selectedId: string | null): string | null {
  return selectedId !== null && shown.some((item) => item.id === selectedId) ? selectedId : null;
}

/**
 * Why nothing can be taken from a video's picture yet, or pinned or drawn on it, in the words the video tool panel uses
 * (`VideoToolPanelContainer.tsx`).
 * @param state - What is known about the video's presentation.
 * @param state.readFailed - Whether reading the presentation failed.
 * @param state.surfaceFailed - Whether the presented version failed to play.
 * @param state.failure - Why preparing it failed, or null.
 * @returns The message key.
 * @throws {never} Never.
 */
export function pictureToolBlockedKey(state: { readFailed: boolean; surfaceFailed: boolean; failure: string | null }): string {
  if (state.readFailed) return 'canvas.miniTool.videoUI.sourceUnavailable';
  if (state.surfaceFailed) return 'canvas.miniTool.videoUI.mediaError';
  return state.failure === null ? 'canvas.miniTool.videoUI.preparingVideo' : preparationFailureKey(state.failure);
}

/** How far one arrow press moves an audio time, in seconds. */
const AUDIO_NUDGE_SECONDS = 0.01;

/**
 * How far one arrow press moves the time being written.
 * @param kind - Video or audio.
 * @param fps - The video's frame rate.
 * @returns One frame on video, a hundredth of a second on audio.
 * @throws {never} Never.
 */
export function nudgeStep(kind: 'video' | 'audio', fps: number): number {
  return kind === 'video' ? 1 / fps : AUDIO_NUDGE_SECONDS;
}

/**
 * A time as the dialog writes it: minutes, then seconds to the hundredth.
 * @param seconds - The time.
 * @returns The label.
 * @throws {never} Never.
 */
export function formatAnnotationTime(seconds: number): string {
  const hundredths = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(hundredths / 6000);
  const rest = (hundredths % 6000) / 100;
  return `${minutes}:${rest.toFixed(2).padStart(5, '0')}`;
}
