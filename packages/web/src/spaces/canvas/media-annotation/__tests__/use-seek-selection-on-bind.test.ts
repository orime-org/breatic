// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { MediaAnnotationAnchor } from '@breatic/shared';

import { seekBeforeBind, useSeekSelectionOnBind } from '@web/spaces/canvas/media-annotation/use-seek-selection-on-bind';
import { frameSeek } from '@web/spaces/canvas/media-annotation/media-annotation-list';

const NTSC = { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 };
const frame = 120 * 1001 / 30000;
const pinned: MediaAnnotationAnchor = { media: 'm', time: { start: 2, end: 5 }, frame, pin: { x: 0, y: 0 }, marks: [] };

describe('useSeekSelectionOnBind', () => {
  // A note selected before the presented picture was bound is gone to once it is, on its grid.
  it('goes to the selected note once the picture is bound, and again once its grid is known', () => {
    const first = vi.fn();
    const view = renderHook(({ bound, grid, seekTo }) => useSeekSelectionOnBind(bound, pinned, grid, seekTo), {
      initialProps: { bound: false, grid: null as typeof NTSC | null, seekTo: first },
    });
    expect(first).not.toHaveBeenCalled();
    view.rerender({ bound: true, grid: null, seekTo: first });
    expect(first).toHaveBeenLastCalledWith(frame);
    const second = vi.fn();
    view.rerender({ bound: true, grid: NTSC, seekTo: second });
    expect(second).toHaveBeenLastCalledWith(frameSeek(frame, NTSC, 0));
  });

  it('does nothing while nothing is selected', () => {
    const seekTo = vi.fn();
    renderHook(() => useSeekSelectionOnBind(true, null, NTSC, seekTo));
    expect(seekTo).not.toHaveBeenCalled();
  });
});

describe('seekBeforeBind', () => {
  it('moves the element when there is one, else hands the place to the player for the element it binds next', () => {
    const plainSeek = vi.fn();
    seekBeforeBind(document.createElement('video'), plainSeek, null, 4);
    expect(plainSeek).toHaveBeenCalledWith(4);
    const player = { read: () => ({ time: 0, playing: false, muted: true, volume: 0.5 }), apply: vi.fn() };
    seekBeforeBind(null, plainSeek, player, 7);
    expect(player.apply).toHaveBeenCalledWith({ time: 7, playing: false, muted: true, volume: 0.5 });
  });
});
