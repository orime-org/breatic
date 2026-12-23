// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The states a recording into an audio node goes through (inner#1697 design
 * §7), as one pure step function. What each state does to the microphone, the
 * recorder and the upload is `recording-controller.ts`.
 */

import type { RecordingHold } from '@web/stores/canvas-session';

/** Seconds counted down before the recording starts. */
const COUNTDOWN_SECONDS = 3;

/** Where a recording stands. */
export type RecordingPhase = 'requesting' | 'blocked' | 'ready' | 'countdown' | 'recording' | 'paused' | 'review' | 'using' | 'closed';

/** Why recording is not possible now: the microphone is not allowed, not there or not opening, or the recording library was not loaded. */
export type RecordingFailure = 'denied' | 'missing' | 'unavailable' | 'unloaded';

/** A recording's state. */
export interface RecordingState {
  phase: RecordingPhase;
  /** Why it is blocked; null in every other phase. */
  reason: RecordingFailure | null;
  /** The microphone asked for, or the one that answered; null for the browser's own choice. */
  micId: string | null;
  /** Whether background noise is reduced. */
  denoise: boolean;
  /** The seconds left to count down. */
  count: number;
  /** The seconds recorded. */
  elapsed: number;
  /** Why the recording stopped by itself; null when the user stopped it. */
  note: 'limit' | 'unplugged' | null;
}

/** What happens to a recording. */
export type RecordingEvent =
  | { type: 'granted'; micId: string | null }
  | { type: 'failed'; reason: RecordingFailure }
  | { type: 'broken' | 'retry' | 'record' | 'second' | 'cancel' | 'pause' | 'resume' | 'stop' | 'unplug' | 'redo' | 'use' | 'sent' | 'refused' | 'gone' }
  | { type: 'device'; micId: string }
  | { type: 'denoise'; on: boolean }
  /** The seconds recorded so far, and the most there may be (null while not known). */
  | { type: 'tick'; elapsed: number; max: number | null };

/**
 * The state a panel opens in: asking for the microphone.
 * @param start - What to ask for.
 * @returns The state.
 */
export function initialRecording(start: Pick<RecordingState, 'micId' | 'denoise'>): RecordingState {
  return { phase: 'requesting', reason: null, micId: start.micId, denoise: start.denoise, count: COUNTDOWN_SECONDS, elapsed: 0, note: null };
}

/**
 * The state after an event about the microphone before anything is recorded: it
 * could not be opened or kept open, or it is asked for again, as another one, with
 * another noise setting, or because the open one went away, when only asking tells
 * whether another is there.
 * @param s - The state.
 * @param event - The event.
 * @returns The next state, always a new object; the same one when the event says nothing about it.
 */
function beforeRecording(s: RecordingState, event: RecordingEvent): RecordingState {
  if (event.type === 'failed') return { ...s, phase: 'blocked', reason: event.reason };
  if (event.type === 'device') return { ...s, phase: 'requesting', micId: event.micId };
  if (event.type === 'denoise') return { ...s, phase: 'requesting', denoise: event.on };
  return event.type === 'unplug' ? { ...s, phase: 'requesting' } : s;
}

/**
 * The state after an event.
 * @param s - The state.
 * @param event - The event.
 * @returns The next state; the same object when the event means nothing in this phase.
 */
export function stepRecording(s: RecordingState, event: RecordingEvent): RecordingState {
  if (event.type === 'gone') return s.phase === 'closed' ? s : { ...s, phase: 'closed' };
  if (event.type === 'broken') {
    const live = s.phase === 'recording' || s.phase === 'paused';
    if (s.elapsed === 0 && (live || s.phase === 'review')) return { ...s, phase: 'blocked', reason: 'unavailable', note: null };
    // A recorder that failed after giving something leaves a recording to keep.
    return live ? { ...s, phase: 'review', note: 'unplugged' } : s;
  }
  switch (s.phase) {
    case 'requesting':
      if (event.type === 'granted') return { ...s, phase: 'ready', micId: event.micId };
      return beforeRecording(s, event);
    case 'blocked':
      if (event.type === 'device') return { ...s, phase: 'requesting', reason: null, micId: event.micId };
      return event.type === 'retry' ? { ...s, phase: 'requesting', reason: null } : s;
    case 'ready':
      return event.type === 'record' ? { ...s, phase: 'countdown', count: COUNTDOWN_SECONDS } : beforeRecording(s, event);
    case 'countdown':
      if (event.type === 'second') return s.count > 1 ? { ...s, count: s.count - 1 } : { ...s, phase: 'recording', elapsed: 0, note: null };
      if (event.type === 'cancel') return { ...s, phase: 'ready' };
      return event.type === 'unplug' || event.type === 'failed' ? beforeRecording(s, event) : s;
    case 'recording':
    case 'paused':
      if (event.type === 'tick') {
        if (event.max !== null && event.elapsed >= event.max) return { ...s, phase: 'review', elapsed: event.max, note: 'limit' };
        return { ...s, elapsed: event.elapsed };
      }
      if (event.type === 'pause' && s.phase === 'recording') return { ...s, phase: 'paused' };
      if (event.type === 'resume' && s.phase === 'paused') return { ...s, phase: 'recording' };
      if (event.type === 'stop') return { ...s, phase: 'review' };
      if (event.type === 'unplug') return { ...s, phase: 'review', note: 'unplugged' };
      return s;
    case 'review':
      if (event.type === 'redo') return { ...s, phase: 'requesting', elapsed: 0, note: null };
      return event.type === 'use' ? { ...s, phase: 'using' } : s;
    case 'using':
      if (event.type === 'sent') return { ...s, phase: 'closed' };
      return event.type === 'refused' ? { ...s, phase: 'review' } : s;
    case 'closed':
      return s;
  }
}

/** What each phase holds of the canvas's panel slot. */
const HOLDS: Partial<Record<RecordingPhase, RecordingHold>> = { countdown: 'starting', recording: 'unsaved', paused: 'unsaved', review: 'unsaved', using: 'using' };

/**
 * What a phase holds of the canvas's panel slot (design §6).
 * @param phase - The phase.
 * @returns The hold.
 */
export function recordingHoldOf(phase: RecordingPhase): RecordingHold {
  return HOLDS[phase] ?? 'none';
}
