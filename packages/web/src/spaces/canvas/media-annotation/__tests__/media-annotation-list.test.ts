// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { MediaAnnotationAnchor } from '@breatic/shared';

import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { gridFrameCovering } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import {
  formatAnnotationTime,
  listMediaAnnotations,
  missingThreadNotice,
  openOnly,
  nudgeStep,
  showsOnPicture,
  frameStartOf,
  frameSeek,
  pictureToolBlockedKey,
  selectionSeek,
  shownSelection,
  standsAt,
  type MediaAnnotationThread,
} from '@web/spaces/canvas/media-annotation/media-annotation-list';

const V1 = 'https://cdn.example/v1.mp4';
const V2 = 'https://cdn.example/v2.mp4';
const NTSC = { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 };

/**
 * A stored thread on a picture.
 * @param id - Its id.
 * @param anchor - Where it points (merged over a whole-media anchor on V1).
 * @param extra - Other thread fields.
 * @returns The thread.
 */
function thread(id: string, anchor: Partial<MediaAnnotationAnchor>, extra: Partial<MediaAnnotationThread> = {}): MediaAnnotationThread {
  return {
    id,
    resolved: false,
    createdAt: new Date(1_000 + Number(id.replace(/\D/g, '') || 0)),
    metadata: { mediaAnchor: { media: V1, time: null, frame: null, pin: null, marks: [], ...anchor } },
    comments: [{ id: `${id}-c`, userId: 'u', createdAt: new Date(0), updatedAt: new Date(0), body: asCommentBody(id), reactions: [], metadata: {} }],
    ...extra,
  } as MediaAnnotationThread;
}

describe('listMediaAnnotations', () => {
  it('lists only the threads written on the picture the node shows now', () => {
    const threads = [thread('t1', {}), thread('t2', { media: V2 }), thread('t3', { time: { start: 2, end: 2 } })];
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1 }).map((t) => t.id)).toEqual(['t1', 't3']);
    expect(listMediaAnnotations(threads, { kind: 'video', content: V2 }).map((t) => t.id)).toEqual(['t2']);
  });

  it('brings the old picture threads back when the old picture comes back, any number of times', () => {
    const threads = [thread('t1', {}), thread('t2', { media: V2 })];
    const seen = [V1, V2, V1, V2, V1].map((content) => listMediaAnnotations(threads, { kind: 'video', content }).map((t) => t.id));
    expect(seen).toEqual([['t1'], ['t2'], ['t1'], ['t2'], ['t1']]);
  });

  it('lists nothing while the node has no picture', () => {
    expect(listMediaAnnotations([thread('t1', {})], { kind: 'image', content: undefined })).toEqual([]);
  });

  it('puts whole-media notes first, then by start time, then by when they were written', () => {
    const threads = [
      thread('t4', { time: { start: 12, end: 16 } }),
      thread('t2', { time: { start: 3, end: 3 } }),
      thread('t1', {}),
      thread('t3', { time: { start: 3, end: 3 } }),
    ];
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1 }).map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4']);
  });

  it('keeps resolved threads and drops deleted ones and unreadable anchors', () => {
    const threads = [
      thread('t1', {}, { resolved: true }),
      thread('t2', {}, { deletedAt: new Date(5) }),
      thread('t3', {}, { metadata: { mediaAnchor: { media: V1 } } }),
      thread('t4', { pin: { x: 0.5, y: 0.5 } }),
      thread('t5', {}),
    ];
    // t4 is a video pin with no frame: not a valid video anchor.
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1 }).map((t) => t.id)).toEqual(['t1', 't5']);
    expect(openOnly(listMediaAnnotations(threads, { kind: 'video', content: V1 })).map((t) => t.id)).toEqual(['t5']);
  });
});

describe('showsOnPicture', () => {
  const pinned: MediaAnnotationAnchor = { media: V1, time: { start: 12, end: 16 }, frame: 3.2, pin: { x: 0.5, y: 0.5 }, marks: [] };

  it('always shows what is on an image', () => {
    const anchor: MediaAnnotationAnchor = { media: V1, time: null, frame: null, pin: { x: 0, y: 0 }, marks: [] };
    expect(showsOnPicture(anchor, { kind: 'image', playhead: 99, fps: 25, selected: false })).toBe(true);
  });

  it('shows a video pin only on its own frame, not across its range', () => {
    expect(showsOnPicture(pinned, { kind: 'video', playhead: 3.2, fps: 25, selected: false })).toBe(true);
    expect(showsOnPicture(pinned, { kind: 'video', playhead: 3.2 + 0.019, fps: 25, selected: false })).toBe(true);
    expect(showsOnPicture(pinned, { kind: 'video', playhead: 3.24, fps: 25, selected: false })).toBe(false);
    expect(showsOnPicture(pinned, { kind: 'video', playhead: 3.16, fps: 25, selected: false })).toBe(false);
    expect(showsOnPicture(pinned, { kind: 'video', playhead: 14, fps: 25, selected: false })).toBe(false);
  });

  it('shows a selected thread wherever the playhead is', () => {
    expect(showsOnPicture(pinned, { kind: 'video', playhead: 30, fps: 25, selected: true })).toBe(true);
  });

  it('shows nothing for a thread with no pin and no drawing', () => {
    const plain: MediaAnnotationAnchor = { media: V1, time: { start: 3, end: 3 }, frame: null, pin: null, marks: [] };
    expect(showsOnPicture(plain, { kind: 'video', playhead: 3, fps: 25, selected: true })).toBe(false);
  });

  it('shows on exactly one frame of the grid (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000 }), fc.constantFrom(24, 25, 30, 60), (n, fps) => {
        const anchor = { ...pinned, frame: n / fps };
        const shown = [n - 1, n, n + 1].filter((k) => k >= 0).map((k) => showsOnPicture(anchor, { kind: 'video', playhead: k / fps, fps, selected: false }));
        expect(shown.filter(Boolean)).toHaveLength(1);
      }),
    );
  });
});

describe('frames', () => {

  it('takes the frame a presented time shows, at its start', () => {
    expect(frameStartOf(5 * 1001 / 30000 + 1e-7, NTSC)).toBeCloseTo(5 * 1001 / 30000, 12);
    expect(frameStartOf(0, NTSC)).toBe(0);
  });

  it('jumps to the middle of a frame or a neighbour, held to the grid', () => {
    expect(frameSeek(5 * 1001 / 30000, NTSC, 0)).toBeCloseTo(5.5 * 1001 / 30000, 12);
    expect(frameSeek(5 * 1001 / 30000, NTSC, 1)).toBeCloseTo(6.5 * 1001 / 30000, 12);
    expect(frameSeek(0, NTSC, -1)).toBeCloseTo(0.5 * 1001 / 30000, 12);
    expect(frameSeek(299 * 1001 / 30000, NTSC, 1)).toBeCloseTo(299.5 * 1001 / 30000, 12);
  });

  it('lands every step on the frame it names, so a pin made there belongs to it (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 298 }), fc.constantFrom(1, -1), (n, step) => {
        const from = n * 1001 / 30000;
        const target = Math.min(299, Math.max(0, n + step));
        expect(gridFrameCovering(NTSC, frameSeek(from, NTSC, step))).toBe(target);
      }),
    );
  });

  it('nudges a video by one frame and audio by a hundredth of a second', () => {
    expect(nudgeStep('video', 25)).toBeCloseTo(0.04, 10);
    expect(nudgeStep('audio', 25)).toBeCloseTo(0.01, 10);
  });
});

describe('formatAnnotationTime', () => {
  it('writes minutes and seconds to the hundredth', () => {
    expect(formatAnnotationTime(0)).toBe('0:00.00');
    expect(formatAnnotationTime(3.2)).toBe('0:03.20');
    expect(formatAnnotationTime(61.366)).toBe('1:01.37');
    expect(formatAnnotationTime(-1)).toBe('0:00.00');
  });
});

describe('selectionSeek', () => {
  const at = (anchor: Partial<MediaAnnotationAnchor>): MediaAnnotationAnchor => ({ media: V1, time: null, frame: null, pin: null, marks: [], ...anchor });

  it('goes to the start of a range with nothing on the picture', () => {
    expect(selectionSeek(at({ time: { start: 2, end: 5 } }), NTSC)).toBe(2);
  });

  it('goes to the frame a range note\'s pin or drawing is on, which is where it was made', () => {
    const frame = 120 * 1001 / 30000;
    expect(selectionSeek(at({ time: { start: 2, end: 5 }, frame, pin: { x: 0, y: 0 } }), NTSC)).toBeCloseTo(120.5 * 1001 / 30000, 12);
  });

  it('goes to the middle of the frame a point note is drawn on', () => {
    const frame = 5 * 1001 / 30000;
    expect(selectionSeek(at({ time: { start: frame, end: frame }, frame, pin: { x: 0, y: 0 } }), NTSC)).toBeCloseTo(5.5 * 1001 / 30000, 12);
  });

  it('goes to the stored frame of a pin or drawing while the grid is not known yet, whole-media notes included', () => {
    const frame = 120 * 1001 / 30000;
    expect(selectionSeek(at({ time: { start: 2, end: 5 }, frame, pin: { x: 0, y: 0 } }), null)).toBe(frame);
    expect(selectionSeek(at({ frame, pin: { x: 0, y: 0 } }), null)).toBe(frame);
  });

  it('goes to a point with nothing on the picture, and nowhere for a whole-media note', () => {
    expect(selectionSeek(at({ time: { start: 3, end: 3 } }), null)).toBe(3);
    expect(selectionSeek(at({}), NTSC)).toBeUndefined();
  });
});

describe('standsAt (inner#2222 DD 7.2: the playhead at its frame)', () => {
  const at = (anchor: Partial<MediaAnnotationAnchor>): MediaAnnotationAnchor => ({ media: V1, time: null, frame: null, pin: null, marks: [], ...anchor });
  const GRID_30 = { fps: { numerator: 30, denominator: 1 }, frameCount: 300 };

  it('stands at a pin on the first frame when the playhead is at the start, grid known', () => {
    expect(standsAt(at({ frame: 0, pin: { x: 0, y: 0 } }), 0, GRID_30)).toBe(true);
  });

  it('stands at a pin on frame 10 when the playhead shows frame 10, and not when it shows frame 11', () => {
    const pinned = at({ frame: 10 / 30, pin: { x: 0, y: 0 } });
    expect(standsAt(pinned, 10 / 30, GRID_30)).toBe(true);
    expect(standsAt(pinned, 11 / 30, GRID_30)).toBe(false);
  });

  it('stands at a drawing on frame 10 when the playhead shows frame 10', () => {
    expect(standsAt(at({ frame: 10 / 30, marks: [{ id: 'm1', kind: 'pen', color: '#000', size: 1, points: [[0, 0], [0.5, 0.5]] }] }), 10 / 30, GRID_30)).toBe(true);
  });

  it('stands at a pin on its stored frame while the grid is not known', () => {
    expect(standsAt(at({ frame: 0, pin: { x: 0, y: 0 } }), 0, null)).toBe(true);
  });

  it('stands at a timed note with nothing on the picture only at its time', () => {
    expect(standsAt(at({ time: { start: 5, end: 5 } }), 5, GRID_30)).toBe(true);
    expect(standsAt(at({ time: { start: 5, end: 5 } }), 0, GRID_30)).toBe(false);
  });
});

describe('shownSelection', () => {
  it('keeps a selection only while its annotation is shown', () => {
    const shown = listMediaAnnotations([thread('t1', {}), thread('t2', {})], { kind: 'image', content: V1 });
    expect(shownSelection(shown, 't2')).toBe('t2');
    expect(shownSelection(shown, 't9')).toBeNull();
    expect(shownSelection(shown, null)).toBeNull();
  });
});

describe('pictureToolBlockedKey', () => {
  it('says why pins and drawings are not ready on a video, as the video tool panel does', () => {
    expect(pictureToolBlockedKey({ readFailed: true, surfaceFailed: false, failure: null })).toBe('canvas.miniTool.videoUI.sourceUnavailable');
    expect(pictureToolBlockedKey({ readFailed: false, surfaceFailed: true, failure: null })).toBe('canvas.miniTool.videoUI.mediaError');
    expect(pictureToolBlockedKey({ readFailed: false, surfaceFailed: false, failure: 'too_long' })).toBe('canvas.miniTool.videoUI.tooLongToPrepare');
    expect(pictureToolBlockedKey({ readFailed: false, surfaceFailed: false, failure: null })).toBe('canvas.miniTool.videoUI.preparingVideo');
  });
});

describe('missingThreadNotice (inner#2342)', () => {
  it('names a thread on media the node no longer shows as on an earlier version, not deleted', () => {
    const threads = [thread('t1', {}), thread('t2', { media: V2 })];
    expect(missingThreadNotice(threads, 't2', false)).toBe('annotation.mention.earlierMedia');
  });

  it('gives someone who cannot restore it the fact without the step they cannot take', () => {
    const threads = [thread('t1', {}), thread('t2', { media: V2 })];
    expect(missingThreadNotice(threads, 't2', true)).toBe('annotation.mention.earlierMediaReadOnly');
  });

  it('names a deleted or unknown thread as deleted', () => {
    const threads = [thread('t1', {}), thread('t2', { media: V2 }, { deletedAt: new Date(5) })];
    expect(missingThreadNotice(threads, 't2', false)).toBe('annotation.mention.threadGone');
    expect(missingThreadNotice(threads, 'nope', true)).toBe('annotation.mention.threadGone');
  });
});
