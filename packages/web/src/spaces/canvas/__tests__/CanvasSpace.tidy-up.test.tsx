// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1858 — the toolbar's Tidy up and the arrange menu's By connections on
 * the real document: what is written, that it is one undo step, what stays
 * where it is, and when nothing is written at all.
 */

import type { Viewport } from '@xyflow/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, status: 'connecting', authFailedReason: null })),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
vi.mock('@web/data/api/users', () => ({ usersApi: { getByIds: () => Promise.resolve([]) } }));
const remote = vi.hoisted(() => ({ holding: new Set<string>() }));
vi.mock('@web/spaces/canvas/use-buffer-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/spaces/canvas/use-buffer-access')>();
  return {
    ...actual,
    useBufferAccess: (...args: Parameters<typeof actual.useBufferAccess>) => {
      const access = actual.useBufferAccess(...args);
      access.heldByRemote = () => remote.holding;
      return access;
    },
  };
});
const moved = vi.hoisted(() => ({ viewports: [] as Viewport[] }));
/** What the browser measured each node at, which jsdom cannot. */
const drawn = vi.hoisted(() => ({ sizes: new Map<string, { width: number; height: number }>() }));
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    useReactFlow: () => {
      const flow = actual.useReactFlow();
      return {
        ...flow,
        setViewport: (next: Viewport) => { moved.viewports.push(next); return Promise.resolve(true); },
        getInternalNode: (id: string) => {
          const node = flow.getInternalNode(id);
          const measured = drawn.sizes.get(id);
          return node && measured ? { ...node, measured } : node;
        },
      };
    },
  };
});

import { TooltipProvider } from '@web/components/ui/tooltip';
import { modelsApi } from '@web/data/api/models';
import { addEdge, addNode, getCanvasUndoManager, getTextBody, readNodes } from '@web/data/yjs/canvas-space';
import { enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { toast } from '@web/lib/toast';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { useCanvasStore, useUIStore } from '@web/stores';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { useCurrentUserStore } from '@web/stores/current-user';
import { sanitizeModelCatalog } from '@breatic/shared';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';

const NAME = docName.canvasSpace('p', 's');

/**
 * Adds a node to the document.
 * @param id - Its id.
 * @param x - Left.
 * @param y - Top.
 * @param over - Type, Group, and data fields.
 * @param over.type - Its type, image when absent.
 * @param over.parentId - Its Group.
 * @param over.data - Data fields.
 */
function seed(id: string, x: number, y: number, over: { type?: string; parentId?: string; data?: object } = {}): void {
  addNode('p', 's', {
    id,
    type: over.type ?? 'image',
    position: { x, y },
    ...(over.parentId !== undefined && { parentId: over.parentId }),
    data: { name: id, createdAt: 1, createdBy: 'u-1', locked: false, attachments: [], ...over.data },
  } as unknown as Parameters<typeof addNode>[2]);
}

/**
 * Links two nodes.
 * @param source - Upstream.
 * @param target - Downstream.
 */
function link(source: string, target: string): void {
  addEdge('p', 's', { id: `${source}-${target}`, source, target, createdAt: Date.now() });
}

/**
 * Where the document has every node.
 * @returns Stored positions by id.
 */
function places(): Record<string, { x: number; y: number }> {
  return Object.fromEntries(readNodes(getDoc(NAME)).map((node) => [node.id, node.position]));
}

/**
 * The undo steps the canvas holds.
 * @returns How many.
 */
function steps(): number {
  return getCanvasUndoManager(getDoc(NAME), NAME).undoStack.length;
}

/**
 * Mounts the canvas.
 * @param readOnly - Mount it for a viewer.
 */
function mount(readOnly = false): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <div data-region='space'>
          <CanvasSpace projectId='p' spaceId='s' readOnly={readOnly} />
        </div>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * Gives the page web fonts whose files answer when the test says so.
 * @returns The words fonts were asked for, call by call, and what fails the files.
 */
function webFonts(): { asked: string[]; fail: () => Promise<void> } {
  const asked: string[] = [];
  const file = Promise.withResolvers<void>();
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { load: (_font: string, words: string) => { asked.push(words); return file.promise; } },
  });
  onTestFinished(() => { Reflect.deleteProperty(document, 'fonts'); });
  return { asked, fail: () => act(async () => file.reject(new Error('no such file'))) };
}

/** Presses the toolbar's Tidy up, which posts to the canvas through the store. */
function tidy(): void {
  act(() => useCanvasStore.getState().requestTidyUp());
}

/**
 * Selects these nodes on the canvas.
 * @param ids - The nodes.
 */
function select(...ids: string[]): void {
  act(() => {
    canvasGraphs.of('s').getState().setFlowNodes((prev) => prev.map((node) => ({ ...node, selected: ids.includes(node.id) })));
  });
}

/**
 * Arranges what is selected along its links, from the menu above it.
 */
async function byConnections(): Promise<void> {
  await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
  await userEvent.click(await screen.findByTestId('group-toolbar-arrange-flow'));
}

/**
 * The point the camera was last centred on.
 * @returns It, in flow coordinates.
 */
function centre(): { x: number; y: number } {
  const { x, y, zoom } = moved.viewports.at(-1)!;
  // xyflow takes a pane it cannot measure, as in jsdom, for 500 square.
  return { x: (250 - x) / zoom, y: (250 - y) / zoom };
}

beforeEach(() => {
  moved.viewports.length = 0;
  drawn.sizes.clear();
  remote.holding = new Set();
  useCanvasStore.getState().reset();
  useUIStore.setState({ activeRegion: 'space' });
  useCurrentUserStore.getState().setUser({ id: 'u-1', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  vi.spyOn(modelsApi, 'list').mockResolvedValue(sanitizeModelCatalog({}));
  vi.mocked(toast.warning).mockClear();
});

afterEach(() => {
  cleanup();
  clearAllDocSizes();
  _resetForTests();
  vi.restoreAllMocks();
});

describe('Tidy up on the whole canvas', () => {
  it('lays the flow left to right, carries a note on a node, and undoes in one step', () => {
    seed('b', 0, 600);
    seed('a', 500, 0);
    seed('note', 520, 40, { type: 'annotation' });
    seed('alone', 900, 900, { type: 'annotation' });
    link('a', 'b');
    mount();
    const before = places();
    const undoable = steps();

    tidy();

    const now = places();
    expect(now['a']).toEqual({ x: 0, y: 0 });
    expect(now['b']).toEqual({ x: 360, y: 0 });
    expect(now['note']).toEqual({ x: 20, y: 40 });
    expect(now['alone']).toEqual({ x: 900, y: 900 });
    expect(steps()).toBe(undoable + 1);
    expect(moved.viewports).toHaveLength(1);
    expect(useCanvasStore.getState().pendingTidyUp).toBe(false);

    act(() => { getCanvasUndoManager(getDoc(NAME), NAME).undo(); });
    expect(places()).toEqual(before);
  });

  it('moves a Group whole: members keep their places in it, and a member\'s link orders the Group', () => {
    seed('g', 0, 0, { type: 'group', data: { width: 700, height: 300 } });
    seed('m1', 24, 24, { parentId: 'g' });
    seed('m2', 360, 60, { parentId: 'g' });
    seed('src', 1500, 800);
    link('src', 'm2');
    mount();

    tidy();

    const now = places();
    expect(now['src'].x + 288 + 72).toBe(now['g'].x);
    expect(now['m1']).toEqual({ x: 24, y: 24 });
    expect(now['m2']).toEqual({ x: 360, y: 60 });
    const group = readNodes(getDoc(NAME)).find((node) => node.id === 'g');
    expect(group?.data).toMatchObject({ width: 700, height: 300 });
  });

  it('leaves a locked node where it is, says so, and lays its flow around it', () => {
    seed('a', 900, 900);
    seed('lock', 1000, 0, { data: { locked: true } });
    seed('b', 0, 0);
    link('a', 'lock');
    link('lock', 'b');
    mount();

    tidy();

    expect(places()).toEqual({ lock: { x: 1000, y: 0 }, a: { x: 1000 - 360, y: 0 }, b: { x: 1000 + 360, y: 0 } });
    expect(vi.mocked(toast.warning).mock.calls.map(([said]) => said)).toEqual(['1 locked node stays where it is. Unlock it to arrange it.']);
  });

  it('leaves a node someone else is dragging and a note they are dragging where they are, and says so', () => {
    seed('a', 900, 900);
    seed('theirs', 1000, 0);
    seed('b', 0, 0);
    seed('note', 910, 910, { type: 'annotation' });
    link('a', 'theirs');
    link('theirs', 'b');
    remote.holding = new Set(['theirs', 'note']);
    mount();

    tidy();

    expect(places()).toEqual({ theirs: { x: 1000, y: 0 }, a: { x: 640, y: 0 }, b: { x: 1360, y: 0 }, note: { x: 910, y: 910 } });
    expect(vi.mocked(toast.warning).mock.calls.map(([said]) => said)).toEqual(['1 node stays where it is: someone else is moving it.']);
  });

  it('carries a locked note along with the node it stands on', () => {
    seed('a', 900, 900);
    seed('b', 0, 0);
    seed('note', 910, 910, { type: 'annotation', data: { locked: true } });
    link('a', 'b');
    mount();

    tidy();

    expect(places()['note']).toEqual({ x: 10, y: 10 });
  });

  it('spaces a column by the room each node takes: a filled sound, and the row of results under a picture', () => {
    const result = { content: 'https://assets.example.test/a.png', coverUrl: null, width: 512, height: 512, duration: null, mimeType: 'image/png', size: 10 };
    const cells = [{ status: 'done', result }, { status: 'done', result }];
    seed('src', 0, 0);
    seed('sound', 400, 0, { type: 'audio', data: { content: 'https://assets.example.test/a.mp3' } });
    seed('several', 400, 300, { data: { content: result.content, mediaWidth: 280, mediaHeight: 280, results: cells, selectedResult: 0 } });
    seed('last', 400, 900);
    link('src', 'sound');
    link('src', 'several');
    link('src', 'last');
    mount();

    tidy();

    const now = places();
    expect(now['several'].y - now['sound'].y).toBe(110 + 48);
    expect(now['last'].y - now['several'].y).toBe(288 + 108 + 48);
  });

  it('spaces a text node by the height its words are laid out at now, not the one it was last drawn at', () => {
    const words = 'word '.repeat(200);
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!.get!;
    const laid = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent === words ? 412 : (height.call(this) as number);
    });
    seed('src', 0, 0);
    seed('text', 400, 0, { type: 'text', data: { content: words } });
    seed('last', 400, 900);
    link('src', 'text');
    link('src', 'last');
    drawn.sizes.set('text', { width: 288, height: 333 });
    mount();

    tidy();

    expect(places()['last'].y - places()['text'].y).toBe(412 + 2 + 48);
    laid.mockRestore();
  });

  it('keeps a member someone else is dragging in its place in a Group that moves and grows', async () => {
    seed('src', 0, 0);
    seed('g', 2000, 1000, { type: 'group', data: { width: 700, height: 300 } });
    seed('out', -10, 24, { parentId: 'g' });
    seed('theirs', 360, 24, { parentId: 'g' });
    remote.holding = new Set(['theirs']);
    mount();
    select('src', 'g');

    await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
    await userEvent.click(await screen.findByTestId('group-toolbar-arrange-row'));

    const now = places();
    expect(now['g']).not.toEqual({ x: 2000, y: 1000 });
    expect(now['theirs'].x - now['out'].x).toBe(370);
    expect(now['theirs'].y).toBe(now['out'].y);
  });

  it('leaves the frame of a Group that is not selected as it is, even with a member reaching past it', async () => {
    seed('group', 0, 0, { type: 'group', data: { width: 300, height: 100 } });
    seed('in', 24, 24, { parentId: 'group' });
    seed('one', 2000, 0);
    seed('two', 2600, 500);
    mount();
    select('one', 'two');
    const group = (): unknown => readNodes(getDoc(NAME)).find((node) => node.id === 'group');
    const before = group();

    await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
    await userEvent.click(await screen.findByTestId('group-toolbar-arrange-row'));

    expect(places()['two'].y).toBe(places()['one'].y);
    expect(group()).toEqual(before);
  });

  it('loads the fonts of words already on the canvas when it opens', () => {
    seed('text', 9000, 9000, { type: 'text', data: { content: 'Quiet harbour' } });
    const fonts = webFonts();

    mount();

    expect(fonts.asked).toEqual(['Quiet harbour']);
  });

  it('loads the fonts of words that reach the canvas after it opened, and of words changed later', async () => {
    const fonts = webFonts();
    mount();
    expect(fonts.asked).toEqual([]);

    act(() => {
      seed('near', 0, 0, { type: 'text', data: { content: 'Quiet harbour' } });
      seed('far', 9000, 9000, { type: 'text', data: { content: 'Harbour at dawn' } });
    });
    expect(fonts.asked.join()).toContain('Quiet harbour');
    expect(fonts.asked.join()).toContain('Harbour at dawn');

    fonts.asked.length = 0;
    act(() => writePlainTextIntoBody(getTextBody('p', 's', 'far')!, 'Last tram'));
    expect(fonts.asked.join()).toContain('Last tram');
    expect(fonts.asked.join()).not.toContain('Quiet harbour');

    // A file that cannot be had is no error: vitest fails the run on one nobody caught.
    await fonts.fail();
  });

  it.each([
    ['Tidy up', async () => tidy()],
    ['By connections', async () => { select('src', 'text'); await byConnections(); }],
  ])('%s goes ahead while the fonts are on their way', async (_name, press) => {
    seed('src', 0, 0);
    seed('text', 400, 700, { type: 'text', data: { content: 'Quiet harbour' } });
    link('src', 'text');
    webFonts();
    mount();
    const before = places();

    await press();

    expect(places()).not.toEqual(before);
  });

  it('brings the row of results under the lowest node into view', () => {
    const result = { content: 'https://assets.example.test/a.png', coverUrl: null, width: 512, height: 512, duration: null, mimeType: 'image/png', size: 10 };
    seed('a', 0, 0);
    seed('several', 400, 0, {
      data: { content: result.content, mediaWidth: 280, mediaHeight: 280, results: [{ status: 'done', result }, { status: 'done', result }], selectedResult: 0 },
    });
    link('a', 'several');
    mount();

    tidy();

    expect(centre().y).toBeCloseTo((288 + 108) / 2 + Math.min(...Object.values(places()).map((at) => at.y)));
  });

  it('comes no closer than opening the canvas does', () => {
    // Small enough together for the camera to have room to come closer.
    seed('a', 0, 0, { type: 'group', data: { width: 40, height: 40 } });
    seed('b', 0, 100, { type: 'group', data: { width: 40, height: 40 } });
    mount();

    tidy();

    expect(moved.viewports.at(-1)!.zoom).toBeLessThanOrEqual(1);
  });

  it('writes nothing the second time from the fractional places a drag leaves', () => {
    // 166 / 0.73 moved by its whole travel lands a rounding hair off -873.
    seed('a', -900 / 0.73, 0);
    seed('b', 166 / 0.73, 0);
    link('a', 'b');
    mount();
    tidy();
    const before = places();
    expect(before['b'].x).not.toBe(-873);
    expect(before['b'].x).toBeCloseTo(-873);
    const undoable = steps();

    tidy();

    expect(places()).toEqual(before);
    expect(steps()).toBe(undoable);
  });

  it('centres the camera on where everything ends up, what stays and a pin above its tip included', () => {
    seed('a', 0, 5000);
    seed('b', 0, 6000);
    seed('pin', 100, 4000, { type: 'annotation' });
    link('a', 'b');
    mount();

    tidy();

    // a and b end side by side at y 5000; the pin is drawn above y 4000.
    const pin = readNodes(getDoc(NAME)).find((node) => node.id === 'pin')!;
    expect(pin.position).toEqual({ x: 100, y: 4000 });
    expect(centre().x).toBeCloseTo((288 + 72 + 288) / 2);
    expect(centre().y).toBeLessThan((4000 + 5000 + 192) / 2);
    expect(centre().y).toBeGreaterThan((3700 + 5000 + 192) / 2);
  });

  it('leaves the camera where it is when the write is refused', () => {
    seed('a', 500, 500);
    seed('b', 0, 0);
    link('a', 'b');
    mount();
    const before = places();
    act(() => enterSize(NAME, 'F'));

    tidy();

    expect(places()).toEqual(before);
    expect(moved.viewports).toHaveLength(0);
  });

  it('writes nothing and adds no undo step on a canvas already tidy, and still brings it all into view', () => {
    seed('a', 0, 0);
    seed('b', 400, 300);
    link('a', 'b');
    mount();
    tidy();
    const before = places();
    const undoable = steps();

    tidy();

    expect(places()).toEqual(before);
    expect(steps()).toBe(undoable);
    expect(moved.viewports).toHaveLength(2);
  });

  it('does nothing for a viewer, whose request is dropped', () => {
    seed('a', 0, 0);
    seed('b', 0, 300);
    link('a', 'b');
    mount(true);
    const before = places();

    tidy();

    expect(places()).toEqual(before);
    expect(useCanvasStore.getState().pendingTidyUp).toBe(false);
  });
});

describe('whether Tidy up can run, as the toolbar reads it', () => {
  it('needs two top-level nodes that are neither notes nor locked', async () => {
    seed('a', 0, 0);
    seed('lock', 400, 0, { data: { locked: true } });
    seed('note', 0, 400, { type: 'annotation' });
    mount();
    expect(useCanvasStore.getState().canTidyUp).toBe(false);

    act(() => seed('b', 800, 0));

    await waitFor(() => expect(useCanvasStore.getState().canTidyUp).toBe(true));
  });

  it('is off for a viewer', () => {
    seed('a', 0, 0);
    seed('b', 400, 0);
    mount(true);

    expect(useCanvasStore.getState().canTidyUp).toBe(false);
  });
});

describe('Arrange, by connections', () => {
  it('arranges only the selected nodes and leaves the camera where it is', async () => {
    seed('a', 500, 100);
    seed('b', 100, 500);
    seed('other', 2000, 2000);
    link('a', 'b');
    link('b', 'other');
    mount();
    select('a', 'b');

    await byConnections();

    expect(places()).toEqual({ a: { x: 100, y: 100 }, b: { x: 460, y: 100 }, other: { x: 2000, y: 2000 } });
    expect(moved.viewports).toHaveLength(0);
  });

  it('writes nothing for a selection already in place, even beside a Group whose member reaches past its frame', async () => {
    seed('g', 2000, 0, { type: 'group', data: { width: 300, height: 100 } });
    seed('m', 24, 24, { parentId: 'g' });
    seed('a', 0, 0);
    seed('b', 360, 0);
    link('a', 'b');
    mount();
    const before = readNodes(getDoc(NAME));
    const undoable = steps();
    select('a', 'b');

    await byConnections();

    expect(readNodes(getDoc(NAME))).toEqual(before);
    expect(steps()).toBe(undoable);
  });

  it('keeps the order of a grid whose first node has results under it', async () => {
    const result = { content: 'https://assets.example.test/a.png', coverUrl: null, width: 512, height: 512, duration: null, mimeType: 'image/png', size: 10 };
    seed('a', 0, 0, { data: { content: result.content, mediaWidth: 280, mediaHeight: 280, results: [{ status: 'done', result }, { status: 'done', result }], selectedResult: 0 } });
    seed('b', 400, 0);
    seed('c', 0, 336);
    seed('d', 400, 336);
    mount();
    select('a', 'b', 'c', 'd');

    await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
    await userEvent.click(await screen.findByTestId('group-toolbar-arrange-row'));

    const now = places();
    expect(Object.keys(now).sort((p, q) => now[p].x - now[q].x)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('arranges inside a Group picked on its own, fits its frame, and carries a member\'s note', async () => {
    seed('g', 1000, 1000, { type: 'group', data: { width: 900, height: 900 } });
    seed('b', 24, 24, { parentId: 'g' });
    seed('a', 24, 400, { parentId: 'g' });
    seed('note', 1000 + 24 + 10, 1000 + 400 + 10, { type: 'annotation' });
    link('a', 'b');
    mount();
    select('g');

    await byConnections();

    const now = places();
    expect(now['g']).toEqual({ x: 1000, y: 1000 });
    expect(now['a']).toEqual({ x: 24, y: 24 });
    expect(now['b']).toEqual({ x: 24 + 360, y: 24 });
    expect(now['note']).toEqual({ x: 1034, y: 1034 });
    const group = readNodes(getDoc(NAME)).find((node) => node.id === 'g');
    expect(group?.data).toMatchObject({ width: 24 + 288 + 72 + 288 + 24, height: 24 + 194 + 24 });
  });

  it('writes nothing the second time inside a Group, one that holds a locked member included', async () => {
    for (const locked of [false, true]) {
      const g = `g-${String(locked)}`;
      const at = locked ? 3000 : 1000 / 0.73;
      seed(g, at, at, { type: 'group', data: { width: 1500, height: 1500 } });
      seed(`${g}-stay`, 124, 124, { parentId: g, data: { locked } });
      seed(`${g}-up`, 700, 700, { parentId: g });
      seed(`${g}-loose`, 24, 900, { parentId: g });
      link(`${g}-up`, `${g}-stay`);
    }
    mount();
    for (const g of ['g-false', 'g-true']) {
      select(g);
      await byConnections();
      const before = places();
      const undoable = steps();

      select(g);
      await byConnections();

      expect(places(), g).toEqual(before);
      expect(steps(), g).toBe(undoable);
    }
  });

  it.each(['flow', 'grid', 'row', 'column'])('writes nothing the second time for a Group whose member reaches past its frame: %s', async (kind) => {
    seed('g', 900, 500, { type: 'group', data: { width: 340, height: 240 } });
    seed('m', 60, 24, { parentId: 'g', data: { content: 'https://assets.example.test/a.png', mediaWidth: 278, mediaHeight: 496 } });
    seed('a', 0, 0);
    seed('b', 2000, 1200);
    link('a', 'g');
    link('g', 'b');
    mount();
    const press = async (): Promise<void> => {
      select('g', 'a', 'b');
      await userEvent.click(await screen.findByTestId('group-toolbar-arrange'));
      await userEvent.click(await screen.findByTestId(`group-toolbar-arrange-${kind}`));
    };
    await press();
    const before = readNodes(getDoc(NAME));
    const undoable = steps();
    // The Group travelled, so the first press sized it around its member.
    expect(before.find((node) => node.id === 'g')?.data).toMatchObject({ width: 60 + 288 + 24 });

    await press();

    expect(readNodes(getDoc(NAME))).toEqual(before);
    expect(steps()).toBe(undoable);
  });

  it('starts from the Group\'s own corner, not from where its members stand', async () => {
    seed('g', 1000, 1000, { type: 'group', data: { width: 1500, height: 1500 } });
    seed('b', 600, 600, { parentId: 'g' });
    seed('a', 600, 1000, { parentId: 'g' });
    link('a', 'b');
    mount();
    select('g');

    await byConnections();

    const now = places();
    expect(now['g']).toEqual({ x: 1000, y: 1000 });
    expect(now['a']).toEqual({ x: 24, y: 24 });
  });
});
