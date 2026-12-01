// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { MediaAnnotationAnchor } from '@breatic/shared';

import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import {
  formatAnnotationTime,
  listMediaAnnotations,
  nudgeStep,
  showsOnPicture,
  snapToFrame,
  type MediaAnnotationThread,
} from '@web/spaces/canvas/media-annotation/media-annotation-list';

const V1 = 'https://cdn.example/v1.mp4';
const V2 = 'https://cdn.example/v2.mp4';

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
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1, hideResolved: false }).map((t) => t.id)).toEqual(['t1', 't3']);
    expect(listMediaAnnotations(threads, { kind: 'video', content: V2, hideResolved: false }).map((t) => t.id)).toEqual(['t2']);
  });

  it('brings the old picture threads back when the old picture comes back, any number of times', () => {
    const threads = [thread('t1', {}), thread('t2', { media: V2 })];
    const seen = [V1, V2, V1, V2, V1].map((content) => listMediaAnnotations(threads, { kind: 'video', content, hideResolved: false }).map((t) => t.id));
    expect(seen).toEqual([['t1'], ['t2'], ['t1'], ['t2'], ['t1']]);
  });

  it('lists nothing while the node has no picture', () => {
    expect(listMediaAnnotations([thread('t1', {})], { kind: 'image', content: undefined, hideResolved: false })).toEqual([]);
  });

  it('puts whole-media notes first, then by start time, then by when they were written', () => {
    const threads = [
      thread('t4', { time: { start: 12, end: 16 } }),
      thread('t2', { time: { start: 3, end: 3 } }),
      thread('t1', {}),
      thread('t3', { time: { start: 3, end: 3 } }),
    ];
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1, hideResolved: false }).map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4']);
  });

  it('hides resolved threads on request and always drops deleted ones and unreadable anchors', () => {
    const threads = [
      thread('t1', {}, { resolved: true }),
      thread('t2', {}, { deletedAt: new Date(5) }),
      thread('t3', {}, { metadata: { mediaAnchor: { media: V1 } } }),
      thread('t4', { pin: { x: 0.5, y: 0.5 } }),
      thread('t5', {}),
    ];
    // t4 is a video pin with no frame: not a valid video anchor.
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1, hideResolved: false }).map((t) => t.id)).toEqual(['t1', 't5']);
    expect(listMediaAnnotations(threads, { kind: 'video', content: V1, hideResolved: true }).map((t) => t.id)).toEqual(['t5']);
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
  it('snaps a time to the nearest frame', () => {
    expect(snapToFrame(3.21, 25)).toBeCloseTo(3.2, 10);
    expect(snapToFrame(3.239, 25)).toBeCloseTo(3.24, 10);
    expect(snapToFrame(0, 30)).toBe(0);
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
