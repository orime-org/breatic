// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 restore DD rows `expand-frame.ts moveFrame` and ExpandFrameOverlay's video branch (canvas design §4 expand
 * row: the source and its canvas position stay fixed while the target frame is dragged around it): video expansion moves
 * the frame around the fixed source with `moveFrame`, which sits beside main's `moveSource`. Image expansion keeps main's
 * picture-in-frame move with its shift (§12.2, `9b3e73462e`), pinned in `expand-frame.test.ts`; this file holds only the
 * video cases restored from `614229d2a6^`.
 */

import { describe, expect, it } from 'vitest';

import { UNIT_FRAME, frameForRatio, moveFrame, moveSource, resizeFrame } from '@web/spaces/canvas/mini-tool/expand-frame';

const LANDSCAPE = { width: 1600, height: 1000 };
// Video expansion takes no long-side cap from a model catalog (`cap = Infinity` for `video.expand`).
const NO_CAP = Infinity;

describe('moveFrame (video expansion)', () => {
  it('moves the target in the pointer direction and keeps its size', () => {
    const frame = { x: -0.5, y: 0, width: 2, height: 1 };
    expect(moveFrame(frame, { x: 0.2, y: 0 })).toEqual({ x: -0.3, y: 0, width: 2, height: 1 });
  });

  it('stops the target edges at the complete fixed source', () => {
    const frame = { x: -0.5, y: -0.25, width: 2, height: 1.5 };
    expect(moveFrame(frame, { x: 3, y: -3 })).toEqual({ x: 0, y: -0.5, width: 2, height: 1.5 });
  });

  it('leaves an unexpanded frame on the source', () => {
    expect(moveFrame(UNIT_FRAME, { x: 0.4, y: -0.4 })).toEqual(UNIT_FRAME);
  });

  it('is not the image move, which moves the picture inside the frame the other way', () => {
    const frame = { x: -0.5, y: 0, width: 2, height: 1 };
    expect(moveSource(frame, { x: 0.2, y: 0 })).toEqual({ x: -0.7, y: 0, width: 2, height: 1 });
    expect(moveFrame(frame, { x: 0.2, y: 0 }).x).toBeCloseTo(-0.3, 12);
  });

  it('shifts a locked frame only as far as it takes to keep wrapping the fixed source', () => {
    // The target's top edge reaches the fixed source's top edge.
    const grown = resizeFrame(frameForRatio('9:16', LANDSCAPE, UNIT_FRAME), 'e', { x: 1.5, y: 0.5 }, '9:16', LANDSCAPE, NO_CAP);
    const atTop = moveFrame(grown, { x: 0, y: 10 });
    expect(atTop.y).toBe(0);
    expect(atTop.height).toBe(grown.height);
    const shrunk = resizeFrame(atTop, 'e', { x: 1.1, y: 0.5 }, '9:16', LANDSCAPE, NO_CAP);
    expect(shrunk.height).toBeLessThan(atTop.height);
    expect(shrunk.y).toBe(0);
    expect(shrunk.y + shrunk.height).toBeGreaterThanOrEqual(1);
  });
});
