// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The open panel's audio host lends its player's clock and seek to the panel's time strip (inner#2263 design §5.2); the
 * canvas re-renders only on the host's edges, never on every reported tick.
 */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useCanvasAudioBindings, type CanvasAudioPlayback } from '@web/spaces/canvas/mini-tool/use-canvas-audio-bindings';
import type { MediaPlaybackState } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';

/**
 * A player's report.
 * @param state - What the case sets.
 * @param seek - The player's seek.
 * @returns The report.
 */
function report(state: Partial<MediaPlaybackState>, seek = vi.fn()): CanvasAudioPlayback {
  return { state: { time: 0, playing: false, duration: 6, clock: { element: null, read: () => 0 }, ...state } as MediaPlaybackState, seek };
}

describe('useCanvasAudioBindings', () => {
  it('binds the host\'s player to its time strip and nothing for another node', () => {
    const seek = vi.fn();
    const { result } = renderHook(() => useCanvasAudioBindings('host'));
    act(() => { result.current.onAudioPlayback('other', report({ time: 3 })); });
    expect(result.current.bindings.size).toBe(0);
    act(() => { result.current.onAudioPlayback('host', report({ time: 2 }, seek)); });
    const bound = result.current.bindings.get('host');
    expect(bound?.presentedTime).toBe(2);
    bound?.onSeek?.(4);
    expect(seek).toHaveBeenCalledWith(4);
  });

  it('re-renders on the host\'s edges only, not on each tick while it plays', () => {
    let renders = 0;
    const { result } = renderHook(() => { renders += 1; return useCanvasAudioBindings('host'); });
    act(() => { result.current.onAudioPlayback('host', report({ time: 0 })); });
    act(() => { result.current.onAudioPlayback('host', report({ time: 0, playing: true })); });
    const playing = renders;
    act(() => { result.current.onAudioPlayback('host', report({ time: 1, playing: true })); });
    act(() => { result.current.onAudioPlayback('host', report({ time: 2, playing: true })); });
    expect(renders).toBe(playing);
    act(() => { result.current.onAudioPlayback('host', report({ time: 2.5, playing: false })); });
    expect(renders).toBe(playing + 1);
    expect(result.current.bindings.get('host')?.presentedTime).toBe(2.5);
  });

  it('drops the binding when the host\'s player unmounts', () => {
    const { result } = renderHook(() => useCanvasAudioBindings('host'));
    act(() => { result.current.onAudioPlayback('host', report({ time: 2 })); });
    act(() => { result.current.onAudioPlayback('host', null); });
    expect(result.current.bindings.size).toBe(0);
  });
});
