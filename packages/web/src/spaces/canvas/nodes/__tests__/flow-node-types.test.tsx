// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { ReactFlowProvider, useStoreApi, type NodeProps } from '@xyflow/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type * as Y from 'yjs';

import { _resetForTests } from '@web/data/yjs/manager';
import { addNode, getTextBody } from '@web/data/yjs/canvas-space';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { resetPreviewRecords } from '@web/lib/preview-src';
import { CanvasActionsContext } from '@web/spaces/canvas/canvas-actions';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { FLOW_NODE_TYPES } from '@web/spaces/canvas/nodes/flow-node-types';
import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { NODE_TYPE_LIST } from '@web/spaces/canvas/nodes/registry';

import type { TextNodeView } from '@web/data/yjs/node-view';


const PID = 'p1';
const SID = 's1';

describe('FLOW_NODE_TYPES', () => {
  it('exposes a ReactFlow component for every node kind', () => {
    NODE_TYPE_LIST.forEach((kind) => {
      expect(typeof FLOW_NODE_TYPES[kind]).toBe('function');
    });
  });

  it('keys match the registry kind list exactly', () => {
    expect(Object.keys(FLOW_NODE_TYPES).sort()).toEqual(
      [...NODE_TYPE_LIST].sort(),
    );
  });

  // Critical path (collaborative rename): the flow wrapper is the only layer
  // that knows ReactFlow's node id, so it must bind the header's rename to
  // `renameNode(thisNodeId, name)`. Proves the id reaches the canvas action.
  it('binds the name header rename to the node id via CanvasActions', () => {
    const renameNode = vi.fn();
    const Text = FLOW_NODE_TYPES.text;
    const data: TextNodeView = {
      handling: false,
      name: 'Old',
    };
    render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider value={{ renameNode, deleteEdge: () => undefined,
          activateNodeUpload: () => undefined, commitGroupResize: () => undefined,
          reportGroupResize: () => undefined, beginGroupResize: () => undefined, }}>
          <Text {...({ id: 'n1', type: 'text', data, selected: false } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    fireEvent.doubleClick(screen.getByTestId('node-header-name'));
    const input = screen.getByTestId('node-header-input');
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(renameNode).toHaveBeenCalledWith('n1', 'Renamed');
  });

  // xyflow starts a node drag one pixel into a press, so a count without
  // `nodrag` slides the node under the cursor and writes a new position into
  // the shared document while the user is opening a list.
  it('keeps a press on the counts from dragging the node', () => {
    renderImage({
      handling: false,
      name: 'N',
      content: 'https://cdn.invalid/a.png',
      taskCounts: { running: 1, done: 0, failed: 0, expired: 0 },
    });

    // Asked for by the class rather than by counting levels: what matters is
    // that a press on a count lands inside a `nodrag`, whatever the wrapping
    // above it looks like.
    expect(
      screen.getByTestId('task-count-running').closest('.nodrag'),
    ).not.toBeNull();
  });

  it('lets the pane have the strip back when a node carries no task', () => {
    // A node nobody has uploaded to draws no column at all, so the strip
    // beside it is bare canvas: a marquee or a pane drag can begin in it.
    renderImage({
      handling: false,
      name: 'N',
      content: 'https://cdn.invalid/a.png',
    });

    expect(screen.queryByTestId('node-task-counts')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^task-count-/)).toHaveLength(0);
  });

  // Critical path (collaborative text edit): the flow wrapper is the only layer
  // that knows ReactFlow's node id, and a text node needs it to find its own
  // body among all the bodies on the board. This used to be proved through the
  // inline-edit commit, which no longer exists — the editor writes to the
  // shared fragment directly — so it is proved where the id now travels: the
  // node renders ITS body and not a neighbour's.
  it('gives a text node the id it needs to find its own body', () => {
    _resetForTests();
    for (const [id, text] of [
      ['n1', 'belongs to n1'],
      ['n2', 'belongs to n2'],
    ] as ReadonlyArray<readonly [string, string]>) {
      addNode(PID, SID, {
        id,
        type: 'text',
        position: { x: 0, y: 0 },
        data: {
          name: 'N',
          createdAt: 1,
          createdBy: 'u',
          locked: false,
          attachments: [],
        },
      });
      writePlainTextIntoBody(getTextBody(PID, SID, id) as Y.XmlFragment, text);
    }

    const Text = FLOW_NODE_TYPES.text;
    const data: TextNodeView = { handling: false, name: 'N' };
    render(
      <ReactFlowProvider>
        <CanvasContext.Provider
          value={{
            projectId: PID,
            spaceId: SID,
            readOnly: false,
            myRole: 'editor',
            caretProvider: null,
          }}
        >
          <Text {...({ id: 'n2', type: 'text', data, selected: false } as unknown as NodeProps)} />
        </CanvasContext.Provider>
      </ReactFlowProvider>,
    );

    expect(screen.getByTestId('text-node-body')).toHaveTextContent('belongs to n2');
  });

  // Both connection handles must paint ABOVE the node body, else the one
  // rendered BEFORE the body has its inner half covered by the body's surface
  // and reads as a half-circle (the reported left-handle bug). Absolutely-
  // positioned siblings paint in DOM order, so both handles must come AFTER the
  // body. Also pins the handle styling back to the original neutral dot.
  it('renders both handles after the node body (painted on top) in the original neutral style (#1)', () => {
    const Text = FLOW_NODE_TYPES.text;
    const data: TextNodeView = {
      handling: false,
      name: 'N',
    };
    const { container } = render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider
          value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
            activateNodeUpload: vi.fn(), commitGroupResize: vi.fn(),
            reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}
        >
          <Text {...({ id: 'n1', type: 'text', data, selected: false } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    const handles = container.querySelectorAll('.react-flow__handle');
    expect(handles.length).toBe(2);
    const body = screen.getByTestId('text-node');
    handles.forEach((handle) => {
      // FOLLOWING is set when `handle` comes after `body` in document order.
      expect(
        body.compareDocumentPosition(handle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // Magnetic handle (user 2026-07-11): the anchor ELEMENT is invisible
      // (its center is the edge attachment); the visible neutral dot is a
      // child span, and the 36px hit zone is the ::before. Full geometry +
      // spring behavior are covered in MagneticHandle.test.tsx.
      expect(handle.className).toContain('!bg-transparent');
      expect(handle.className).toContain('before:absolute');
      const dot = handle.querySelector('[data-testid="handle-dot"]');
      expect(dot?.className).toContain('border-border');
      expect(dot?.className).toContain('bg-muted');
    });
  });

  // nodesConnectable (viewer backstop + pick-session connect gate) flows
  // store → NodeWrapper → the node component's isConnectable prop — and DIES
  // there unless the component forwards it to <Handle>, whose own default is
  // TRUE (adversarial round-1 HIGH: handles stayed live during a pick).
  it('forwards isConnectable to both handles (false disables their connectable state)', () => {
    const Text = FLOW_NODE_TYPES.text;
    const data: TextNodeView = {
      handling: false,
      name: 'N',
    };
    const { container } = render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider
          value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
            activateNodeUpload: vi.fn(), commitGroupResize: vi.fn(),
            reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}
        >
          <Text
            {...({
              id: 'n1',
              type: 'text',
              data,
              selected: false,
              isConnectable: false,
            } as unknown as NodeProps)}
          />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    const handles = container.querySelectorAll('.react-flow__handle');
    expect(handles.length).toBe(2);
    handles.forEach((handle) => {
      expect(handle.className).not.toContain('connectable');
    });
  });

  // Bug 7: a Group is a container (Figma-Frame-style), not an edge endpoint —
  // it must render NO connection handles. The generic wrapper paints Left/Right
  // handles for content nodes; for a group they are wrong (you don't draw a
  // scissor edge to a frame) and the Left handle sat on the group's left edge,
  // interfering with the left resize grab.
  it('renders NO connection handles for a group node (Bug 7)', () => {
    const Group = FLOW_NODE_TYPES.group;
    const data = {
      name: 'G',
      groupMinWidth: 40,
      groupMinHeight: 40,
    };
    const { container } = render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider
          value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
            activateNodeUpload: vi.fn(), commitGroupResize: vi.fn(),
            reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}
        >
          <Group {...({ id: 'g1', type: 'group', data, selected: true } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    expect(container.querySelectorAll('.react-flow__handle').length).toBe(0);
  });

  it('renders NO resize controls for a selected group with empty bounds (read-only viewer)', () => {
    const Group = FLOW_NODE_TYPES.group;
    // A read-only viewer gets groupResizeBounds: [] (CanvasSpace renderNodes),
    // so the group shows no resize handles even though it is selected.
    const data = { name: 'G', groupResizeBounds: [] };
    const { container } = render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider
          value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
            activateNodeUpload: vi.fn(), commitGroupResize: vi.fn(),
            reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}
        >
          <Group {...({ id: 'g1', type: 'group', data, selected: true } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    expect(container.querySelectorAll('.react-flow__resize-control').length).toBe(0);
  });

  it('renders resize controls for a selected unlocked group that has bounds (editor)', () => {
    const Group = FLOW_NODE_TYPES.group;
    const bounds = [
      'right', 'left', 'bottom', 'top',
      'top-left', 'top-right', 'bottom-left', 'bottom-right',
    ].map((position) => ({ position, minWidth: 40, minHeight: 40 }));
    const data = { name: 'G', groupResizeBounds: bounds };
    const { container } = render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider
          value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
            activateNodeUpload: vi.fn(), commitGroupResize: vi.fn(),
            reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}
        >
          <Group {...({ id: 'g1', type: 'group', data, selected: true } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    expect(container.querySelectorAll('.react-flow__resize-control').length).toBe(8);
    // The controls have to paint after the body. An edge line is 1px wide and
    // centred on the border, and `left` / `top` centre theirs on coordinate 0 —
    // which the body's own box still covers, so painting them first hands every
    // press on those two edges to the body and the grab drags the whole Group.
    const body = container.querySelector('[data-testid="group-node"]');
    const control = container.querySelector('.react-flow__resize-control');
    expect(body).not.toBeNull();
    expect(control).not.toBeNull();
    expect(
      (body as Element).compareDocumentPosition(control as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeGreaterThan(0);
  });

  // The wrapper is the only layer with the ReactFlow store, so it must feed
  // the canvas zoom down so the name header can counter-scale to a constant
  // screen size. Proves the counter-scaled anchor is wired for content nodes.
  it('feeds the canvas zoom so the content node renders a counter-scaled header anchor', () => {
    const Text = FLOW_NODE_TYPES.text;
    const data: TextNodeView = {
      handling: false,
      name: 'Old',
    };
    render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
          activateNodeUpload: vi.fn(), commitGroupResize: vi.fn(),
          reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}>
          <Text {...({ id: 'n1', type: 'text', data, selected: false } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    const anchor = screen.getByTestId('node-header-anchor');
    expect(anchor.style.transform).toContain('scale(');
  });

  // Empty media node double-click = open the canvas file picker for THIS node.
  // The wrapper is the only layer that knows the node id + modality, so it binds
  // onActivate to activateNodeUpload(id, modality) — proves the upload entry is
  // wired (the canvas owns the picker; only image / video / audio upload here).
  it('media node empty-state double-click triggers the canvas upload for THIS node + modality', () => {
    const activateNodeUpload = vi.fn();
    const Image = FLOW_NODE_TYPES.image;
    render(
      <ReactFlowProvider>
        <CanvasActionsContext.Provider
          value={{ renameNode: vi.fn(), deleteEdge: vi.fn(),
            activateNodeUpload, commitGroupResize: vi.fn(),
            reportGroupResize: vi.fn(), beginGroupResize: vi.fn(), }}
        >
          <Image
            {...({
              id: 'n1',
              type: 'image',
              data: { content: '', handling: false, name: 'N' },
              selected: false,
            } as unknown as NodeProps)}
          />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>,
    );
    fireEvent.doubleClick(screen.getByTestId('node-placeholder'));
    expect(activateNodeUpload).toHaveBeenCalledWith('n1', 'image');
  });

  it('gives a sticky no handles at all', () => {
    // A sticky is about the canvas, never an input to it, so there is nothing
    // to wire into or out of (#1881 §8.5). Drawing handles and then refusing
    // the drop offered a control that always said no.
    const Annotation = FLOW_NODE_TYPES.annotation;
    const data: AnnotationNodeView = {
      content: 'a cooler shot here',
      createdBy: 'u1',
      createdAt: 1,
      replies: [],
    };
    const { container } = render(
      <ReactFlowProvider>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <Annotation
            {...({ id: 'a1', type: 'annotation', data, selected: false } as unknown as NodeProps)}
          />
        </QueryClientProvider>
      </ReactFlowProvider>,
    );
    expect(container.querySelectorAll('.react-flow__handle')).toHaveLength(0);
  });
});

/**
 * The zoom at which one cell still measures the smallest a target may be:
 * 26 screen px at the counter-scale floor of 0.5, so `26 × 2 × zoom === 24`.
 * Written as the fraction it is — `0.4615` is 23.998 px, which is the other
 * side of this boundary.
 */
const CELL_AT_MIN_TARGET = 24 / 52;

/** Captures the xyflow store api so a test can set the canvas zoom. */
let storeApi: ReturnType<typeof useStoreApi> | null = null;

/**
 * Grabs the xyflow store api into `storeApi` (rendered inside the provider).
 * @returns Nothing.
 */
function StoreGrabber(): null {
  storeApi = useStoreApi();
  return null;
}

/**
 * Render one image node through the wrapper.
 * @param data - The view the wrapper hands the body.
 * @param zoom - Canvas zoom to put in the xyflow store; its default when absent.
 * @returns Nothing; assert against the screen.
 */
function renderImage(data: Record<string, unknown>, zoom?: number, selected = false, type: 'image' | 'audio' | 'video' = 'image'): void {
  const Image = FLOW_NODE_TYPES[type];
  render(
    // The app hangs one tooltip provider at its root; the counts column
    // reaches for it to hang each count's tip.
    <TooltipProvider>
      <ReactFlowProvider>
        <StoreGrabber />
        <CanvasActionsContext.Provider value={{ renameNode: vi.fn(), deleteEdge: () => undefined,
          activateNodeUpload: () => undefined, commitGroupResize: () => undefined,
          reportGroupResize: () => undefined, beginGroupResize: () => undefined, }}>
          <Image {...({ id: 'n1', type, data, selected } as unknown as NodeProps)} />
        </CanvasActionsContext.Provider>
      </ReactFlowProvider>
    </TooltipProvider>,
  );
  if (zoom !== undefined) {
    act(() => {
      storeApi?.setState({ transform: [0, 0, zoom] });
    });
  }
}

/** A node with one task in each of the four states. */
const ONE_OF_EACH = {
  handling: false,
  name: 'N',
  content: 'https://cdn.invalid/a.png',
  taskCounts: { running: 1, done: 1, failed: 1, expired: 1 },
};

// The node's own tasks are the reason the counts exist, and a task that is
// running is the one thing about them that is happening right now. Reading a
// board zoomed out is exactly when that matters, so the canvas taking the
// cells below the size a target may be governs the three finished states and
// leaves the running one alone (user 2026-09-13).
/** Two results of a run that asked for several, the first on the node. */
const TWO_RESULTS = {
  handling: false,
  name: 'N',
  content: 'https://cdn.invalid/a.png',
  results: [
    { status: 'done', result: { content: 'https://cdn.invalid/a.png', coverUrl: null, width: 8, height: 8, duration: null, mimeType: 'image/png', size: 1 } },
    { status: 'done', result: { content: 'https://cdn.invalid/b.png', coverUrl: null, width: 8, height: 8, duration: null, mimeType: 'image/png', size: 1 } },
  ],
  selectedResult: 0,
};

// The result row's squares are click targets like the finished counts, so the
// same rule takes them away once the canvas makes them too small to hit.
describe('the result row as the canvas zooms out', () => {
  afterEach(() => {
    storeApi = null;
  });

  it('draws the row while a cell still measures the target minimum', () => {
    renderImage(TWO_RESULTS, CELL_AT_MIN_TARGET);
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });

  it('draws no row once a cell is under the target minimum', () => {
    renderImage(TWO_RESULTS, CELL_AT_MIN_TARGET - 0.001);
    expect(screen.queryByTestId('node-result-strip')).toBeNull();
  });

  it('hangs the row under a sound node too, for music and sound effects', () => {
    renderImage({ ...TWO_RESULTS, content: 'https://cdn.invalid/a.mp3' }, CELL_AT_MIN_TARGET, false, 'audio');
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });
});

describe('which counts survive the canvas zooming out', () => {
  afterEach(() => {
    storeApi = null;
  });

  it('keeps drawing the running count at the smallest zoom the canvas allows', () => {
    renderImage(ONE_OF_EACH, 0.1);

    expect(screen.getByTestId('task-count-running')).toBeInTheDocument();
  });

  it('drops the three finished counts once a cell is under the target minimum', () => {
    renderImage(ONE_OF_EACH, CELL_AT_MIN_TARGET - 0.001);

    expect(screen.queryByTestId('task-count-done')).toBeNull();
    expect(screen.queryByTestId('task-count-failed')).toBeNull();
    expect(screen.queryByTestId('task-count-expired')).toBeNull();
  });

  it('draws all four while a cell still measures the target minimum', () => {
    renderImage(ONE_OF_EACH, CELL_AT_MIN_TARGET);

    expect(screen.getByTestId('task-count-running')).toBeInTheDocument();
    expect(screen.getByTestId('task-count-done')).toBeInTheDocument();
    expect(screen.getByTestId('task-count-failed')).toBeInTheDocument();
    expect(screen.getByTestId('task-count-expired')).toBeInTheDocument();
  });

  it('draws nothing at a small zoom for a node with no task running', () => {
    renderImage(
      { ...ONE_OF_EACH, taskCounts: { running: 0, done: 2, failed: 1, expired: 1 } },
      0.3,
    );

    expect(screen.queryByTestId('node-task-counts')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^task-count-/)).toHaveLength(0);
  });

  // The column and the name header take the same factor from the same
  // variable. Comparing the column against `overlayCounterScale(zoom)` would
  // hold only the column's side of that: the header reads the factor out of
  // `NodeScaleContext`, so a wrong value handed to the provider would break
  // the rule while such an assertion stayed green.
  it('scales the column by the factor the name header is given', () => {
    renderImage(ONE_OF_EACH, 0.3);

    expect(screen.getByTestId('node-task-counts-anchor').style.transform).toBe(
      screen.getByTestId('node-header-anchor').style.transform,
    );
  });
});

// The expand frame grows past the node over where the counts stand, so the
// counts give way while it is open on the node (inner#1303 §6.3).
describe('the counts while a tool is open on the node', () => {
  afterEach(() => {
    canvasSessions.of('').getState().closeActivePanel();
  });

  it('gives way to the expand frame', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.expand', { sourceContent: ONE_OF_EACH.content, params: {} });
    renderImage(ONE_OF_EACH);
    expect(screen.queryByTestId('node-task-counts-anchor')).toBeNull();
  });

  it('stays beside a tool that keeps to the node', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.crop', { sourceContent: ONE_OF_EACH.content, params: {} });
    renderImage(ONE_OF_EACH);
    expect(screen.getByTestId('node-task-counts-anchor')).toBeInTheDocument();
  });

  // The expand frame draws its own edge and eight grips on the node's border;
  // the node's selected border and connection dots there would be a second
  // edge and a second grip at the same place.
  it('leaves the node’s edge and grips to the expand frame', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.expand', { sourceContent: ONE_OF_EACH.content, params: {} });
    renderImage(ONE_OF_EACH, undefined, true);
    expect(document.querySelector('[data-selected]')).toHaveAttribute('data-selected', 'false');
    expect(screen.queryAllByTestId('handle-dot')).toHaveLength(0);
  });

  // The crop frame's handles sit on the picture's edges, where the connection
  // dots stand (inner#2263 visual adversary item 9); the selected border stays.
  it('leaves the grips to the crop frame and keeps the selected border', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.crop', { sourceContent: ONE_OF_EACH.content, params: {} });
    renderImage(ONE_OF_EACH, undefined, true);
    expect(document.querySelector('[data-selected]')).toHaveAttribute('data-selected', 'true');
    expect(screen.queryAllByTestId('handle-dot')).toHaveLength(0);
  });

  // The live video's checkered bands lie under the node, so the card's fill and
  // border give way and the bands meet the picture (inner#2263 visual adversary item 10).
  it('clears the video card around a live expand and keeps it otherwise', () => {
    renderImage({ content: 'https://cdn.invalid/a.mp4' }, undefined, true, 'video');
    const shell = screen.getByTestId('video-node');
    expect(shell.className).toContain('group-data-[live-expand=true]/node:bg-transparent');
    expect(shell.className).toContain('group-data-[live-expand=true]/node:border-transparent');
    expect(shell.closest('[data-live-expand]')).toHaveAttribute('data-live-expand', 'false');
    cleanup();
    canvasSessions.of('').getState().openMiniTool('n1', 'video.expand', { sourceContent: 'https://cdn.invalid/a.mp4', params: {} });
    renderImage({ content: 'https://cdn.invalid/a.mp4' }, undefined, true, 'video');
    expect(screen.getByTestId('video-node').closest('[data-live-expand]')).toHaveAttribute('data-live-expand', 'true');
  });

  it('keeps the grips beside a tool that draws no frame', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.adjust', { sourceContent: ONE_OF_EACH.content, params: {} });
    renderImage(ONE_OF_EACH, undefined, true);
    expect(screen.queryAllByTestId('handle-dot').length).toBeGreaterThan(0);
  });
});

// The wrapper is the layer that reads the zoom, so it is the one that tells
// the body when the node covers more device pixels than its preview has
// (inner#1320).
describe('a stored image zoomed past its preview', () => {
  const STORED =
    'https://resource-dev.breatic.cc/image/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679.png';

  beforeEach(() => {
    resetPreviewRecords();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Render a 288-wide stored image node on a 2x screen.
   * @param size - The picture's own size.
   * @param size.width - Its width.
   * @param size.height - Its height.
   */
  function renderNode(size = { width: 4096, height: 2048 }): void {
    vi.stubGlobal('devicePixelRatio', 2);
    const Image = FLOW_NODE_TYPES.image;
    render(
      <TooltipProvider>
        <ReactFlowProvider>
          <StoreGrabber />
          <CanvasActionsContext.Provider value={{ renameNode: vi.fn(), deleteEdge: () => undefined,
            activateNodeUpload: () => undefined, commitGroupResize: () => undefined,
            reportGroupResize: () => undefined, beginGroupResize: () => undefined, }}>
            <Image
              {...({
                id: 'n1',
                width: 288,
                type: 'image',
                data: { handling: false, name: 'N', content: STORED, ...size },
                selected: false,
              } as unknown as NodeProps)}
            />
          </CanvasActionsContext.Provider>
        </ReactFlowProvider>
      </TooltipProvider>,
    );
  }

  /**
   * Let the node's preview load at a width, as the browser reports it.
   * @param width - The preview's natural width.
   */
  function loadPreview(width: number): void {
    const img = screen.getByTestId('image-node-img');
    Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 1, configurable: true });
    fireEvent.load(img);
  }

  /**
   * Set the canvas zoom.
   * @param zoom - The zoom.
   */
  function zoomTo(zoom: number): void {
    act(() => {
      storeApi?.setState({ transform: [0, 0, zoom] });
    });
  }

  it('keeps the preview at 100% on a 2x screen', () => {
    renderNode();
    loadPreview(576);
    zoomTo(1);
    expect(screen.queryByTestId('image-node-original')).toBeNull();
  });

  it('lays the original over it past 100% on a 2x screen', () => {
    renderNode();
    loadPreview(576);
    zoomTo(1.5);
    expect(screen.getByTestId('image-node-original').getAttribute('src')).toBe(STORED);
  });

  it('keeps the preview past 100% until the preview has loaded', () => {
    renderNode();
    zoomTo(1.5);
    expect(screen.queryByTestId('image-node-original')).toBeNull();

    loadPreview(576);
    expect(screen.getByTestId('image-node-original').getAttribute('src')).toBe(STORED);
  });

  // A 1080x64800 strip's preview came out 273 wide (vips, WebP's 16383 side
  // limit); the node is measured against that, not against 576.
  it('lays the original over a very tall image at 100% on a 2x screen', () => {
    renderNode({ width: 1080, height: 64800 });
    loadPreview(273);
    zoomTo(1);
    expect(screen.getByTestId('image-node-original').getAttribute('src')).toBe(STORED);
  });

  it('lays the original over it when the window moves to a denser screen', () => {
    const listeners: (() => void)[] = [];
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: (_: string, cb: () => void) => listeners.push(cb),
      removeEventListener: () => undefined,
    }));
    renderNode();
    loadPreview(576);
    zoomTo(1);
    expect(screen.queryByTestId('image-node-original')).toBeNull();

    act(() => {
      vi.stubGlobal('devicePixelRatio', 3);
      for (const l of [...listeners]) l();
    });
    expect(screen.getByTestId('image-node-original').getAttribute('src')).toBe(STORED);
  });
});

// inner#2216 design 4.1: the handles of a node show the plus only while it is
// the one selected non-note node on the canvas, connectable, and no mini tool
// is open on it. The canvas names that node in the session
// (`loneSelectedId`); the wrapper compares it with its own id.
describe('the plus on a lone selected node’s handles', () => {
  afterEach(() => {
    storeApi = null;
    canvasSessions.of('').getState().closeActivePanel();
    canvasSessions.of('').getState().setLoneSelectedId(null);
  });

  /**
   * Renders image node n1, connectable unless told otherwise, with the
   * session naming the given node as the lone selected one.
   * @param lone - The id the session names, or null.
   * @param connectable - Whether the node takes connections.
   * @param extra - More of the view the wrapper hands the body.
   */
  function renderSelected(
    lone: string | null,
    connectable = true,
    extra: Record<string, unknown> = {},
  ): void {
    canvasSessions.of('').getState().setLoneSelectedId(lone);
    const Image = FLOW_NODE_TYPES.image;
    render(
      <TooltipProvider>
        <ReactFlowProvider>
          <StoreGrabber />
          <CanvasActionsContext.Provider value={{ renameNode: vi.fn(), deleteEdge: () => undefined,
            activateNodeUpload: () => undefined, commitGroupResize: () => undefined,
            reportGroupResize: () => undefined, beginGroupResize: () => undefined, }}>
            <Image
              {...({
                id: 'n1',
                type: 'image',
                data: { handling: false, name: 'N', content: 'https://cdn.invalid/a.png', ...extra },
                selected: true,
                isConnectable: connectable,
              } as unknown as NodeProps)}
            />
          </CanvasActionsContext.Provider>
        </ReactFlowProvider>
      </TooltipProvider>,
    );
  }

  it('shows the plus on both handles when the session names this node', () => {
    renderSelected('n1');
    expect(screen.getAllByTestId('handle-plus')).toHaveLength(2);
  });

  // Guards: the dot stays wherever the plus is not due.
  it('keeps the dot when the session names another node', () => {
    renderSelected('n2');
    expect(screen.queryAllByTestId('handle-plus')).toHaveLength(0);
    expect(screen.getAllByTestId('handle-dot')).toHaveLength(2);
  });

  it('keeps the dot when the session names no node', () => {
    renderSelected(null);
    expect(screen.queryAllByTestId('handle-plus')).toHaveLength(0);
    expect(screen.getAllByTestId('handle-dot')).toHaveLength(2);
  });

  it('follows the session: the plus goes when another node is named and comes back', () => {
    renderSelected('n1');
    expect(screen.getAllByTestId('handle-plus')).toHaveLength(2);
    act(() => {
      canvasSessions.of('').getState().setLoneSelectedId('n2');
    });
    expect(screen.queryAllByTestId('handle-plus')).toHaveLength(0);
    act(() => {
      canvasSessions.of('').getState().setLoneSelectedId('n1');
    });
    expect(screen.getAllByTestId('handle-plus')).toHaveLength(2);
  });

  // The plus raises the handles' connection zone to z-23 over the node's top
  // right corner, where the task counts (z-22) hang: a wire released on the
  // plus must land on the handle even where a tall counts column reaches it.
  it('draws the emphasized handles above the task counts', () => {
    renderSelected('n1', true, { taskCounts: { running: 1, done: 0, failed: 0, expired: 0 } });
    expect(screen.getAllByTestId('handle-plus')).toHaveLength(2);
    const zOf = (el: Element): number => {
      const z = [...el.classList].find((c) => /^z-\d+$/.test(c));
      return z === undefined ? Number.NaN : Number(z.slice(2));
    };
    const anchor = screen.getByTestId('node-task-counts-anchor');
    expect(anchor).toHaveClass('z-22');
    const handles = [...document.querySelectorAll('.react-flow__handle')];
    expect(handles).toHaveLength(2);
    for (const handle of handles) expect(zOf(handle)).toBeGreaterThan(zOf(anchor));
  });

  it('keeps the dot when the node takes no connections (viewer, reference pick)', () => {
    renderSelected('n1', false);
    expect(screen.queryAllByTestId('handle-plus')).toHaveLength(0);
  });

  // A tool that frames the picture hides the dots altogether (inner#2263); one that does not keeps them.
  it('keeps the dot while a mini tool is open on the node', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.adjust', { sourceContent: 'https://cdn.invalid/a.png', params: {} });
    renderSelected('n1');
    expect(screen.queryAllByTestId('handle-plus')).toHaveLength(0);
    expect(screen.getAllByTestId('handle-dot')).toHaveLength(2);
  });
});

describe('the border of a Group as the canvas zooms (inner#1858)', () => {
  // Whole pixels: the browser cuts a border's fraction off, which would draw 1.8px as 1px.
  it.each([[0.32, 3], [0.55, 2], [1, 1], [4, 1]])('at zoom %s it is %s canvas px wide, about one pixel of the screen', (zoom, width) => {
    const Group = FLOW_NODE_TYPES.group;
    render(
      <TooltipProvider>
        <ReactFlowProvider>
          <StoreGrabber />
          <Group {...({ id: 'g1', type: 'group', data: { name: 'G' } } as unknown as NodeProps)} />
        </ReactFlowProvider>
      </TooltipProvider>,
    );
    act(() => { storeApi?.setState({ transform: [0, 0, zoom] }); });

    const frame = screen.getByTestId('group-node');
    expect(frame).toHaveClass('border-[length:var(--group-line,1px)]');
    expect(frame.parentElement?.style.getPropertyValue('--group-line')).toBe(`${width}px`);
  });
});
