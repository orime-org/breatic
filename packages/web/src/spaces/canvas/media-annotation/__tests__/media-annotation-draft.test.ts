// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing a media annotation (inner#2222 DD §7.1, the table whose one writer is
 * `transitionMediaAnnotationDraft`). Every cell of the table is one case.
 */

import { describe, expect, it } from 'vitest';
import type { MarkObject } from '@breatic/shared';

import {
  MEDIA_ANNOTATION_DRAFT_IDLE,
  transitionMediaAnnotationDraft,
  type DraftAnchor,
  type MediaAnnotationDraftEvent,
  type MediaAnnotationDraftState,
} from '@web/spaces/canvas/media-annotation/media-annotation-draft';

const MEDIA = 'https://cdn.example/v1.mp4';
const RECT: MarkObject = { id: 'm1', kind: 'rect', color: '#dc3e42', size: 4, x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
const IDLE = MEDIA_ANNOTATION_DRAFT_IDLE;
const POINT: DraftAnchor = { time: { start: 3.2, end: 3.2 }, frame: null, pin: null, marks: [] };

/**
 * A draft being written.
 * @param text - What is typed.
 * @param anchor - Anchor fields over a point at 3.2 s.
 * @param timeFromPlayhead - Whether its time still follows the playhead.
 * @returns The state.
 */
const writing = (text: string, anchor: Partial<DraftAnchor> = {}, timeFromPlayhead = true): MediaAnnotationDraftState =>
  ({ status: 'writing', media: MEDIA, anchor: { ...POINT, ...anchor }, text, timeFromPlayhead });
const SENDING: MediaAnnotationDraftState = { status: 'sending', media: MEDIA, anchor: POINT, text: 'Too slow', timeFromPlayhead: true };

const start: MediaAnnotationDraftEvent = { type: 'start', media: MEDIA, time: 3.2 };
const range: MediaAnnotationDraftEvent = { type: 'set_range', media: MEDIA, start: 12, end: 16.5 };
const click: MediaAnnotationDraftEvent = { type: 'click_frame', media: MEDIA, time: 3.2, frame: 3.2, point: { x: 0.5, y: 0.25 } };
const draw: MediaAnnotationDraftEvent = { type: 'draw', media: MEDIA, time: 3.2, frame: 3.2, marks: [RECT] };
const send: MediaAnnotationDraftEvent = { type: 'send', time: 3.2, frame: null };

/**
 * One step.
 * @param state - From.
 * @param event - The event.
 * @returns The next state and its effects.
 */
const step = (state: MediaAnnotationDraftState, event: MediaAnnotationDraftEvent): ReturnType<typeof transitionMediaAnnotationDraft> =>
  transitionMediaAnnotationDraft(state, event);

describe('transitionMediaAnnotationDraft: idle', () => {
  it('starts at the playhead and pauses', () => {
    expect(step(IDLE, start)).toEqual({ state: writing(''), effects: [{ type: 'pause' }, { type: 'deselect' }] });
  });

  it('starts a whole-picture note on an image, which has no time', () => {
    expect(step(IDLE, { type: 'start', media: MEDIA, time: null }).state).toEqual(writing('', { time: null }));
  });

  it('starts with a range dragged on the timeline', () => {
    expect(step(IDLE, range)).toEqual({ state: writing('', { time: { start: 12, end: 16.5 } }, false), effects: [{ type: 'pause' }, { type: 'deselect' }] });
  });

  it('orders a range dragged backwards', () => {
    expect(step(IDLE, { type: 'set_range', media: MEDIA, start: 16.5, end: 12 }).state).toEqual(writing('', { time: { start: 12, end: 16.5 } }, false));
  });

  it('starts with a pin on the frame under the playhead', () => {
    expect(step(IDLE, click)).toEqual({ state: writing('', { frame: 3.2, pin: { x: 0.5, y: 0.25 } }), effects: [{ type: 'pause' }, { type: 'deselect' }] });
  });

  it('starts with a drawing on the frame under the playhead', () => {
    expect(step(IDLE, draw)).toEqual({ state: writing('', { frame: 3.2, marks: [RECT] }), effects: [{ type: 'pause' }, { type: 'deselect' }] });
  });

  it('starts at the playhead when the user types into an empty box', () => {
    expect(step(IDLE, { type: 'type', media: MEDIA, time: 3.2, text: 'x' })).toEqual({ state: writing('x'), effects: [{ type: 'pause' }, { type: 'deselect' }] });
  });

  it.each([
    { type: 'clear_time' },
    { type: 'restore_time', time: 1 },
    { type: 'follow', time: 1, frame: 1 },
    send,
    { type: 'written' },
    { type: 'write_failed', reason: 'full' },
    { type: 'cancel', confirmed: false },
    { type: 'drop' },
  ] as MediaAnnotationDraftEvent[])('stays idle on $type', (event) => {
    expect(step(IDLE, event)).toEqual({ state: IDLE, effects: [] });
  });
});

describe('transitionMediaAnnotationDraft: writing', () => {
  it('keeps its anchor when started again', () => {
    expect(step(writing('a', { time: { start: 1, end: 1 } }), start)).toEqual({ state: writing('a', { time: { start: 1, end: 1 } }), effects: [{ type: 'deselect' }] });
  });

  it('changes the range, keeping a pin and its frame', () => {
    expect(step(writing('a', { frame: 3.2, pin: { x: 0, y: 0 } }), range).state).toEqual(writing('a', { time: { start: 12, end: 16.5 }, frame: 3.2, pin: { x: 0, y: 0 } }, false));
  });

  it('takes the time off and puts a point back', () => {
    const off = step(writing('a'), { type: 'clear_time' }).state;
    expect(off).toEqual(writing('a', { time: null }));
    expect(step(off, { type: 'restore_time', time: 4 }).state).toEqual(writing('a', { time: { start: 4, end: 4 } }));
  });

  it('moves the pin and replaces the drawing', () => {
    expect(step(writing('a', { frame: 1, pin: { x: 0, y: 0 } }), click).state).toEqual(writing('a', { frame: 3.2, pin: { x: 0.5, y: 0.25 } }));
    expect(step(writing('a', { frame: 3.2, pin: { x: 0.5, y: 0.25 } }), draw).state).toEqual(writing('a', { frame: 3.2, pin: { x: 0.5, y: 0.25 }, marks: [RECT] }));
  });

  it('keeps a time set by a range or the I and O keys off the playhead, and a point put back on it', () => {
    const set = step(writing('a'), { type: 'set_range', media: MEDIA, start: 1, end: 1 }).state;
    expect(set).toEqual(writing('a', { time: { start: 1, end: 1 } }, false));
    expect(step(set, { type: 'restore_time', time: 4 }).state).toEqual(writing('a', { time: { start: 4, end: 4 } }));
  });

  it('keeps a frame only while the draft has a pin or a drawing on it', () => {
    const erased = { ...draw, marks: [] };
    expect(step(writing('a', { frame: 3.2, marks: [RECT] }), erased).state).toEqual(writing('a', { frame: null, marks: [] }));
    expect(step(writing('a', { frame: 3.2, pin: { x: 0, y: 0 }, marks: [RECT] }), erased).state).toEqual(writing('a', { frame: 3.2, pin: { x: 0, y: 0 } }));
    expect(step(IDLE, erased).state).toEqual(writing('', { frame: null }));
  });

  it('takes typing', () => {
    expect(step(writing('a'), { type: 'type', media: MEDIA, time: 9, text: 'ab' }).state).toEqual(writing('ab'));
  });

  it('follows the frame on screen: a point taken from the playhead, and the frame of what is on the picture', () => {
    expect(step(writing('a'), { type: 'follow', time: 5, frame: 4.98 }).state).toEqual(writing('a', { time: { start: 5, end: 5 } }));
    expect(step(writing('a', { frame: 3.2, pin: { x: 0, y: 0 } }), { type: 'follow', time: 5, frame: 4.98 }).state)
      .toEqual(writing('a', { time: { start: 5, end: 5 }, frame: 4.98, pin: { x: 0, y: 0 } }));
  });

  it('keeps a range and a taken-off time where they are while the frame of what is on the picture follows', () => {
    const ranged = writing('a', { time: { start: 1, end: 2 }, frame: 1, pin: { x: 0, y: 0 } }, false);
    expect(step(ranged, { type: 'follow', time: 5, frame: 4.98 }).state).toEqual(writing('a', { time: { start: 1, end: 2 }, frame: 4.98, pin: { x: 0, y: 0 } }, false));
    expect(step(writing('a', { time: null }), { type: 'follow', time: 5, frame: 4.98 }).state).toEqual(writing('a', { time: null }));
  });

  it('puts a pin or a drawing made on another frame, and the point taken from the playhead, on that frame', () => {
    const held = writing('a', { frame: 3.2, pin: { x: 0, y: 0 } });
    const later = { ...click, time: 6, frame: 5.98 };
    expect(step(held, later).state).toEqual(writing('a', { time: { start: 6, end: 6 }, frame: 5.98, pin: { x: 0.5, y: 0.25 } }));
    const ranged = writing('a', { time: { start: 1, end: 2 } }, false);
    expect(step(ranged, { ...draw, time: 6, frame: 5.98 }).state).toEqual(writing('a', { time: { start: 1, end: 2 }, frame: 5.98, marks: [RECT] }, false));
  });

  it('sends the anchor with the picture it was written on', () => {
    expect(step(writing('Too slow'), send)).toEqual({
      state: SENDING,
      effects: [{ type: 'write', anchor: { media: MEDIA, ...POINT }, text: 'Too slow' }],
    });
  });

  it('sends on the frame on screen when it is sent, which playback may have moved', () => {
    const held = writing('a', { frame: 3.2, pin: { x: 0, y: 0 } });
    const { state, effects } = step(held, { type: 'send', time: 8, frame: 7.98 });
    const anchor = { time: { start: 8, end: 8 }, frame: 7.98, pin: { x: 0, y: 0 }, marks: [] };
    expect(state).toEqual({ ...held, status: 'sending', anchor });
    expect(effects).toEqual([{ type: 'write', anchor: { media: MEDIA, ...anchor }, text: 'a' }]);
  });

  it('keeps a range where it is when sending', () => {
    const ranged = writing('a', { time: { start: 1, end: 2 }, frame: 1, pin: { x: 0, y: 0 } }, false);
    expect(step(ranged, { type: 'send', time: 8, frame: 7.98 }).state)
      .toEqual({ ...ranged, status: 'sending', anchor: { time: { start: 1, end: 2 }, frame: 7.98, pin: { x: 0, y: 0 }, marks: [] } });
  });

  it('does not send blank text', () => {
    expect(step(writing('  '), send)).toEqual({ state: writing('  '), effects: [] });
  });

  it('closes an empty draft and asks before throwing text away', () => {
    expect(step(writing(' '), { type: 'cancel', confirmed: false })).toEqual({ state: IDLE, effects: [] });
    expect(step(writing('a'), { type: 'cancel', confirmed: false })).toEqual({ state: writing('a'), effects: [{ type: 'confirm_discard' }] });
    expect(step(writing('a'), { type: 'cancel', confirmed: true })).toEqual({ state: IDLE, effects: [] });
  });

  it('drops without asking when the node goes away, the user may no longer write, or the picture changed', () => {
    expect(step(writing('a'), { type: 'drop' })).toEqual({ state: IDLE, effects: [] });
  });

  it.each([{ type: 'written' }, { type: 'write_failed', reason: 'full' }] as MediaAnnotationDraftEvent[])('ignores $type while nothing is being sent', (event) => {
    expect(step(writing('a'), event)).toEqual({ state: writing('a'), effects: [] });
  });
});

describe('transitionMediaAnnotationDraft: sending', () => {
  it('closes once written', () => {
    expect(step(SENDING, { type: 'written' })).toEqual({ state: IDLE, effects: [] });
  });

  it('hands the text back and says why when the write fails', () => {
    expect(step(SENDING, { type: 'write_failed', reason: 'full' })).toEqual({
      state: { status: 'writing', media: MEDIA, anchor: POINT, text: 'Too slow', timeFromPlayhead: true },
      effects: [{ type: 'toast_failed', reason: 'full' }],
    });
  });

  it('drops when the node goes away', () => {
    expect(step(SENDING, { type: 'drop' })).toEqual({ state: IDLE, effects: [] });
  });

  it.each([start, range, click, draw, { type: 'clear_time' }, { type: 'type', media: MEDIA, time: 1, text: 'x' }, send, { type: 'cancel', confirmed: true }] as MediaAnnotationDraftEvent[])(
    'waits for the result on $type',
    (event) => {
      expect(step(SENDING, event)).toEqual({ state: SENDING, effects: [] });
    },
  );
});

describe('transitionMediaAnnotationDraft: the selected annotation', () => {
  const type: MediaAnnotationDraftEvent = { type: 'type', media: MEDIA, time: 3.2, text: 'x' };
  const lettingGo = (state: MediaAnnotationDraftState, event: MediaAnnotationDraftEvent): boolean =>
    step(state, event).effects.some((effect) => effect.type === 'deselect');

  // inner#2222 DD §7.2: writing a new annotation lets go of the selected one, also when an empty draft was already open.
  it.each([start, range, click, draw, type])('lets go of it when the user adds to a new annotation ($type)', (event) => {
    for (const state of [IDLE, writing(''), writing('a')]) expect(lettingGo(state, event)).toBe(true);
  });

  it.each([
    { type: 'follow', time: 1, frame: 1 },
    { type: 'clear_time' },
    { type: 'restore_time', time: 1 },
    send,
    { type: 'cancel', confirmed: false },
    { type: 'drop' },
  ] as MediaAnnotationDraftEvent[])('keeps it on $type', (event) => {
    for (const state of [IDLE, writing(''), writing('a'), SENDING]) expect(lettingGo(state, event)).toBe(false);
  });

  it('keeps it while a note is being sent', () => {
    expect(lettingGo(SENDING, type)).toBe(false);
  });
});
