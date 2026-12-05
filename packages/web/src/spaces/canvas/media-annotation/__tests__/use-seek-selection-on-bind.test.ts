// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { MediaAnnotationAnchor } from '@breatic/shared';

import { routeBeforeBind, useSeekSelectionOnBind } from '@web/spaces/canvas/media-annotation/use-seek-selection-on-bind';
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

describe('routeBeforeBind', () => {
  it('moves and pauses the element when there is one', () => {
    const element = document.createElement('video');
    // An own stub: a spy on the element would land on the shared prototype and count other files' calls.
    const pause = vi.fn();
    element.pause = pause;
    const plainSeek = vi.fn();
    const player = { read: vi.fn(), apply: vi.fn(), pause: vi.fn() };
    const route = routeBeforeBind(element, plainSeek, player);
    route.seek(4);
    route.pause();
    expect(plainSeek).toHaveBeenCalledWith(4);
    expect(pause).toHaveBeenCalledOnce();
    expect(player.apply).not.toHaveBeenCalled();
    expect(player.pause).not.toHaveBeenCalled();
  });

  // Nothing to move yet: the player keeps the place and whether it plays for the element it binds next.
  it('hands the place and the pause to the player while there is no element', () => {
    const player = { read: () => ({ time: 0, playing: true, muted: true, volume: 0.5 }), apply: vi.fn(), pause: vi.fn() };
    const route = routeBeforeBind(null, vi.fn(), player);
    route.seek(7);
    route.pause();
    expect(player.apply).toHaveBeenCalledWith({ time: 7, playing: true, muted: true, volume: 0.5 });
    expect(player.pause).toHaveBeenCalledOnce();
  });
});
