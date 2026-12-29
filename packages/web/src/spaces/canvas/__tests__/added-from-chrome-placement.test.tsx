// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where what the user adds from the page's own buttons lands (inner#834): the upload button and the node library name
 * no point on the canvas, so each addition takes the middle of the view, or the first clear spot to its right, and the
 * camera follows it out of view.
 *
 * The canvas is mounted for real on a real canvas document, and every position is read back from that document.
 */

import type * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/yjs/collab-failure-report', () => ({ reportCollabFailure: vi.fn() }));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(
    (): ReturnType<typeof import('@web/data/yjs/use-socket').useSocket> => ({
      provider: null, synced: false, hasEverSynced: false, status: 'connecting', writeAccess: 'unknown', authFailedReason: null,
    }),
  ),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
// The files only need their nodes written; the bytes never go.
vi.mock('@web/data/upload/hash', () => ({ hashFile: vi.fn(() => new Promise<string | null>(() => {})) }));
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: React.ReactNode }) => children,
}));

import { assetsApi } from '@web/data/api';
import { _resetCollabSocketForTests } from '@web/data/yjs/collab-socket';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { addNode, readNodePlacements, _resetCanvasUndoCacheForTests, type NodePlacement } from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { FRAME_PAN_MS } from '@web/spaces/canvas/frame-built-node';
import { EMPTY_NODE_SIZE, type Rect } from '@web/spaces/canvas/group-geometry';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';
import { writeSpaceViewport } from '@web/lib/project-tabs-storage';
import { useCanvasStore, useUIStore } from '@web/stores';
import { useCurrentUserStore } from '@web/stores/current-user';

const PID = 'p';
const SID = 's';
/** The canvas pane on screen. */
const PANE = { width: 1000, height: 800 };
/** The top-left of a node centred in a view nobody has moved. */
const MIDDLE = { x: (PANE.width - EMPTY_NODE_SIZE.width) / 2, y: (PANE.height - EMPTY_NODE_SIZE.height) / 2 };

/** The size jsdom does not lay out: the pane's for the canvas and what ReactFlow measures it by, a fresh node's for a node. */
function sizeOf(element: Element): { width: number; height: number } {
  if (element.classList.contains('react-flow__node')) return EMPTY_NODE_SIZE;
  if (element.matches('.react-flow, .react-flow__renderer, [data-testid="canvas-space"]')) return PANE;
  return { width: 0, height: 0 };
}

/** Mounts the canvas, on the nodes seeded before it. */
async function mount(): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div data-region='space'>
        <CanvasSpace projectId={PID} spaceId={SID} readOnly={false} />
      </div>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('.react-flow__viewport')).not.toBeNull());
}

/** Seeds one picture node and returns its id. */
function seed(x: number, y: number): string {
  const node = createEmptyNode('image', { x, y }, 'u-1');
  addNode(PID, SID, node);
  return node.id;
}

const placements = (): NodePlacement[] => readNodePlacements(PID, SID);

/** The box a node or a group takes on the canvas. */
function boxOf(at: NodePlacement): Rect {
  return { x: at.x, y: at.y, width: at.width ?? EMPTY_NODE_SIZE.width, height: at.height ?? EMPTY_NODE_SIZE.height };
}

/** Whether two boxes share any area. */
function overlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Every pair among these that overlaps. */
function overlapping(all: readonly NodePlacement[]): string[] {
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlap(boxOf(a), boxOf(b))).map((b) => `${a.id} on ${b.id}`));
}

const picture = (name: string): File => new File(['x'], name, { type: 'image/png' });

/** Where the camera stands. */
function camera(): { x: number; y: number; zoom: number } {
  const style = document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform;
  const [, x, y, zoom] = /translate\((.+)px, ?(.+)px\) scale\((.+)\)/.exec(style)!;
  return { x: Number(x), y: Number(y), zoom: Number(zoom) };
}

/** Whether a box is wholly on screen. */
function inView(box: Rect): boolean {
  const { x, y, zoom } = camera();
  const left = box.x * zoom + x;
  const top = box.y * zoom + y;
  return left >= 0 && top >= 0 && left + box.width * zoom <= PANE.width && top + box.height * zoom <= PANE.height;
}

/**
 * Waits until what was added is wholly on screen, as every addition from a button ends up, whether or not the camera
 * had to slide to it.
 */
async function shown(added: NodePlacement): Promise<void> {
  await waitFor(() => expect(inView(boxOf(added))).toBe(true));
}

/** Picks files with the upload button and waits for what they become. */
async function pick(names: readonly string[]): Promise<NodePlacement[]> {
  const before = new Set(placements().map((at) => at.id));
  act(() => useCanvasStore.getState().requestUpload(names.map(picture)));
  const arrived = names.length + (names.length > 1 ? 1 : 0);
  await waitFor(() => expect(placements()).toHaveLength(before.size + arrived));
  const added = placements().filter((at) => !before.has(at.id));
  await shown(added.find((at) => at.type === 'group') ?? added[0]!);
  return added;
}

/** Presses a node type in the library and waits for the node. */
async function create(): Promise<NodePlacement> {
  const before = new Set(placements().map((at) => at.id));
  act(() => useCanvasStore.getState().requestNodeCreate('image'));
  await waitFor(() => expect(placements()).toHaveLength(before.size + 1));
  const added = placements().find((at) => !before.has(at.id))!;
  await shown(added);
  return added;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return sizeOf(this).width; });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return sizeOf(this).height; });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const { width, height } = sizeOf(this);
    return new DOMRect(0, 0, width, height);
  });
  // A stored camera, so the canvas opens on it and frames nothing by itself.
  writeSpaceViewport('u-1', PID, SID, { x: 0, y: 0, zoom: 1 });
  getDoc(docName.canvasSpace(PID, SID));
  useUIStore.setState({ activeRegion: 'space' });
  useCurrentUserStore.getState().setUser({ id: 'u-1', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(assetsApi, 'fetchUploadConfig').mockResolvedValue({
    maxUploadBytes: 2147483648, clientMaxAttempts: 1, clientRetryBaseDelayMs: 1, uploadIdleTimeoutMs: 60000, assetUrlPrefix: 'https://cdn/',
  });
  vi.spyOn(assetsApi, 'requestUploadTicket').mockReturnValue(new Promise(() => {}));
});

afterEach(async () => {
  // A slide still running would lose its next frame to the global cleanup, and d3's one timer waits for that frame for
  // the rest of the file.
  await new Promise((done) => setTimeout(done, FRAME_PAN_MS + 100));
  cleanup();
  useCanvasStore.getState().reset();
  _resetCollabSocketForTests();
  _resetForTests();
  _resetCanvasUndoCacheForTests();
  vi.restoreAllMocks();
});

describe('files picked with the upload button', () => {
  it('puts the first one in the middle of the view', async () => {
    await mount();
    const [first] = await pick(['a.png']);
    expect(first).toMatchObject(MIDDLE);
  });

  it('puts files picked one at a time side by side, none on another', async () => {
    await mount();
    for (let i = 0; i < 4; i++) await pick([`${i}.png`]);
    const all = placements();
    expect(overlapping(all)).toEqual([]);
    expect(new Set(all.map((at) => Math.round(at.y))).size).toBe(1);
  });

  it('keeps clear of a node that only partly covers the middle', async () => {
    seed(MIDDLE.x + 100, MIDDLE.y + 60);
    await mount();
    await pick(['a.png']);
    expect(overlapping(placements())).toEqual([]);
  });

  it('puts the whole group of files picked together clear of what is there', async () => {
    const there = seed(MIDDLE.x, MIDDLE.y);
    await mount();
    const arrived = await pick(['a.png', 'b.png']);
    const group = arrived.find((at) => at.type === 'group')!;
    expect(overlap(boxOf(group), boxOf(placements().find((at) => at.id === there)!))).toBe(false);
  });
});

describe('nodes made from the node library', () => {
  it('puts the first one in the middle and the next ones side by side', async () => {
    await mount();
    expect(await create()).toMatchObject(MIDDLE);
    for (let i = 0; i < 3; i++) await create();
    expect(overlapping(placements())).toEqual([]);
  });

  it('keeps clear of a file just picked', async () => {
    await mount();
    await pick(['a.png']);
    await create();
    expect(overlapping(placements())).toEqual([]);
  });
});

describe('the camera after an addition', () => {
  it('slides to what lands out of view at the zoom the user is at', async () => {
    // A row from the middle of the view past its right edge.
    [0, 1, 2].forEach((i) => seed(MIDDLE.x + i * 346, MIDDLE.y));
    await mount();
    await waitFor(() => expect(document.querySelectorAll('.react-flow__node').length).toBeGreaterThan(0));
    await pick(['a.png']);
    expect(overlapping(placements())).toEqual([]);
    expect(camera().x).toBeLessThan(0);
    expect(camera().zoom).toBeCloseTo(1);
  });

  it('stays where it is while the addition is in view', async () => {
    await mount();
    await pick(['a.png']);
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
});

describe('a library node the Space has no room for', () => {
  it('leaves the camera where it is', async () => {
    [0, 1, 2].forEach((i) => seed(MIDDLE.x + i * 346, MIDDLE.y));
    await mount();
    vi.spyOn(canvasSpace, 'addNode').mockReturnValue({ ok: false, reason: 'full' } as never);
    act(() => useCanvasStore.getState().requestNodeCreate('image'));
    await waitFor(() => expect(useCanvasStore.getState().pendingNodeCreate).toBeNull());
    await new Promise((done) => setTimeout(done, FRAME_PAN_MS + 100));
    expect(placements()).toHaveLength(3);
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
});

describe('files dropped on the canvas', () => {
  it('lands each drop on the point it was dropped at, over what is there', async () => {
    seed(MIDDLE.x, MIDDLE.y);
    await mount();
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: [picture('a.png')], types: ['Files'] } });
    Object.defineProperty(event, 'clientX', { value: PANE.width / 2 });
    Object.defineProperty(event, 'clientY', { value: PANE.height / 2 });
    act(() => { screen.getByTestId('canvas-space').dispatchEvent(event); });
    await waitFor(() => expect(placements()).toHaveLength(2));
    expect(placements()[1]).toMatchObject(MIDDLE);
  });
});
