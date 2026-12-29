// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How big each node already on the canvas is, for a proposal looking for a
 * clear spot (inner#1443). The canvas mounts only what is in view, so a node
 * off screen may never have been measured, or kept a size from before its
 * content changed; the document decides wherever it can.
 */

import { describe, it, expect } from 'vitest';

import type { NodePlacement } from '@web/data/yjs/canvas-space';
import { EMPTY_NODE_SIZE, mediaNodeHeight } from '@web/spaces/canvas/group-geometry';
import { COUNTS_COLUMN_FLOW_DEPTH, COUNTS_COLUMN_FLOW_REACH } from '@web/spaces/canvas/overlay-scale';
import { footprintOf, occupiedRects, textFootprintHeight } from '@web/spaces/canvas/lib/place-flow';

/**
 * One node as the document reports it.
 * @param fields - What differs from an empty image node at the origin.
 * @returns The placement.
 */
const at = (fields: Partial<NodePlacement> & Pick<NodePlacement, 'id'>): NodePlacement => ({
  type: 'image',
  x: 0,
  y: 0,
  ...fields,
});

const noMeasure = (): undefined => undefined;

/** A content node's width once the task counts hung off its right edge are counted. */
const WITH_COUNTS = EMPTY_NODE_SIZE.width + COUNTS_COLUMN_FLOW_REACH;

describe('occupiedRects', () => {
  it('sizes a group by its own frame, whatever was measured, with no room added for task counts', () => {
    const rects = occupiedRects([at({ id: 'g', type: 'group', width: 600, height: 400 })], () => ({
      width: 10,
      height: 10,
    }));
    expect(rects).toEqual([{ x: 0, y: 0, width: 600, height: 400 }]);
  });

  it('leaves notes out', () => {
    expect(occupiedRects([at({ id: 'n', type: 'annotation' })], noMeasure)).toEqual([]);
  });

  it('sizes a picture by its pixels even when the measured size is stale', () => {
    const rects = occupiedRects(
      [at({ id: 'i', type: 'image', mediaWidth: 1080, mediaHeight: 1920 })],
      () => ({ width: EMPTY_NODE_SIZE.width, height: EMPTY_NODE_SIZE.height }),
    );
    expect(rects[0]).toEqual({
      x: 0,
      y: 0,
      width: WITH_COUNTS,
      height: mediaNodeHeight(1080, 1920),
    });
  });

  it('sizes a video that has never been measured by its pixels', () => {
    const rects = occupiedRects([at({ id: 'v', type: 'video', mediaWidth: 1080, mediaHeight: 1920 })], noMeasure);
    expect(rects[0]?.height).toBe(mediaNodeHeight(1080, 1920));
  });

  it('sizes text by what was measured while it still holds the words it was measured with', () => {
    const words = 'word '.repeat(200);
    expect(textFootprintHeight(words)).toBeGreaterThan(333);
    const rects = occupiedRects([at({ id: 't', type: 'text', bodyText: words })], () => ({ width: 288, height: 333, words }));
    expect(rects[0]?.height).toBe(333);
  });

  it('sizes text by its words when they changed since it was measured, longer or shorter', () => {
    for (const words of ['word '.repeat(200), 'short']) {
      const size = footprintOf(at({ id: 't', type: 'text', bodyText: words }), () => ({ width: 288, height: 333, words: 'before' }));
      expect(size.height).toBe(textFootprintHeight(words));
    }
  });

  it('estimates text that has never been measured from its words', () => {
    const words = 'word '.repeat(200);
    const rects = occupiedRects([at({ id: 't', type: 'text', bodyText: words })], noMeasure);
    expect(rects[0]?.height).toBe(textFootprintHeight(words));
  });

  it('gives any other node that has never been measured the standard footprint, as deep as its counts reach', () => {
    const rects = occupiedRects([at({ id: 'a', type: 'audio', x: 5, y: 7 })], noMeasure);
    expect(rects).toEqual([{ x: 5, y: 7, width: WITH_COUNTS, height: Math.max(EMPTY_NODE_SIZE.height, COUNTS_COLUMN_FLOW_DEPTH) }]);
  });

  it('sizes a picture of unknown pixels by what was measured', () => {
    const rects = occupiedRects([at({ id: 'i', type: 'image' })], () => ({ width: 300, height: 400 }));
    expect(rects[0]).toMatchObject({ width: 300 + COUNTS_COLUMN_FLOW_REACH, height: 400 });
  });

  it('reaches below a short node as deep as its task counts can', () => {
    const banner = at({ id: 'b', type: 'image', mediaWidth: 3000, mediaHeight: 1000 });
    expect(mediaNodeHeight(3000, 1000)).toBeLessThan(COUNTS_COLUMN_FLOW_DEPTH);
    expect(occupiedRects([banner], noMeasure)[0]?.height).toBe(COUNTS_COLUMN_FLOW_DEPTH);
  });

  it('leaves room on the right of every content node for its task counts', () => {
    const rects = occupiedRects(
      [
        at({ id: 'i', type: 'image' }),
        at({ id: 'v', type: 'video', mediaWidth: 1920, mediaHeight: 1080 }),
        at({ id: 'a', type: 'audio' }),
        at({ id: 't', type: 'text', bodyText: 'x' }),
      ],
      noMeasure,
    );
    expect(rects.map((r) => r.width)).toEqual([WITH_COUNTS, WITH_COUNTS, WITH_COUNTS, WITH_COUNTS]);
  });
});

describe('footprintOf — what the document says a node draws (inner#1858)', () => {
  /** What a node off screen was last measured at, from before its content changed. */
  const stale = (): { width: number; height: number } => ({ width: 288, height: 777 });

  it('takes a sticky note with no words yet as its pin was measured', () => {
    expect(footprintOf(at({ id: 'n', type: 'annotation', empty: true }), () => ({ width: 28, height: 28 }))).toEqual({ width: 28, height: 28 });
  });

  it('sizes a filled sound, 3D or web node by the box each draws', () => {
    expect(footprintOf(at({ id: 'a', type: 'audio' }), stale)).toEqual({ width: 288, height: 110 });
    expect(footprintOf(at({ id: 'm', type: '3d' }), stale)).toEqual({ width: 288, height: 130 });
    expect(footprintOf(at({ id: 'w', type: 'web' }), stale)).toEqual({ width: 288, height: 194 });
  });

  it('sizes an empty node by the empty box and the border around it, whatever it was measured at', () => {
    for (const type of ['image', 'video', 'audio', '3d']) {
      expect(footprintOf(at({ id: 'e', type, empty: true }), stale), type).toEqual({ width: 288, height: 194 });
    }
  });

  it('never sizes an empty node below the box it draws, even when it knows its picture is a thin strip', () => {
    const strip = { mediaWidth: 3000, mediaHeight: 300, empty: true };
    expect(footprintOf(at({ id: 'i', type: 'image', ...strip }), noMeasure).height).toBe(104);
    expect(footprintOf(at({ id: 'v', type: 'video', ...strip }), noMeasure).height).toBe(194);
  });
});
