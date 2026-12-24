// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The recording panel's transition table (inner#1697 design §7): every phase
 * against every event. A pair the table does not name leaves the state as the
 * very object it was.
 */

import { describe, expect, it } from 'vitest';

import {
  initialRecording,
  recordingHoldOf,
  stepRecording,
  type RecordingEvent,
  type RecordingPhase,
  type RecordingState,
} from '@web/spaces/canvas/record/recording-machine';

const PHASES: readonly RecordingPhase[] = ['requesting', 'blocked', 'ready', 'countdown', 'recording', 'paused', 'review', 'using', 'closed'];

const EVENTS: readonly RecordingEvent[] = [
  { type: 'granted', micId: 'mic-b' },
  { type: 'failed', reason: 'denied' },
  { type: 'broken' },
  { type: 'retry' },
  { type: 'device', micId: 'mic-c' },
  { type: 'denoise', on: false },
  { type: 'record' },
  { type: 'second' },
  { type: 'cancel' },
  { type: 'tick', elapsed: 12, max: 600 },
  { type: 'pause' },
  { type: 'resume' },
  { type: 'stop' },
  { type: 'unplug' },
  { type: 'redo' },
  { type: 'use' },
  { type: 'sent' },
  { type: 'refused' },
  { type: 'gone' },
];

/** What each phase does with each event; a pair left out changes nothing. */
const TABLE: Record<RecordingPhase, Partial<Record<RecordingEvent['type'], Partial<RecordingState>>>> = {
  requesting: {
    granted: { phase: 'ready', micId: 'mic-b' },
    failed: { phase: 'blocked', reason: 'denied' },
    // Asked again: for another microphone, or because the one that answered went.
    device: { phase: 'requesting', micId: 'mic-c' },
    denoise: { phase: 'requesting', denoise: false },
    unplug: { phase: 'requesting' },
    gone: { phase: 'closed' },
  },
  blocked: { retry: { phase: 'requesting', reason: null }, device: { phase: 'requesting', reason: null, micId: 'mic-c' }, gone: { phase: 'closed' } },
  ready: {
    device: { phase: 'requesting', micId: 'mic-c' },
    denoise: { phase: 'requesting', denoise: false },
    record: { phase: 'countdown', count: 3 },
    unplug: { phase: 'requesting' },
    // It opened, and ended by itself again.
    failed: { phase: 'blocked', reason: 'denied' },
    gone: { phase: 'closed' },
  },
  countdown: { second: { phase: 'countdown', count: 2 }, cancel: { phase: 'ready' }, unplug: { phase: 'requesting' }, failed: { phase: 'blocked', reason: 'denied' }, gone: { phase: 'closed' } },
  recording: {
    tick: { phase: 'recording', elapsed: 12 },
    pause: { phase: 'paused' },
    stop: { phase: 'review' },
    unplug: { phase: 'review', note: 'unplugged' },
    // What it had given before it failed is kept.
    broken: { phase: 'review', note: 'unplugged' },
    gone: { phase: 'closed' },
  },
  paused: {
    // A chunk the recorder had already taken when Pause was pressed.
    tick: { phase: 'paused', elapsed: 12 },
    resume: { phase: 'recording' },
    stop: { phase: 'review' },
    unplug: { phase: 'review', note: 'unplugged' },
    // What it had given before it failed is kept.
    broken: { phase: 'review', note: 'unplugged' },
    gone: { phase: 'closed' },
  },
  review: { redo: { phase: 'requesting', elapsed: 0, note: null }, use: { phase: 'using' }, gone: { phase: 'closed' } },
  using: { sent: { phase: 'closed' }, refused: { phase: 'review' }, gone: { phase: 'closed' } },
  closed: {},
};

/**
 * A state in a phase, with 5 seconds taken wherever something has been.
 * @param phase - The phase.
 * @returns The state.
 */
function at(phase: RecordingPhase): RecordingState {
  const taken = phase === 'recording' || phase === 'paused' || phase === 'review' || phase === 'using';
  return {
    ...initialRecording({ micId: 'mic-a', denoise: true }),
    phase,
    reason: phase === 'blocked' ? 'unavailable' : null,
    count: 3,
    elapsed: taken ? 5 : 0,
    note: phase === 'review' ? 'limit' : null,
  };
}

describe('stepRecording', () => {
  it('opens by asking for the microphone', () => {
    expect(initialRecording({ micId: null, denoise: false })).toEqual({ phase: 'requesting', reason: null, micId: null, denoise: false, count: 3, elapsed: 0, note: null });
  });

  for (const phase of PHASES) {
    for (const event of EVENTS) {
      const change = TABLE[phase][event.type];
      it(`${phase} on ${event.type}: ${change === undefined ? 'nothing changes' : change.phase ?? ''}`, () => {
        const before = at(phase);
        const after = stepRecording(before, event);
        if (change === undefined) expect(after).toBe(before);
        else expect(after).toEqual({ ...before, ...change });
      });
    }
  }

  it('starts recording from nothing when the countdown runs out', () => {
    const last = { ...at('countdown'), count: 1 };
    expect(stepRecording(last, { type: 'second' })).toEqual({ ...last, phase: 'recording', elapsed: 0, note: null });
  });

  it('stops by itself at the longest recording and says so', () => {
    expect(stepRecording(at('recording'), { type: 'tick', elapsed: 600.2, max: 600 })).toEqual({ ...at('recording'), phase: 'review', elapsed: 600, note: 'limit' });
    expect(stepRecording(at('recording'), { type: 'tick', elapsed: 599.9, max: 600 }).phase).toBe('recording');
  });

  it('keeps recording past any length while the limit is not known', () => {
    expect(stepRecording(at('recording'), { type: 'tick', elapsed: 9999, max: null })).toEqual({ ...at('recording'), elapsed: 9999 });
  });

  it.each(['recording', 'paused', 'review'] as const)('says the microphone cannot be opened when the recorder gave nothing while %s', (phase) => {
    const empty = { ...at(phase), elapsed: 0 };
    expect(stepRecording(empty, { type: 'broken' })).toEqual({ ...empty, phase: 'blocked', reason: 'unavailable', note: null });
  });
});

describe('recordingHoldOf', () => {
  it('holds the panel from the countdown until the recording is used', () => {
    expect(Object.fromEntries(PHASES.map((phase) => [phase, recordingHoldOf(phase)]))).toEqual({
      requesting: 'none', blocked: 'none', ready: 'none', closed: 'none',
      countdown: 'starting', recording: 'unsaved', paused: 'unsaved', review: 'unsaved', using: 'using',
    });
  });
});
