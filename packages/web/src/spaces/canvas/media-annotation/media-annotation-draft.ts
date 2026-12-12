// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing a media annotation (inner#2222 DD §7.1), after Motion's `annotation-draft.ts`. The one
 * writer is `transitionMediaAnnotationDraft`; its effects pause playback, ask before throwing text
 * away, write the thread and toast. The draft keeps the picture it was started on, which is the
 * one the thread is written on.
 */

import type { MarkObject, MediaAnnotationAnchor } from '@breatic/shared';

/** Where a draft points, apart from the picture. */
export type DraftAnchor = Omit<MediaAnnotationAnchor, 'media'>;

/** The draft's state. */
export type MediaAnnotationDraftState =
  | { status: 'idle' }
  | {
    status: 'writing' | 'sending';
    media: string;
    anchor: DraftAnchor;
    text: string;
    /** Whether its time is a point taken from the playhead, which moves with the frame on screen. */
    timeFromPlayhead: boolean;
  };

type Point = { x: number; y: number };

/** What can happen to the draft. */
export type MediaAnnotationDraftEvent =
  | { type: 'start'; media: string; time: number | null }
  | { type: 'set_range'; media: string; start: number; end: number }
  | { type: 'clear_time' }
  | { type: 'restore_time'; time: number }
  | { type: 'click_frame'; media: string; time: number | null; frame: number | null; point: Point }
  | { type: 'draw'; media: string; time: number | null; frame: number | null; marks: readonly MarkObject[] }
  /** The playhead came to rest on another frame. */
  | { type: 'follow'; time: number | null; frame: number | null }
  | { type: 'type'; media: string; time: number | null; text: string }
  /** Send what is written, on the frame on screen now. */
  | { type: 'send'; time: number | null; frame: number | null }
  | { type: 'written' }
  | { type: 'write_failed'; reason: string }
  | { type: 'cancel'; confirmed: boolean }
  /** The node went away, the user may no longer write, or the node changed picture: no question asked. */
  | { type: 'drop' };

/** What the dialog does after a transition. */
export type MediaAnnotationDraftEffect =
  | { type: 'pause' }
  | { type: 'confirm_discard' }
  | { type: 'write'; anchor: MediaAnnotationAnchor; text: string }
  | { type: 'toast_failed'; reason: string }
  /** Let go of the selected annotation (inner#2222 DD §7.2). */
  | { type: 'deselect' };

/** A transition's outcome. */
export interface MediaAnnotationDraftTransition {
  state: MediaAnnotationDraftState;
  effects: MediaAnnotationDraftEffect[];
}

export const MEDIA_ANNOTATION_DRAFT_IDLE: MediaAnnotationDraftState = { status: 'idle' };

const IDLE: MediaAnnotationDraftTransition = { state: MEDIA_ANNOTATION_DRAFT_IDLE, effects: [] };

/**
 * A point in time, or none.
 * @param time - Seconds, or null.
 * @returns The anchor's time.
 * @throws {never} Never.
 */
function pointAt(time: number | null): DraftAnchor['time'] {
  return time === null ? null : { start: time, end: time };
}

/**
 * An anchor whose frame is kept only while it has a pin or a drawing on that frame, the only
 * anchor a video thread may store (`readMediaAnnotationAnchor`).
 * @param anchor - The anchor.
 * @returns It, with no frame when nothing is on the picture.
 * @throws {never} Never.
 */
function framed(anchor: DraftAnchor): DraftAnchor {
  return anchor.pin === null && anchor.marks.length === 0 ? { ...anchor, frame: null } : anchor;
}

/**
 * The anchor on the frame on screen (inner#2222 DD §7.1): a point taken from the playhead moves to it, and so does
 * what is on the picture, which is stored on the frame it is shown over when the note is sent.
 * @param anchor - The anchor held.
 * @param timeFromPlayhead - Whether its time is a point taken from the playhead.
 * @param time - The playhead's time.
 * @param frame - The frame on screen, null where frames are not counted.
 * @returns The anchor on that frame.
 * @throws {never} Never.
 */
function onScreen(anchor: DraftAnchor, timeFromPlayhead: boolean, time: number | null, frame: number | null): DraftAnchor {
  const pointed = timeFromPlayhead && anchor.time !== null && anchor.time.start === anchor.time.end;
  return framed({ ...anchor, time: pointed ? pointAt(time) : anchor.time, frame });
}

/**
 * The anchor an event changes, from the one held (or a fresh one when starting).
 * @param anchor - The anchor held, or null when the draft starts with this event.
 * @param event - An event that sets where the draft points.
 * @returns The new anchor.
 * @throws {never} Never.
 */
function anchorAfter(
  anchor: DraftAnchor | null,
  event: Extract<MediaAnnotationDraftEvent, { type: 'start' | 'set_range' | 'click_frame' | 'draw' }>,
): DraftAnchor {
  switch (event.type) {
    case 'start':
      return anchor ?? { time: pointAt(event.time), frame: null, pin: null, marks: [] };
    case 'set_range': {
      const time = { start: Math.min(event.start, event.end), end: Math.max(event.start, event.end) };
      return { ...(anchor ?? { frame: null, pin: null, marks: [] }), time };
    }
    case 'click_frame':
      return { ...(anchor ?? { time: pointAt(event.time), marks: [] }), frame: event.frame, pin: event.point };
    case 'draw':
      return framed({ ...(anchor ?? { time: pointAt(event.time), pin: null }), frame: event.frame, marks: [...event.marks] });
  }
}

/** The events by which the user adds to a new annotation. */
const AUTHORING: ReadonlySet<MediaAnnotationDraftEvent['type']> = new Set(['start', 'set_range', 'click_frame', 'draw', 'type']);

/**
 * The draft after one event.
 * @param state - The draft now.
 * @param event - What happened.
 * @returns The draft after it and what the dialog does next.
 * @throws {never} Never.
 */
export function transitionMediaAnnotationDraft(state: MediaAnnotationDraftState, event: MediaAnnotationDraftEvent): MediaAnnotationDraftTransition {
  const next = advance(state, event);
  // Writing a new annotation lets go of the selected one (inner#2222 DD §7.2), also when an empty draft was already open.
  return next.state.status === 'writing' && AUTHORING.has(event.type) ? { ...next, effects: [...next.effects, { type: 'deselect' }] } : next;
}

/**
 * The draft after one event, before the selection is considered.
 * @param state - The draft now.
 * @param event - What happened.
 * @returns The draft after it and what the dialog does next.
 * @throws {never} Never.
 */
function advance(state: MediaAnnotationDraftState, event: MediaAnnotationDraftEvent): MediaAnnotationDraftTransition {
  const stay: MediaAnnotationDraftTransition = { state, effects: [] };
  switch (state.status) {
    case 'idle':
      switch (event.type) {
        case 'start':
        case 'set_range':
        case 'click_frame':
        case 'draw':
          return {
            state: { status: 'writing', media: event.media, anchor: anchorAfter(null, event), text: '', timeFromPlayhead: event.type !== 'set_range' },
            effects: [{ type: 'pause' }],
          };
        case 'type':
          return {
            state: { status: 'writing', media: event.media, anchor: anchorAfter(null, { type: 'start', media: event.media, time: event.time }), text: event.text, timeFromPlayhead: true },
            effects: [{ type: 'pause' }],
          };
        default:
          return stay;
      }
    case 'writing':
      switch (event.type) {
        case 'start':
          return stay;
        case 'set_range':
          return { state: { ...state, anchor: anchorAfter(state.anchor, event), timeFromPlayhead: false }, effects: [] };
        case 'click_frame':
        case 'draw':
          return { state: { ...state, anchor: onScreen(anchorAfter(state.anchor, event), state.timeFromPlayhead, event.time, event.frame) }, effects: [] };
        case 'follow':
          return { state: { ...state, anchor: onScreen(state.anchor, state.timeFromPlayhead, event.time, event.frame) }, effects: [] };
        case 'clear_time':
          return { state: { ...state, anchor: { ...state.anchor, time: null } }, effects: [] };
        case 'restore_time':
          return { state: { ...state, anchor: { ...state.anchor, time: pointAt(event.time) }, timeFromPlayhead: true }, effects: [] };
        case 'type':
          return { state: { ...state, text: event.text }, effects: [] };
        case 'send': {
          if (state.text.trim() === '') return stay;
          const anchor = onScreen(state.anchor, state.timeFromPlayhead, event.time, event.frame);
          return {
            state: { ...state, status: 'sending', anchor },
            effects: [{ type: 'write', anchor: { media: state.media, ...anchor }, text: state.text }],
          };
        }
        case 'cancel':
          if (state.text.trim() === '' || event.confirmed) return IDLE;
          return { state, effects: [{ type: 'confirm_discard' }] };
        case 'drop':
          return IDLE;
        default:
          return stay;
      }
    case 'sending':
      switch (event.type) {
        case 'written':
        case 'drop':
          return IDLE;
        case 'write_failed':
          return { state: { ...state, status: 'writing' }, effects: [{ type: 'toast_failed', reason: event.reason }] };
        default:
          return stay;
      }
  }
}
