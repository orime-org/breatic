// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The crop box of the crop tools inside the node (inner#888 §7.4.1): held in
 * the tool's draft in source pixels and drawn in the node's own pixels.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canvasSessions } from '@web/stores/canvas-session';
import {
  ALPHA_VIDEOS,
  IMG_BOX,
  cropCanvas,
  draw,
  installLayout,
  rectSize,
  relayout,
} from '@web/spaces/canvas/crop/__tests__/crop-harness';
import { presentedDisplay, seedUsablePresentation } from '@web/test-utils/video-presentation';

const NODE = { id: 'n1', kind: 'img' as const, src: 'https://cdn/a.png' };

beforeEach(() => {
  installLayout();
  canvasSessions.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The session store the canvas under test reads. */
const store = () => canvasSessions.of('').getState();

/**
 * Render the node with its picture at 800×600, shown 400×300.
 * @returns The picture.
 */
function mount(): HTMLImageElement {
  render(cropCanvas([NODE], null));
  const img = screen.getByTestId('image-node-img') as HTMLImageElement;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 600 });
  return img;
}

/**
 * Open a tool's panel on the node.
 * @param toolId - The tool.
 * @param params - Its starting params.
 */
function open(toolId: string, params: Record<string, unknown>): void {
  act(() => store().openMiniTool('n1', toolId, { sourceContent: NODE.src, params }));
}

describe('NodeCropLayer for a crop tool', () => {
  it('frames the whole picture until a crop is set, and records the source size', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: null });
    expect(rectSize('mini-tool-crop')).toEqual({ left: 0, top: 0, width: 400, height: 300 });
    expect(store().miniTool?.sourceSize).toEqual({ width: 800, height: 600 });
  });

  it('draws a source-pixel crop at the size the node shows it', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: { x: 200, y: 0, w: 400, h: 300 } });
    expect(rectSize('mini-tool-crop')).toEqual({ left: 100, top: 0, width: 200, height: 150 });
  });

  it('writes a drawn box back in source pixels', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: null });
    draw({ x: 150, y: 100 }, { x: 250, y: 180 }, 'mini-tool-crop');
    expect(store().miniTool?.params.rect).toEqual({ x: 100, y: 100, w: 200, h: 160 });
  });

  // The shared selection frame's stylesheet rounds the handles under `selection-frame-free` and squares them under
  // `selection-frame-locked` (inner#2263).
  it('rounds the handles while the box is free and squares them under a ratio', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: null });
    expect(document.querySelector('.selection-frame-free')).not.toBeNull();
    act(() => store().setMiniToolParam('aspect', '1:1'));
    expect(document.querySelector('.selection-frame-free')).toBeNull();
    expect(document.querySelector('.selection-frame-locked')).not.toBeNull();
  });

  it('holds a drawn box to the chosen ratio', () => {
    mount();
    open('image.crop', { aspect: '1:1', rect: null });
    const layer = screen.getByTestId('mini-tool-crop-layer');
    fireEvent.pointerDown(layer, { clientX: 110, clientY: 60, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 260, clientY: 180, pointerId: 1 });
    const r = rectSize('mini-tool-crop');
    expect(r.width).toBe(r.height);
  });

  it('drops a box too small to crop back to the whole picture', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: { x: 0, y: 0, w: 400, h: 300 } });
    const layer = screen.getByTestId('mini-tool-crop-layer');
    fireEvent.pointerDown(layer, { clientX: 150, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 151, clientY: 101, pointerId: 1 });
    fireEvent.pointerUp(layer, { pointerId: 1 });
    expect(store().miniTool?.params.rect).toBeNull();
  });

  // Design §5.4.1: a box that cannot crop is cleared on release, a line with no height included.
  it('drops a drawn line with no height back to the whole picture', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: { x: 0, y: 0, w: 400, h: 300 } });
    const layer = screen.getByTestId('mini-tool-crop-layer');
    fireEvent.pointerDown(layer, { clientX: 150, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 250, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(layer, { pointerId: 1 });
    expect(store().miniTool?.params.rect).toBeNull();
  });

  it('keeps the crop when the bare picture is pressed without a drag', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: { x: 0, y: 0, w: 400, h: 300 } });
    const layer = screen.getByTestId('mini-tool-crop-layer');
    fireEvent.pointerDown(layer, { clientX: 450, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(layer, { pointerId: 1 });
    expect(store().miniTool?.params.rect).toEqual({ x: 0, y: 0, w: 400, h: 300 });
  });

  // The source changed under the panel and the draft was reset: a pointer
  // still held from before cannot write the old box back onto the new source.
  it('ends a drag when the box is written by the panel', () => {
    mount();
    open('image.crop', { aspect: 'free', rect: null });
    const layer = screen.getByTestId('mini-tool-crop-layer');
    fireEvent.pointerDown(layer, { clientX: 150, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 250, clientY: 180, pointerId: 1 });
    act(() => store().resetMiniToolSource('https://cdn/a.png', { rect: null }));
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    expect(store().miniTool?.params.rect).toBeNull();
  });

  it('shows nothing until the picture reports its size', async () => {
    render(cropCanvas([NODE], null));
    open('image.crop', { aspect: 'free', rect: null });
    expect(screen.queryByTestId('mini-tool-crop-layer')).toBeNull();
    expect(store().miniTool?.sourceSize).toBeNull();
    const img = screen.getByTestId('image-node-img');
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 600 });
    await relayout();
    expect(screen.getByTestId('mini-tool-crop-layer')).toBeInTheDocument();
  });

  it('follows the node as its shown size changes', async () => {
    mount();
    open('image.crop', { aspect: 'free', rect: { x: 200, y: 0, w: 400, h: 300 } });
    IMG_BOX.width = 200;
    IMG_BOX.height = 150;
    await relayout();
    expect(rectSize('mini-tool-crop')).toEqual({ left: 50, top: 0, width: 100, height: 75 });
  });

  it('is not drawn for a tool without a crop, during a pick, or on another node', () => {
    mount();
    open('image.rotate', { orient: { rotate: 0, flipX: false, flipY: false } });
    expect(screen.queryByTestId('mini-tool-crop-layer')).toBeNull();
    open('image.crop', { aspect: 'free', rect: null });
    act(() => store().startMiniToolSlotPick('n1', 'image'));
    expect(screen.queryByTestId('mini-tool-crop-layer')).toBeNull();
    act(() => store().openMiniTool('other', 'image.crop', { sourceContent: 'x', params: {} }));
    expect(screen.queryByTestId('mini-tool-crop-layer')).toBeNull();
  });
});

describe('NodeCropLayer for the video crop tool on a transparent video (frames-split §7.8)', () => {
  it('measures the box on the display canvas and writes a drawn box back in source pixels', () => {
    const ALPHA = { id: 'n1', kind: 'alpha-video' as const, src: 'https://cdn/alpha.webm' };
    render(cropCanvas([ALPHA], null));
    const video = ALPHA_VIDEOS.get(ALPHA.src)!;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 800 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 600 });
    act(() => store().openMiniTool('n1', 'video.crop', { sourceContent: ALPHA.src, params: { aspect: 'free', rect: null } }));
    expect(rectSize('mini-tool-crop')).toEqual({ left: 0, top: 0, width: 400, height: 300 });
    draw({ x: 150, y: 100 }, { x: 250, y: 180 }, 'mini-tool-crop');
    expect(store().miniTool?.params.rect).toEqual({ x: 100, y: 100, w: 200, h: 160 });
  });
});

describe('NodeCropLayer for the video crop tool with no selected version (frames-split §7.8 geometry reads)', () => {
  it('frames the source in its registered size, not the played original\'s, so a container crop the browser ignores is not counted', () => {
    const VIDEO = { id: 'n1', kind: 'video' as const, src: 'https://cdn/crop.mkv', width: 156, height: 94 };
    render(cropCanvas([VIDEO], null));
    const video = screen.getByTestId('media-element') as HTMLVideoElement;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 160 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 96 });
    act(() => store().openMiniTool('n1', 'video.crop', { sourceContent: VIDEO.src, params: { aspect: 'free', rect: null } }));
    expect(store().miniTool?.sourceSize).toEqual({ width: 156, height: 94 });
  });
});

describe('NodeCropLayer for the video crop tool with a selected version (frames-split §7.8 geometry reads)', () => {
  it('frames the source in the selected version\'s display, over the size the upload was registered at', () => {
    const VIDEO = { id: 'n1', kind: 'video' as const, src: 'https://cdn/dvd.mp4', content: 'https://cdn/dvd.mp4', width: 640, height: 480 };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedUsablePresentation(client, '', VIDEO.content, { display: presentedDisplay(853, 480) });
    render(<QueryClientProvider client={client}>{cropCanvas([VIDEO], null)}</QueryClientProvider>);
    const video = screen.getByTestId('media-element') as HTMLVideoElement;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 853 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 480 });
    act(() => store().openMiniTool('n1', 'video.crop', { sourceContent: VIDEO.src, params: { aspect: 'free', rect: null } }));
    expect(store().miniTool?.sourceSize).toEqual({ width: 853, height: 480 });
  });
});
