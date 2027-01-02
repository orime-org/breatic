// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video adjust's live preview over the node's player (inner#1615 design 4 and 5): which frame it paints and when,
 * how it keeps up with playback, and what leaves the video itself showing. The drawing is checked in the browser.
 */

import { captureException } from '@sentry/react';
import { act, render, screen } from '@testing-library/react';
import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultAdjustValue, type AdjustValue } from '@breatic/shared';

import { PRESENTED, presentedBundle, presentedDisplay } from '@web/test-utils/video-presentation';
import { canvasSessions } from '@web/stores/canvas-session';
import type { MediaSurfaceBinding, VideoPresentationSource } from '@web/spaces/canvas/video-presentation/types';

type Export = typeof import('@web/spaces/canvas/mini-tool/adjust-export');
const drawing = vi.hoisted(() => ({
  holdVideoFrame: vi.fn(),
  drawHeldFrame: vi.fn(),
  releasePreviewBackend: vi.fn(),
}));
vi.mock('@sentry/react', async (original) => ({ ...(await original<object>()), captureException: vi.fn() }));
vi.mock('@web/spaces/canvas/mini-tool/adjust-export', async (original) => ({ ...(await original<object>()), ...drawing }));

import { NodeVideoAdjustLayer } from '@web/spaces/canvas/mini-tool/NodeVideoAdjustLayer';

const URL = 'https://assets.test.invalid/video/fixture/original.mp4';
/** The node shows the video 640 px wide. */
const BOX = 640;

/** A presented version of a given size, rate and colour. */
function sourceOf(width = 1920, height = 1080, fps = 25, color = { matrix: 'bt709', toneMap: 'none' }, kind: 'native' | 'alpha-packed' = 'native'): VideoPresentationSource {
  const bundle = presentedBundle(URL, { display: presentedDisplay(width, height, fps) });
  return {
    canonicalURL: URL,
    sourceFingerprint: PRESENTED.fingerprint,
    presentation: { ...bundle, plan: { ...bundle.plan, color }, playback: { ...bundle.playback, kind } },
    manifest: kind === 'alpha-packed' ? { colorRect: { x: 0, y: 0, width, height } } : null,
  } as unknown as VideoPresentationSource;
}

/** A player whose frames, pauses and seeks the test drives. */
function playerOf(width = 1920, height = 1080) {
  const element = document.createElement('video');
  const state = { paused: true, presented: 1 as number | null, readable: true };
  Object.defineProperties(element, {
    paused: { get: () => state.paused },
    videoWidth: { value: width },
    videoHeight: { value: height },
    requestVideoFrameCallback: { value: () => 1, configurable: true },
  });
  const listeners = new Set<(mediaTime: number) => void>();
  const repaint = vi.fn(() => state.readable);
  const binding = {
    sourceKey: 'k', sourceEpoch: 1, element, surface: element, container: document.createElement('div'), original: { width, height, duration: 10 },
    getSeekEpoch: () => 0, seek: vi.fn(), play: vi.fn(), pause: vi.fn(), repaint,
    getPresentedFrame: () => (state.presented === null ? null : { sourceKey: 'k', sourceEpoch: 1, seekEpoch: 0, mediaTime: state.presented, surface: element }),
    onDrawn: (listener: (mediaTime: number) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  } as unknown as MediaSurfaceBinding;
  return {
    binding, element, state, repaint, listeners,
    draw: (mediaTime: number) => act(() => { state.presented = mediaTime; listeners.forEach((listener) => listener(mediaTime)); }),
    play: () => act(() => { state.paused = false; element.dispatchEvent(new Event('play')); }),
    pause: () => act(() => { state.paused = true; element.dispatchEvent(new Event('pause')); }),
  };
}

const store = () => canvasSessions.of('').getState();
const NEUTRAL = defaultAdjustValue;
const WARM: AdjustValue = { ...defaultAdjustValue, temperature: 40 };

let frames: Map<number, FrameRequestCallback>;
let nextFrame = 0;
let now = 0;
let setZoom: (zoom: number) => void = () => undefined;

/** Hands the test the canvas zoom. */
function Zoom(): null {
  const api = useStoreApi();
  setZoom = (zoom) => api.setState({ transform: [0, 0, zoom] });
  return null;
}

/** Run the animation frames asked for so far. */
function flush(): void {
  const due = [...frames.values()];
  frames.clear();
  act(() => due.forEach((cb) => cb(0)));
}

/** Let Fabric and the filters arrive. */
async function loaded(): Promise<void> {
  await act(async () => { await vi.dynamicImportSettled(); });
}

const tree = (source: VideoPresentationSource, binding: MediaSurfaceBinding | null): React.JSX.Element => (
  <ReactFlowProvider><Zoom /><NodeVideoAdjustLayer nodeId='n1' source={source} binding={binding} /></ReactFlowProvider>
);
const open = (value: AdjustValue, toolId = 'video.adjust'): void => act(() => store().openMiniTool('n1', toolId, { sourceContent: URL, params: { value } }));
const move = (value: AdjustValue): void => act(() => store().setMiniToolParam('value', value));
const layer = (): HTMLElement => screen.getByTestId('video-adjust-preview');
const shown = (): boolean => !layer().classList.contains('invisible');
/** The size the last copy was asked for. */
const asked = (): { width: number; height: number } => drawing.holdVideoFrame.mock.calls.at(-1)![4] as never;

/** Render the layer with the adjust open. */
async function mount(value: AdjustValue, player = playerOf(), source = sourceOf()) {
  const view = render(tree(source, player.binding));
  open(value);
  await loaded();
  flush();
  return { ...player, source, view };
}

beforeEach(() => {
  canvasSessions.clear();
  frames = new Map();
  now = 0;
  drawing.holdVideoFrame.mockReset().mockImplementation(((_runtime, _surface, _own, natural, size) => ({ size, frame: natural })) as Export['holdVideoFrame']);
  drawing.drawHeldFrame.mockReset();
  drawing.releasePreviewBackend.mockReset();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(BOX);
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++nextFrame, cb); return nextFrame; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('comparing', () => {
  it('gives way to the video while Compare is held, and keeps the sliders', async () => {
    const player = await mount(WARM);
    player.draw(1);
    flush();
    expect(shown()).toBe(true);
    act(() => store().setMiniToolComparing(true));
    expect(shown()).toBe(false);
    player.draw(1.04);
    flush();
    expect(shown()).toBe(false);
    act(() => store().setMiniToolComparing(false));
    expect(shown()).toBe(true);
    expect(store().miniTool!.params.value).toEqual(WARM);
  });
});

describe('opening', () => {
  it('draws nothing for another tool, or a node whose player is not ready', () => {
    const player = playerOf();
    const view = render(tree(sourceOf(), player.binding));
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
    open(WARM, 'video.crop');
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
    open(WARM);
    view.rerender(tree(sourceOf(), null));
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
  });

  it('paints the frame a paused player shows, read back into the surface first', async () => {
    const { repaint, element } = await mount(WARM);
    expect(repaint).toHaveBeenCalledTimes(1);
    expect(drawing.holdVideoFrame).toHaveBeenCalledWith(expect.anything(), element, { width: 1920, height: 1080 }, { width: 1920, height: 1080 }, { width: 640, height: 360 }, expect.any(HTMLCanvasElement));
    expect(drawing.drawHeldFrame).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(true);
  });

  it('shows the video itself while every slider is at zero', async () => {
    const { draw } = await mount(NEUTRAL);
    draw(2);
    expect(drawing.holdVideoFrame).not.toHaveBeenCalled();
    expect(shown()).toBe(false);
  });

  it('waits for the next frame when none can be read yet', async () => {
    const player = playerOf();
    player.state.readable = false;
    await mount(WARM, player);
    expect(shown()).toBe(false);
    player.draw(0);
    expect(shown()).toBe(true);
  });
});

describe('what it paints', () => {
  it.each([
    ['its own matrix', { matrix: 'smpte240m', toneMap: 'none' }, 'smpte240m'],
    ['BT.709 once its HDR was toned down', { matrix: 'bt2020nc', toneMap: 'sdr-bt709' }, 'bt709'],
  ])('adjusts a video in %s', async (_name, color, matrix) => {
    await mount(WARM, playerOf(), sourceOf(1920, 1080, 25, color));
    expect(drawing.drawHeldFrame.mock.calls[0]![2]).toEqual({ size: { width: 1920, height: 1080 }, kind: { matrix, softAlpha: false } });
  });

  it('softens a transparent video’s edges and shows the checkerboard behind it', async () => {
    await mount(WARM, playerOf(), sourceOf(1920, 1080, 25, undefined, 'alpha-packed'));
    expect(drawing.drawHeldFrame.mock.calls[0]![2]).toMatchObject({ kind: { softAlpha: true } });
    expect(layer().style.backgroundImage).toContain('--color-checker-a');
  });

  it('changes the grain with the frame and keeps it while paused', async () => {
    const { draw } = await mount(WARM);
    const seed = (): unknown => drawing.drawHeldFrame.mock.calls.at(-1)![5];
    draw(1);
    const first = seed();
    move({ ...WARM, grain: 30 });
    flush();
    expect(seed()).toBe(first);
    draw(1.04);
    expect(seed()).not.toBe(first);
  });

  it('asks for the pixels the node takes on screen, never past the playback file’s own', async () => {
    await mount(WARM, playerOf(1920, 1080), sourceOf(3840, 2160));
    act(() => setZoom(2));
    flush();
    expect(asked()).toEqual({ width: 1280, height: 720 });
    act(() => setZoom(9));
    flush();
    expect(asked()).toEqual({ width: 1920, height: 1080 });
  });

  // The playback file of an odd-sized video carries a black column or row that makes its sides even.
  it('takes only the picture out of a playback file padded to even sides', async () => {
    const source = sourceOf(641, 361);
    Object.assign(source.presentation.playback, { displayRect: { x: 0, y: 0, width: 641, height: 361 } });
    await mount(WARM, playerOf(642, 362), source);
    expect(drawing.holdVideoFrame.mock.calls[0]![2]).toMatchObject({ width: 641, height: 361 });
    act(() => setZoom(9));
    flush();
    expect(asked()).toMatchObject({ width: 641, height: 361 });
  });

  it('stretches the canvas over the source pixels it spans past the video’s edge', async () => {
    drawing.holdVideoFrame.mockReturnValue({ size: { width: 501, height: 376 }, frame: { width: 1002, height: 752 } });
    await mount(WARM, playerOf(1001, 751), sourceOf(1001, 751));
    expect(parseFloat(layer().style.width)).toBeCloseTo((100 * 1002) / 1001, 6);
    expect(parseFloat(layer().style.height)).toBeCloseTo((100 * 752) / 751, 6);
  });
});

describe('while paused', () => {
  it('filters the frame it holds again as the sliders move, once an animation frame', async () => {
    await mount(WARM);
    drawing.drawHeldFrame.mockClear();
    move({ ...WARM, contrast: 10 });
    move({ ...WARM, contrast: 30 });
    flush();
    expect(drawing.holdVideoFrame).toHaveBeenCalledTimes(1);
    expect(drawing.drawHeldFrame).toHaveBeenCalledTimes(1);
    expect(drawing.drawHeldFrame.mock.calls[0]![4]).toMatchObject({ contrast: 30 });
  });

  it('goes back to the video once every slider is at zero, and on again from there', async () => {
    const { draw } = await mount(WARM);
    move(NEUTRAL);
    expect(shown()).toBe(false);
    // A frame passed by unpainted, so the copy held is no longer the one on screen.
    draw(3);
    move(WARM);
    flush();
    expect(drawing.holdVideoFrame).toHaveBeenCalledTimes(2);
    expect(shown()).toBe(true);
  });

  it('paints the frame a seek brings in the draw’s own task', async () => {
    const { draw } = await mount(WARM);
    drawing.drawHeldFrame.mockClear();
    draw(4);
    expect(drawing.drawHeldFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
  });

  it('reads the frame a seek ends on even when no draw was reported for it, and leaves a playing one to its next frame', async () => {
    const { element, play, draw } = await mount(WARM);
    drawing.holdVideoFrame.mockClear();
    act(() => { element.dispatchEvent(new Event('seeked')); });
    flush();
    expect(drawing.holdVideoFrame).toHaveBeenCalledTimes(1);
    play();
    draw(2);
    drawing.holdVideoFrame.mockClear();
    act(() => { element.dispatchEvent(new Event('seeked')); });
    flush();
    expect(drawing.holdVideoFrame).not.toHaveBeenCalled();
  });

  it('reads the frame again at the new size when the canvas zooms', async () => {
    const { repaint } = await mount(WARM);
    act(() => setZoom(0.5));
    flush();
    expect(repaint).toHaveBeenCalledTimes(2);
    expect(asked().width).toBe(320);
  });
});

describe('while playing', () => {
  it('paints each frame with the sliders as they stand, and only then', async () => {
    const { play, draw } = await mount(WARM);
    play();
    flush();
    drawing.drawHeldFrame.mockClear();
    move({ ...WARM, contrast: 30 });
    flush();
    expect(drawing.drawHeldFrame).not.toHaveBeenCalled();
    draw(1.04);
    expect(drawing.drawHeldFrame.mock.calls[0]![4]).toMatchObject({ contrast: 30 });
    move(NEUTRAL);
    expect(shown()).toBe(false);
    draw(1.08);
    expect(shown()).toBe(false);
  });

  /** Play a second of video, painting so many frames of it. */
  const second = (player: ReturnType<typeof playerOf>, from: number, painted: number): void => {
    for (let i = 0; i <= painted; i++) {
      now += 1000 / painted;
      player.draw(from + i / painted);
    }
  };

  it('halves its size when it paints under four fifths of a second’s frames, and stays there until the pause', async () => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 25));
    act(() => setZoom(3));
    player.play();
    second(player, 0, 10);
    player.draw(1.1);
    expect(asked()).toEqual({ width: 960, height: 540 });
    second(player, 1.2, 25);
    second(player, 2.3, 25);
    expect(asked()).toEqual({ width: 960, height: 540 });
    player.pause();
    flush();
    expect(asked()).toEqual({ width: 1920, height: 1080 });
  });

  it('keeps a portrait video at 270 across', async () => {
    const player = playerOf(1080, 1920);
    await mount(WARM, player, sourceOf(1080, 1920, 25));
    act(() => setZoom(3));
    player.play();
    for (let i = 0; i < 5; i++) second(player, i * 1.2, 5);
    act(() => setZoom(1));
    player.draw(9);
    expect(asked().width).toBe(270);
  });

  it('draws a transparent video at no more pixels than its packed file holds', async () => {
    const source = sourceOf(3840, 2160, 25, undefined, 'alpha-packed');
    Object.assign(source.manifest!, { colorRect: { x: 0, y: 0, width: 1920, height: 1080 } });
    await mount(WARM, playerOf(3840, 2160), source);
    act(() => setZoom(9));
    flush();
    expect(asked()).toEqual({ width: 1920, height: 1080 });
  });

  it('leaves the video alone when its player reports no frames', () => {
    const player = playerOf();
    Object.defineProperty(player.element, 'requestVideoFrameCallback', { value: undefined });
    render(tree(sourceOf(), player.binding));
    open(WARM);
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
  });

  it('does not count the frames played while the sliders changed nothing', async () => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 25));
    act(() => setZoom(3));
    player.play();
    player.draw(0);
    move(NEUTRAL);
    second(player, 0.04, 25);
    move(WARM);
    second(player, 1.08, 25);
    second(player, 2.12, 25);
    expect(asked().width).toBe(1920);
  });

  // A frame decoded before the jump can still arrive after the seek starts.
  it('does not count the time a seek jumps over', async () => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 25));
    act(() => setZoom(3));
    player.play();
    player.draw(0);
    act(() => { player.element.dispatchEvent(new Event('seeking')); });
    player.draw(0.04);
    act(() => { player.element.dispatchEvent(new Event('seeked')); });
    second(player, 6, 25);
    second(player, 7.04, 25);
    expect(asked().width).toBe(1920);
  });

  it('keeps its size at four fifths and over, and counts a high rate as 60', async () => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 120));
    act(() => setZoom(3));
    player.play();
    second(player, 0, 50);
    player.draw(1.1);
    expect(asked().width).toBe(1920);
  });

  it('goes no smaller than 270 on the short side', async () => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 25));
    act(() => setZoom(3));
    player.play();
    for (let i = 0; i < 5; i++) second(player, i * 1.2, 5);
    player.draw(9);
    expect(asked().height).toBe(270);
  });

  it('stays at 270 on the short side when the canvas zooms out after a halving, and at the size on screen below that', async () => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 25));
    act(() => setZoom(3));
    player.play();
    for (let i = 0; i < 5; i++) second(player, i * 1.2, 5);
    act(() => setZoom(1));
    player.draw(9);
    expect(asked().height).toBe(270);
    act(() => setZoom(0.5));
    player.draw(9.04);
    expect(asked().height).toBe(180);
  });

  it.each([
    ['a seek', (player: ReturnType<typeof playerOf>) => player.element.dispatchEvent(new Event('seeking'))],
    ['the browser tab coming back', () => document.dispatchEvent(new Event('visibilitychange'))],
    ['play starting', (player: ReturnType<typeof playerOf>) => player.element.dispatchEvent(new Event('play'))],
  ])('does not count the time across %s', async (_name, happen) => {
    const player = playerOf();
    await mount(WARM, player, sourceOf(1920, 1080, 25));
    act(() => setZoom(3));
    player.play();
    player.draw(0);
    now += 900;
    act(() => { happen(player); });
    player.draw(5);
    now += 200;
    player.draw(5.2);
    player.draw(5.24);
    expect(asked().width).toBe(1920);
  });
});

describe('when it cannot paint', () => {
  const fail = (): void => { drawing.drawHeldFrame.mockImplementation(() => { throw new Error('no context'); }); };
  const recover = (): void => { drawing.drawHeldFrame.mockReset(); };

  it('shows the video, and does not try again at every frame', async () => {
    const { draw } = await mount(WARM);
    fail();
    draw(1);
    expect(shown()).toBe(false);
    recover();
    draw(2);
    expect(drawing.drawHeldFrame).not.toHaveBeenCalled();
  });

  it('reports why once, however often the sliders try again (inner#1558)', async () => {
    vi.mocked(captureException).mockClear();
    const { draw } = await mount(WARM);
    fail();
    draw(1);
    move({ ...WARM, contrast: 5 });
    flush();
    recover();
    expect(captureException).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'no context' }), {
      tags: { area: 'mini_tool', tool: 'video.adjust', step: 'preview' },
    });
  });

  it.each([
    ['a slider moves', () => move({ ...WARM, contrast: 5 })],
    ['the canvas zooms', () => act(() => setZoom(1.5))],
    ['the video pauses', (player: ReturnType<typeof playerOf>) => player.pause()],
  ])('tries again when %s', async (_name, happen) => {
    const player = playerOf();
    await mount(WARM, player);
    fail();
    player.draw(1);
    recover();
    happen(player);
    flush();
    expect(shown()).toBe(true);
  });

  it('tries again when the video plays', async () => {
    const player = playerOf();
    await mount(WARM, player);
    fail();
    player.draw(1);
    recover();
    player.play();
    player.draw(1.04);
    expect(shown()).toBe(true);
  });

  it('tries again on a new player', async () => {
    const { draw, view, source } = await mount(WARM);
    fail();
    draw(1);
    recover();
    view.rerender(tree(source, playerOf().binding));
    flush();
    expect(shown()).toBe(true);
  });
});

describe('letting go', () => {
  it('leaves the player and gives the graphics back when the panel closes', async () => {
    const { listeners } = await mount(WARM);
    move({ ...WARM, contrast: 5 });
    act(() => store().closePanelOn('n1', 'miniTool'));
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
    expect(listeners.size).toBe(0);
    expect(frames.size).toBe(0);
    expect(drawing.releasePreviewBackend).toHaveBeenCalledTimes(1);
  });

  it('shows the video while the player is gone, then the new player’s frame', async () => {
    const { view, source } = await mount(WARM);
    view.rerender(tree(source, null));
    expect(screen.queryByTestId('video-adjust-preview')).toBeNull();
    const next = playerOf();
    view.rerender(tree(source, next.binding));
    await loaded();
    flush();
    expect(next.repaint).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(true);
  });

  it('lets go on a hidden Space tab and paints again once it shows', async () => {
    const player = playerOf();
    const source = sourceOf();
    const inTab = (mode: 'visible' | 'hidden'): React.JSX.Element => <React.Activity mode={mode}>{tree(source, player.binding)}</React.Activity>;
    const view = render(inTab('visible'));
    open(WARM);
    await loaded();
    flush();
    view.rerender(inTab('hidden'));
    expect(player.listeners.size).toBe(0);
    expect(drawing.releasePreviewBackend).toHaveBeenCalledTimes(1);
    view.rerender(inTab('visible'));
    await loaded();
    flush();
    expect(player.repaint).toHaveBeenCalledTimes(2);
    expect(shown()).toBe(true);
  });
});
