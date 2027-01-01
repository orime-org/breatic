// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The picture adjust's live preview on the node (inner#1303 §6.1): drawn over
 * the picture while the panel is open, redrawn once a frame as the sliders
 * move. The drawing itself is checked in the browser.
 */

import { act, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const drawing = vi.hoisted(() => ({
  drawAdjustedPreview: vi.fn(
    (): ReturnType<typeof import('@web/spaces/canvas/mini-tool/adjust-export').drawAdjustedPreview> =>
      Promise.resolve({ size: { width: 400, height: 300 }, frame: { width: 400, height: 300 } }),
  ),
  releasePreviewBackend: vi.fn((): void => undefined),
}));
vi.mock('@web/spaces/canvas/mini-tool/adjust-export', () => drawing);
// The node's own picture is not CORS-loaded; the preview draws from a copy that is.
vi.mock('@sentry/react', async (original) => ({ ...(await original<object>()), captureException: vi.fn() }));
const loaded = vi.hoisted(() => ({ el: { tagName: 'IMG', copy: true } as unknown as HTMLImageElement }));
const loader = vi.hoisted(() => ({ prepareCropSource: vi.fn(() => Promise.resolve(loaded.el)) }));
vi.mock('@web/spaces/canvas/crop/crop-export', async (original) => ({ ...(await original<object>()), ...loader }));

import { captureException } from '@sentry/react';
import { defaultAdjustValue } from '@breatic/shared';

import { TRANSPARENCY_BACKDROP } from '@web/spaces/canvas/_shared/checkerboard';
import { cropCanvas, installLayout } from '@web/spaces/canvas/crop/__tests__/crop-harness';
import { canvasSessions } from '@web/stores/canvas-session';

const NODE = { id: 'n1', kind: 'img' as const, src: 'https://cdn/a.png' };

/** The session store the canvas under test reads. */
const store = () => canvasSessions.of('').getState();

/** Frames asked for and not yet run or cancelled, by id. */
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;

beforeEach(() => {
  installLayout();
  canvasSessions.clear();
  drawing.drawAdjustedPreview.mockClear();
  drawing.releasePreviewBackend.mockClear();
  vi.mocked(captureException).mockClear();
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    nextFrame += 1;
    frames.set(nextFrame, cb);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Let the CORS-loaded copy of the picture arrive. */
async function pictureLoaded(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

/** Run the frames asked for so far. */
function flushFrames(): void {
  const due = [...frames.values()];
  frames = new Map();
  act(() => due.forEach((cb) => cb(0)));
}

/**
 * Render the node and open a tool on it.
 * @param toolId - The tool.
 * @param params - Its params.
 * @param zoom - The canvas zoom.
 */
function mount(toolId: string, params: Record<string, unknown>, zoom = 1): void {
  render(cropCanvas([NODE], null, zoom));
  act(() => store().openMiniTool('n1', toolId, { sourceContent: NODE.src, params }));
}

describe('NodeAdjustLayer', () => {
  it('draws the picture through the sliders while the picture adjust is open', async () => {
    mount('image.adjust', { value: { ...defaultAdjustValue, exposure: 20 } });
    await pictureLoaded();
    flushFrames();
    expect(screen.getByTestId('mini-tool-adjust-layer')).toBeInTheDocument();
    expect(drawing.drawAdjustedPreview).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ exposure: 20 }),
      expect.anything(),
    );
  });

  it('reports why the preview cannot be drawn once, however often the sliders move (inner#1558)', async () => {
    const lost = new Error('The filter backend has no WebGL context to draw with');
    drawing.drawAdjustedPreview.mockRejectedValue(lost);
    mount('image.adjust', { value: defaultAdjustValue });
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    act(() => store().setMiniToolParam('value', { ...defaultAdjustValue, contrast: 10 }));
    flushFrames();
    await pictureLoaded();
    drawing.drawAdjustedPreview.mockResolvedValue({ size: { width: 400, height: 300 }, frame: { width: 400, height: 300 } });
    expect(captureException).toHaveBeenCalledExactlyOnceWith(lost, { tags: { area: 'mini_tool', tool: 'image.adjust', step: 'preview' } });
  });

  it('draws from a CORS-loaded copy of the picture, which WebGL takes', async () => {
    mount('image.adjust', { value: { ...defaultAdjustValue, exposure: 20 } });
    await pictureLoaded();
    flushFrames();
    expect(loader.prepareCropSource).toHaveBeenCalledWith({ url: NODE.src, timeSeconds: null });
    expect(drawing.drawAdjustedPreview).toHaveBeenLastCalledWith(loaded.el, expect.anything(), expect.anything(), expect.anything());
  });

  it('redraws once a frame however many times the sliders move', async () => {
    mount('image.adjust', { value: defaultAdjustValue });
    await pictureLoaded();
    flushFrames();
    drawing.drawAdjustedPreview.mockClear();
    // Two renders before the frame runs: the second finds a frame already asked
    // for and leaves its value for it.
    act(() => store().setMiniToolParam('value', { ...defaultAdjustValue, contrast: 10 }));
    act(() => store().setMiniToolParam('value', { ...defaultAdjustValue, contrast: 30 }));
    flushFrames();
    expect(drawing.drawAdjustedPreview).toHaveBeenCalledTimes(1);
    expect(drawing.drawAdjustedPreview).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ contrast: 30 }),
      expect.anything(),
    );
  });

  // A transparent pixel shows the checkerboard the node's own picture stands on,
  // not the unadjusted picture under the layer.
  it('covers the picture under it with the checkerboard', async () => {
    mount('image.adjust', { value: { ...defaultAdjustValue, exposure: 20 } });
    await pictureLoaded();
    const layer = screen.getByTestId('mini-tool-adjust-layer');
    expect(layer).toHaveStyle(TRANSPARENCY_BACKDROP as Record<string, string>);
    expect(layer).not.toHaveClass('bg-card');
  });

  it('gives way to the node’s own picture while Compare is held', async () => {
    mount('image.adjust', { value: { ...defaultAdjustValue, exposure: 20 } });
    await pictureLoaded();
    flushFrames();
    await act(async () => { await Promise.resolve(); });
    const layer = screen.getByTestId('mini-tool-adjust-layer');
    expect(layer).not.toHaveClass('invisible');
    act(() => store().setMiniToolComparing(true));
    expect(layer).toHaveClass('invisible');
    act(() => store().setMiniToolComparing(false));
    expect(layer).not.toHaveClass('invisible');
  });

  it('leaves the picture showing until the first frame is drawn', async () => {
    mount('image.adjust', { value: { ...defaultAdjustValue, exposure: 20 } });
    await pictureLoaded();
    expect(screen.getByTestId('mini-tool-adjust-layer')).toHaveClass('invisible');
    flushFrames();
    await pictureLoaded();
    expect(screen.getByTestId('mini-tool-adjust-layer')).not.toHaveClass('invisible');
  });

  it('leaves the picture showing when its copy fails to load', async () => {
    loader.prepareCropSource.mockReturnValueOnce(Promise.reject(new Error('blocked')));
    mount('image.adjust', { value: { ...defaultAdjustValue, exposure: 20 } });
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    expect(screen.getByTestId('mini-tool-adjust-layer')).toHaveClass('invisible');
  });

  // The layer asks for the pixels the node takes on screen and previewFrame
  // picks the shrink, so zooming in shows what the export does to fine detail.
  it('asks for the size the node shows on screen', async () => {
    mount('image.adjust', { value: { ...defaultAdjustValue, sharpness: 50 } }, 2);
    await pictureLoaded();
    flushFrames();
    const [, size] = drawing.drawAdjustedPreview.mock.calls.at(-1) as unknown as [unknown, { width: number }];
    expect(size.width).toBe(800);
  });

  // Past the picture's own pixels a bigger preview shows nothing more (§6.1).
  it('asks for no more than the picture’s own pixels', async () => {
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(450);
    mount('image.adjust', { value: { ...defaultAdjustValue, sharpness: 50 } }, 2);
    await pictureLoaded();
    flushFrames();
    const [, size] = drawing.drawAdjustedPreview.mock.calls.at(-1) as unknown as [unknown, { width: number }];
    expect(size.width).toBe(600);
  });

  // A canvas that spans source pixels past the picture's edge is stretched by
  // as much, so the picture's own pixels fill the node and the rest is cut off.
  it('stretches the canvas over the source pixels it spans', async () => {
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1001);
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(751);
    drawing.drawAdjustedPreview.mockResolvedValueOnce({ size: { width: 501, height: 376 }, frame: { width: 1002, height: 752 } });
    mount('image.adjust', { value: { ...defaultAdjustValue, sharpness: 50 } });
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    const layer = screen.getByTestId('mini-tool-adjust-layer');
    expect(parseFloat(layer.style.width)).toBeCloseTo((400 * 1002) / 1001, 6);
    expect(parseFloat(layer.style.height)).toBeCloseTo((300 * 752) / 751, 6);
    expect(layer.parentElement).toHaveClass('overflow-hidden');
    expect(layer.parentElement).toHaveStyle({ width: '400px', height: '300px' });
  });

  // A preview past the shared buffer holds a WebGL backend of its own, and
  // the browser grants only a few contexts; the layer with the picture adjust
  // open lets it go when the adjust closes, its Space tab is hidden or the
  // node goes (§6.1).
  it('lets the preview’s own backend go when the panel closes', async () => {
    mount('image.adjust', { value: defaultAdjustValue });
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    expect(drawing.releasePreviewBackend).not.toHaveBeenCalled();
    act(() => store().closePanelOn('n1', 'miniTool'));
    expect(drawing.releasePreviewBackend).toHaveBeenCalledTimes(1);
  });

  it.each(['draws', 'fails'] as const)('lets go of a backend a draw still in flight makes after the panel closes, when it %s', async (outcome) => {
    let finish: (drew: Awaited<ReturnType<typeof drawing.drawAdjustedPreview>>) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    drawing.drawAdjustedPreview.mockReturnValueOnce(
      new Promise((done, refuse) => {
        finish = done;
        fail = refuse;
      }),
    );
    mount('image.adjust', { value: defaultAdjustValue });
    await pictureLoaded();
    flushFrames();
    act(() => store().closePanelOn('n1', 'miniTool'));
    drawing.releasePreviewBackend.mockClear();
    await act(async () => {
      if (outcome === 'draws') finish({ size: { width: 400, height: 300 }, frame: { width: 400, height: 300 } });
      else fail(new Error('drawing buffer smaller than its canvas'));
    });
    expect(drawing.releasePreviewBackend).toHaveBeenCalledTimes(1);
  });

  it('lets the preview’s own backend go when the node goes with its adjust open', async () => {
    const { unmount } = render(cropCanvas([NODE], null, 1));
    act(() => store().openMiniTool('n1', 'image.adjust', { sourceContent: NODE.src, params: { value: defaultAdjustValue } }));
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    unmount();
    expect(drawing.releasePreviewBackend).toHaveBeenCalledTimes(1);
  });

  // Every node that takes edges mounts a layer; one with no picture adjust
  // open holds nothing.
  it('leaves the open preview’s backend alone when another node goes', async () => {
    const other = { id: 'n2', kind: 'img' as const, src: 'https://cdn/b.png' };
    const { rerender } = render(cropCanvas([NODE, other], null, 1));
    act(() => store().openMiniTool('n1', 'image.adjust', { sourceContent: NODE.src, params: { value: defaultAdjustValue } }));
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    rerender(cropCanvas([NODE], null, 1));
    expect(drawing.releasePreviewBackend).not.toHaveBeenCalled();
  });

  // A Space tab hidden with a frame asked for cancels it and lets the
  // preview's backend go; shown again, the sliders still draw.
  it('lets go on a hidden Space tab and draws again once it shows, a frame pending', async () => {
    const shown = (mode: 'visible' | 'hidden'): React.JSX.Element => (
      <React.Activity mode={mode}>{cropCanvas([NODE], null, 1)}</React.Activity>
    );
    const { rerender } = render(shown('visible'));
    act(() => store().openMiniTool('n1', 'image.adjust', { sourceContent: NODE.src, params: { value: defaultAdjustValue } }));
    await pictureLoaded();
    flushFrames();
    await pictureLoaded();
    act(() => store().setMiniToolParam('value', { ...defaultAdjustValue, contrast: 10 }));
    rerender(shown('hidden'));
    expect(drawing.releasePreviewBackend).toHaveBeenCalledTimes(1);
    rerender(shown('visible'));
    await pictureLoaded();
    drawing.drawAdjustedPreview.mockClear();
    flushFrames();
    act(() => store().setMiniToolParam('value', { ...defaultAdjustValue, contrast: 30 }));
    flushFrames();
    expect(drawing.drawAdjustedPreview).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ contrast: 30 }),
      expect.anything(),
    );
  });

  it('draws nothing for another tool', () => {
    mount('image.crop', {});
    flushFrames();
    expect(screen.queryByTestId('mini-tool-adjust-layer')).toBeNull();
    expect(drawing.drawAdjustedPreview).not.toHaveBeenCalled();
  });
});
