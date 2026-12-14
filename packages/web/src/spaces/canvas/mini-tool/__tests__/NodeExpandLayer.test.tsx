// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The expand frame (inner#1303 §6.3): handles grow the frame past the
 * picture, and once grown the picture can be moved inside it. The node sits at
 * the canvas's origin, which is on screen at 100,50, so its picture shows
 * 400×300 at 100,50; the source is 1600×1000 pixels. The frame is drawn in the
 * canvas's viewport, the cover in the node. The frame is the shared selection frame (inner#2263): its handles are
 * react-moveable's, driven here through the Moveable test double, and its rect sits in the moved picture's layer.
 */

import type { ModelCatalog, ModelEntry } from '@breatic/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ViewportPortal, useReactFlow, type Node, type ReactFlowInstance } from '@xyflow/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { modelsApi } from '@web/data/api';
import { cropCanvas, installLayout } from '@web/spaces/canvas/crop/__tests__/crop-harness';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { ExpandFrameOverlay } from '@web/spaces/canvas/mini-tool/ExpandFrameOverlay';
import { canvasSessions } from '@web/stores/canvas-session';
import { UNIT_FRAME } from '@web/stores/expand-draft';
import { gesture, pointerGesture, resetMoveableMock } from '@web/spaces/timeline/__tests__/helpers/moveable-mock';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);

const NODE = { id: 'n1', kind: 'img' as const, src: 'https://cdn/a.png' };

/** The session store the canvas under test reads. */
const store = () => canvasSessions.of('').getState();

/** The catalog with the expand tool's model, whose longest side is 12288. */
const CATALOG = {
  image: [{ name: 'bria-genfill', mode: ['expand'], max_output_side: 12288, params: {} } as unknown as ModelEntry],
  video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1,
} as unknown as ModelCatalog;

/** The query cache the frame reads the model's cap from; seeded with {@link CATALOG}. */
let client: QueryClient;

beforeEach(() => {
  installLayout();
  canvasSessions.clear();
  resetMoveableMock();
  // The catalog arrives only when a test puts it in the cache.
  vi.spyOn(modelsApi, 'list').mockReturnValue(new Promise(() => {}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(modelCatalogQuery().queryKey, CATALOG);
});

afterEach(() => {
  vi.restoreAllMocks();
  nodeMenu.mockClear();
});

/** The canvas instance, for a test that pans or zooms mid-drag. */
let flowApi: ReactFlowInstance | null = null;

/**
 * Hands the test the canvas instance.
 * @returns Nothing.
 */
function GrabFlow(): null {
  flowApi = useReactFlow();
  return null;
}

/** What a right-click on the frame hands the canvas's node menu. */
const nodeMenu = vi.fn<(event: React.MouseEvent, node: Node) => void>();

/**
 * The canvas with the node and the frame drawn in its viewport.
 * @param zoom - The canvas zoom.
 * @param snapToGrid - Whether the canvas snaps nodes to its grid.
 * @returns The tree.
 */
const canvas = (zoom = 1, snapToGrid = false) => (
  <QueryClientProvider client={client}>
    {cropCanvas(
      [NODE],
      <>
        <ViewportPortal>
          <ExpandFrameOverlay onNodeContextMenu={nodeMenu} />
        </ViewportPortal>
        <GrabFlow />
      </>,
      zoom,
      { x: 100, y: 50 },
      { snapToGrid, snapGrid: [24, 24] },
    )}
  </QueryClientProvider>
);

/**
 * Render the node and open the expand tool on it.
 * @param toolId - The tool.
 * @param zoom - The canvas zoom.
 * @returns What render gives.
 */
function mount(toolId = 'image.expand', zoom = 1, snapToGrid = false): ReturnType<typeof render> {
  const view = render(canvas(zoom, snapToGrid));
  act(() => {
    store().openMiniTool('n1', toolId, { sourceContent: NODE.src, params: {} });
    store().setMiniToolSourceSize({ width: 1600, height: 1000 });
  });
  return view;
}

/**
 * Drag with the left button from one screen point to another.
 * @param target - What is pressed.
 * @param from - Where it starts.
 * @param to - Where it ends.
 */
function drag(target: Element, from: [number, number], to: [number, number]): void {
  fireEvent.pointerDown(target, { clientX: from[0], clientY: from[1], button: 0, pointerId: 1 });
  fireEvent.pointerMove(target, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(target, { clientX: to[0], clientY: to[1], pointerId: 1 });
}

/**
 * The frame's left edge on the canvas: its layer, at the moved picture, plus the rect inside it.
 * @returns The left in canvas pixels.
 */
function frameLeft(): number {
  return parseFloat(screen.getByTestId('mini-tool-expand-layer').style.left) + parseFloat(screen.getByTestId('mini-tool-expand-rect').style.left);
}

/**
 * Pulls the east or west handle until that edge of the frame sits at the given place, in the moved picture's pixels: the
 * pointer goes there on screen (the 100,50 pan plus the picture's shift), as a mouse on the handle would.
 * @param side - The handle.
 * @param edge - Where the pulled edge goes.
 */
function pull(side: 'e' | 'w', edge: number): void {
  const shifted = parseFloat(screen.getByTestId('mini-tool-expand-layer').style.left);
  const direction = side === 'e' ? [1, 0] as const : [-1, 0] as const;
  const at = [100 + shifted + edge, 200] as const;
  pointerGesture.resizeStart(direction, at);
  pointerGesture.resize(direction, at);
  pointerGesture.resizeEnd();
}

describe('NodeExpandLayer', () => {
  it('shows a frame at the picture only while the expand tool is open', () => {
    mount('image.crop');
    expect(screen.queryByTestId('mini-tool-expand-rect')).toBeNull();
    act(() => {
      store().openMiniTool('n1', 'image.expand', { sourceContent: NODE.src, params: {} });
      store().setMiniToolSourceSize({ width: 1600, height: 1000 });
    });
    expect(frameLeft()).toBe(0);
    expect(screen.getByTestId('mini-tool-expand-rect').style.width).toBe('400px');
  });

  // The handles stop at the long-side cap (A5), so there is no frame to drag
  // until the model's catalog entry has said what the cap is.
  it('draws no frame until the cap is known', async () => {
    client.removeQueries({ queryKey: modelCatalogQuery().queryKey });
    render(canvas(1, false));
    act(() => {
      store().openMiniTool('n1', 'image.expand', { sourceContent: NODE.src, params: {} });
      store().setMiniToolSourceSize({ width: 1600, height: 1000 });
    });
    expect(screen.queryByTestId('mini-tool-expand-rect')).toBeNull();
    act(() => client.setQueryData(modelCatalogQuery().queryKey, CATALOG));
    expect(await screen.findByTestId('mini-tool-expand-rect')).toBeTruthy();
  });

  // The canvas unmounts a node whose own box is off screen, while the frame
  // reaches past it: the frame is drawn in the viewport, outside the node.
  it('draws the frame in the canvas’s viewport, outside the node', () => {
    mount();
    const frame = screen.getByTestId('mini-tool-expand-rect');
    expect(frame.closest('.react-flow__node')).toBeNull();
    expect(frame.closest('.react-flow__viewport-portal')).not.toBeNull();
    expect(screen.getByTestId('mini-tool-expand-cover').closest('.react-flow__node')).not.toBeNull();
  });

  it('keeps the frame and the moved picture where they were when the canvas is drawn again', () => {
    const { unmount } = mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    const left = frameLeft();
    unmount();
    render(canvas());
    expect(frameLeft()).toBe(left);
    expect(store().miniTool?.expand?.frame).toEqual({ x: -0.6, y: 0, width: 2, height: 1 });
  });

  it('keeps the canvas marquee and node clicks off its frame', () => {
    mount();
    expect(screen.getByTestId('mini-tool-expand-layer')).toHaveClass('nokey');
    const reached = vi.fn();
    document.addEventListener('click', reached);
    fireEvent.click(screen.getByTestId('mini-tool-expand-rect'), { metaKey: true });
    document.removeEventListener('click', reached);
    // React stops it at the frame: nothing above it, the node included, sees it.
    expect(reached).not.toHaveBeenCalled();
  });

  it('grows the frame from a handle past the picture', () => {
    mount();
    pull('e', 600);
    expect(store().miniTool?.expand?.frame).toEqual({ x: 0, y: 0, width: 1.5, height: 1 });
  });

  // The frame's own writes, which the store copies, do not count as a write made elsewhere: the gesture goes on.
  it('follows a handle through every move of one gesture', () => {
    mount();
    pointerGesture.resizeStart([1, 0], [500, 200]);
    pointerGesture.resize([1, 0], [300, 200]);
    expect(store().miniTool?.expand?.frame.width).toBe(1);
    pointerGesture.resize([1, 0], [700, 200]);
    pointerGesture.resize([1, 0], [800, 200]);
    pointerGesture.resizeEnd();
    expect(store().miniTool?.expand?.frame).toEqual({ x: 0, y: 0, width: 1.75, height: 1 });
  });

  // The handle stops at the long side the model's catalog entry gives (A5).
  it('stops a handle at the long side the model’s catalog entry gives', () => {
    const capped = { ...CATALOG, image: [{ ...CATALOG.image[0]!, max_output_side: 2000 }] } as ModelCatalog;
    client.setQueryData(modelCatalogQuery().queryKey, capped);
    mount();
    pull('e', 800);
    expect(store().miniTool?.expand?.frame.width).toBeCloseTo(2000 / 1600, 9);
  });

  it('moves the picture inside a grown frame and keeps the frame’s size', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    expect(store().miniTool?.expand?.frame).toEqual({ x: -0.6, y: 0, width: 2, height: 1 });
  });

  it('puts a moved picture back over the node when a ratio rewrites the frame', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    act(() => store().setExpand({ frame: { x: -0.25, y: 0, width: 1.5, height: 1 }, ratio: '16:9' }));
    // The frame wraps the picture where the node shows it: the picture's copy
    // sits at the node's own picture, 0px from it (−100 + the 1px border + 99).
    expect(frameLeft()).toBe(-100);
    expect(screen.getByTestId('mini-tool-expand-source').style.left).toBe('99px');
  });

  // The node's own picture stays where it is while its copy moves in the
  // frame; a frame shrunk off that spot must not let it show beside the copy.
  it('covers the node\'s own picture wherever the frame is', () => {
    mount();
    act(() => store().setExpand({ frame: { x: 0, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [200, 150], [400, 150]);
    pull('w', 100);
    expect(frameLeft()).toBeGreaterThan(0);
    const cover = screen.getByTestId('mini-tool-expand-cover');
    expect([cover.style.left, cover.style.top, cover.style.width, cover.style.height]).toEqual(['0px', '0px', '400px', '300px']);
  });

  it('keeps a moved picture where it is when Free leaves the frame as it was', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: '16:9' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    const left = frameLeft();
    act(() => store().setExpand({ frame: store().miniTool!.expand!.frame, ratio: 'free' }));
    expect(frameLeft()).toBe(left);
  });

  it('starts a new opening with the picture over the node', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    // Pull both sides back in to the picture: the frame is the picture's size again.
    pull('w', 460);
    pull('e', -740);
    expect(store().miniTool?.expand?.frame).toEqual(UNIT_FRAME);
    act(() => {
      store().closeActivePanel();
      store().openMiniTool('n1', 'image.expand', { sourceContent: NODE.src, params: {} });
      store().setMiniToolSourceSize({ width: 1600, height: 1000 });
    });
    expect(frameLeft()).toBe(0);
  });

  // An arrow moves the source as a drag does: ArrowRight takes it right inside the frame, 0.5% of the picture.
  it('moves the source inside a grown frame with an arrow, in the arrow’s direction', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    fireEvent.keyDown(screen.getByTestId('mini-tool-expand-frame'), { key: 'ArrowRight' });
    expect(store().miniTool?.expand?.shift.x).toBeCloseTo(0.005, 9);
    expect(store().miniTool?.expand?.frame.x).toBeCloseTo(-0.505, 9);
  });

  it('does not move the picture while the frame is the picture itself', () => {
    mount();
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    expect(store().miniTool?.expand?.frame).toEqual(UNIT_FRAME);
  });

  it('ends a drag when something else writes the frame', () => {
    mount();
    gesture.resizeStart([1, 0]);
    act(() => store().setExpand({ frame: UNIT_FRAME, ratio: '1:1' }));
    gesture.resize([600, 300], [1, 0], [0, 0]);
    expect(store().miniTool?.expand).toMatchObject({ frame: UNIT_FRAME, ratio: '1:1' });
  });

  // The handles follow the pointer, not the grid nodes snap to.
  it('grows the frame by exactly the handle’s move with grid snapping on', () => {
    mount('image.expand', 1, true);
    pull('e', 410);
    expect(store().miniTool?.expand?.frame.width).toBeCloseTo(1.025, 9);
  });

  // The picture point the pointer took keeps under it when the canvas zooms
  // mid-drag: the move is measured on the canvas, not on the screen.
  it('keeps the grabbed picture point under the pointer when the canvas zooms mid-drag', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    const source = screen.getByTestId('mini-tool-expand-source');
    fireEvent.pointerDown(source, { clientX: 300, clientY: 200, button: 0, pointerId: 1 });
    act(() => {
      void flowApi?.setViewport({ x: 100, y: 50, zoom: 2 });
    });
    fireEvent.pointerMove(source, { clientX: 320, clientY: 200, pointerId: 1 });
    // Grabbed at canvas x 200; the pointer now sits at canvas x (320 - 100) / 2 = 110.
    expect(store().miniTool?.expand?.shift.x).toBeCloseTo(-90 / 400, 9);
  });

  // A drag the panel closed under (the host deleted while the button is held)
  // ends with the opening; the next opening's handles answer.
  it('drops a drag cut short by closing the panel, so the next opening drags', () => {
    mount();
    gesture.resizeStart([1, 0]);
    act(() => store().closeActivePanel());
    act(() => {
      store().openMiniTool('n1', 'image.expand', { sourceContent: NODE.src, params: {} });
      store().setMiniToolSourceSize({ width: 1600, height: 1000 });
    });
    pull('w', -100);
    expect(store().miniTool?.expand?.frame.x).toBeCloseTo(-0.25, 9);
  });

  // A source reset that leaves the frame at the picture takes the frame off
  // the page under a held handle; a frame not drawn has no drag, so the
  // handles answer once it is back and a pointer only passing over moves nothing.
  it('drops a drag whose frame was taken off the page by a source reset', () => {
    mount();
    gesture.resizeStart([1, 0]);
    act(() => store().resetMiniToolSource(NODE.src, {}));
    act(() => {
      store().setMiniToolSourceSize({ width: 1600, height: 1000 });
    });
    const before = store().miniTool?.expand?.frame;
    gesture.resize([600, 300], [-1, 0], [300, 0]);
    expect(store().miniTool?.expand?.frame).toEqual(before);
    pull('w', -100);
    expect(store().miniTool?.expand?.frame.x).toBeCloseTo(-0.25, 9);
  });

  // §6.3: the copy sits at the picture's own place; the frame's border is
  // drawn around it, not under its top-left corner.
  it('draws the picture copy at the node picture’s place, inside the border', () => {
    mount();
    const source = screen.getByTestId('mini-tool-expand-source');
    expect([source.style.left, source.style.top]).toEqual(['-1px', '-1px']);
  });

  // §6.2: a tool layer keeps the node's menu, as it does inside the node.
  // Moveable's handles sit inside the frame's layer, which takes the right-click.
  it.each(['mini-tool-expand-rect', 'mini-tool-expand-layer'])(
    'opens the host node’s menu on a right-click on %s',
    (testId) => {
      mount();
      fireEvent.contextMenu(screen.getByTestId(testId));
      // The menu handler decides the browser's own menu, as it does on the node.
      expect(nodeMenu).toHaveBeenCalledOnce();
      expect(nodeMenu.mock.calls[0]?.[1]).toMatchObject({ id: 'n1' });
    },
  );

  it('keeps presses inside the frame off the canvas', () => {
    mount();
    expect(screen.getByTestId('mini-tool-expand-layer')).toHaveClass('nodrag', 'nopan');
  });
  // The key pulls the right edge in the frame's own space, the same space a handle's pointer is read in.
  it('grows the frame with Ctrl and an arrow after the picture moved inside it', () => {
    mount();
    act(() => store().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' }));
    drag(screen.getByTestId('mini-tool-expand-source'), [300, 200], [340, 200]);
    fireEvent.keyDown(screen.getByTestId('mini-tool-expand-frame'), { key: 'ArrowRight', ctrlKey: true });
    const frame = store().miniTool?.expand?.frame;
    expect(frame?.x).toBeCloseTo(-0.6, 9);
    expect(frame?.width).toBeCloseTo(2.005, 9);
  });
});
