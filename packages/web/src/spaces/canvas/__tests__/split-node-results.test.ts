// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Splitting a node's results into nodes of their own (inner#2037, design 2.4
 * and 4.2).
 *
 * The done results land right of the original node, one node each holding
 * that result: two in one column, four in two rows of two filled row by row,
 * with a failed cell's place left empty. The new nodes sit in one new group
 * named `SPLIT-<original name>`, the way a grid tool groups its tiles
 * (`groupResults` in `mini-tool/start-mini-tool-run.ts`), and the original
 * node has an edge to each. The nodes, the group and the edges are one undo
 * step. Every press splits again, into a new group right of the ones before.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { setLocale, setLocaleMessages, type CanvasNodeFields, type NodeResultCell, type NodeTaskResult } from '@breatic/shared';
import type * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _resetCanvasUndoCacheForTests, addNode, getCanvasUndoManager } from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { canvasApi } from '@web/data/api/canvas';
import { NODE_STEP } from '@web/spaces/canvas/drop-layout';
import { EMPTY_NODE_SIZE } from '@web/spaces/canvas/group-geometry';
import { collectAddresses } from '@web/spaces/canvas/paste-addresses';
import { splitNodeResults } from '@web/spaces/canvas/split-node-results';

const PID = 'p-split';
const SID = 's-split';
const ORIGIN = { x: 100, y: 200 };

/**
 * A done cell.
 * @param content - Its address.
 * @returns The cell.
 */
function done(content: string): NodeResultCell {
  const result: NodeTaskResult = { content, coverUrl: null, width: 1024, height: 1024, duration: null, mimeType: 'image/png', size: 4096 };
  return { status: 'done', result };
}

const FAILED: NodeResultCell = { status: 'failed', reason: 'The model refused the prompt.' };

/**
 * Add the original image node, top-level at {@link ORIGIN}, holding these results.
 * @param results - The run's cells.
 * @returns The canvas document.
 */
function original(results: NodeResultCell[]): Y.Doc {
  addNode(PID, SID, {
    id: 'orig',
    type: 'image',
    position: ORIGIN,
    data: {
      name: 'IMG',
      createdAt: 1000,
      createdBy: 'u1',
      locked: false,
      attachments: [],
      content: 'https://assets.example.test/r0.png',
      outputCount: results.length,
      results,
      selectedResult: 0,
    },
  } as unknown as CanvasNodeFields);
  return getDoc(docName.canvasSpace(PID, SID));
}

/** A node as the test reads it back: its id, type, absolute position, parent and data. */
interface ReadNode {
  id: string;
  type: unknown;
  abs: { x: number; y: number };
  parentId: unknown;
  data: Record<string, unknown>;
}

/**
 * Every node in the document, with absolute positions resolved through its group.
 * @param doc - The canvas document.
 * @returns The nodes.
 */
function readNodes(doc: Y.Doc): ReadNode[] {
  const nodes = doc.getMap<Y.Map<unknown>>('nodesMap');
  const out: ReadNode[] = [];
  nodes.forEach((node, id) => {
    const position = node.get('position') as { x: number; y: number };
    const parentId = node.get('parentId');
    const parent = typeof parentId === 'string' ? nodes.get(parentId) : undefined;
    const offset = (parent?.get('position') as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
    out.push({
      id,
      type: node.get('type'),
      abs: { x: position.x + offset.x, y: position.y + offset.y },
      parentId,
      data: (node.get('data') as Y.Map<unknown>).toJSON(),
    });
  });
  return out;
}

/**
 * The split nodes, keyed by the content each holds.
 * @param doc - The canvas document.
 * @returns Content address to node.
 */
function splitByContent(doc: Y.Doc): Map<string, ReadNode> {
  return new Map(
    readNodes(doc)
      .filter((node) => node.id !== 'orig' && node.type !== 'group')
      .map((node) => [node.data.content as string, node]),
  );
}

/**
 * The original node's data map.
 * @param doc - The canvas document.
 * @returns Its data.
 */
function originalData(doc: Y.Doc): Y.Map<unknown> {
  return (doc.getMap<Y.Map<unknown>>('nodesMap').get('orig') as Y.Map<unknown>).get('data') as Y.Map<unknown>;
}

beforeEach(() => {
  _resetForTests();
  _resetCanvasUndoCacheForTests();
});

describe('splitNodeResults — where the results land', () => {
  it('puts two results in one column right of the original, each holding its result', () => {
    const doc = original([done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = splitByContent(doc);
    expect([...split.keys()].sort()).toEqual(['https://assets.example.test/r0.png', 'https://assets.example.test/r1.png']);
    const first = split.get('https://assets.example.test/r0.png')!;
    const second = split.get('https://assets.example.test/r1.png')!;
    expect(first.type).toBe('image');
    expect(first.abs.x).toBeGreaterThanOrEqual(ORIGIN.x + EMPTY_NODE_SIZE.width);
    expect(second.abs.x).toBe(first.abs.x);
    expect(second.abs.y).toBeGreaterThan(first.abs.y);
    expect(first.data).toMatchObject({ mediaWidth: 1024, mediaHeight: 1024, mimeType: 'image/png', createdBy: 'u2' });
    expect(first.data).not.toHaveProperty('results');
    expect(first.data).not.toHaveProperty('selectedResult');
  });

  it('lays four results out two by two, row by row, leaving a failed cell empty', () => {
    const doc = original([
      done('https://assets.example.test/r0.png'),
      FAILED,
      done('https://assets.example.test/r2.png'),
      done('https://assets.example.test/r3.png'),
    ]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = splitByContent(doc);
    expect(split.size).toBe(3);
    const c0 = split.get('https://assets.example.test/r0.png')!.abs;
    const c2 = split.get('https://assets.example.test/r2.png')!.abs;
    const c3 = split.get('https://assets.example.test/r3.png')!.abs;
    expect(c0.x).toBeGreaterThanOrEqual(ORIGIN.x + EMPTY_NODE_SIZE.width);
    // Cell 2 starts the second row under cell 0; cell 3 sits beside it, in
    // the column cell 1 would have taken.
    expect(c2.x).toBe(c0.x);
    expect(c2.y).toBeGreaterThan(c0.y);
    expect(c3.y).toBe(c2.y);
    expect(c3.x).toBeGreaterThanOrEqual(c0.x + EMPTY_NODE_SIZE.width);
  });
});

describe('splitNodeResults — no empty row or column before the first result', () => {
  it('closes up a first row whose cells both failed', () => {
    const doc = original([FAILED, FAILED, done('https://assets.example.test/r2.png'), done('https://assets.example.test/r3.png')]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = splitByContent(doc);
    const c2 = split.get('https://assets.example.test/r2.png')!.abs;
    const c3 = split.get('https://assets.example.test/r3.png')!.abs;
    expect(c2).toEqual({ x: ORIGIN.x + NODE_STEP.x, y: ORIGIN.y });
    expect(c3).toEqual({ x: ORIGIN.x + 2 * NODE_STEP.x, y: ORIGIN.y });
  });

  it('closes up a first column whose cells both failed', () => {
    const doc = original([FAILED, done('https://assets.example.test/r1.png'), FAILED, done('https://assets.example.test/r3.png')]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = splitByContent(doc);
    const c1 = split.get('https://assets.example.test/r1.png')!.abs;
    const c3 = split.get('https://assets.example.test/r3.png')!.abs;
    expect(c1).toEqual({ x: ORIGIN.x + NODE_STEP.x, y: ORIGIN.y });
    expect(c3.x).toBe(c1.x);
    expect(c3.y).toBeGreaterThan(c1.y);
  });
});

// inner#2467: one run may answer up to a hundred layers, laid out near a square.
describe('splitNodeResults — how many columns', () => {
  it.each([[2, 1], [3, 1], [4, 2], [17, 5], [100, 10]])('lays %i pictures out in %i columns, filled row by row', (count, columns) => {
    const url = (index: number): string => `https://assets.example.test/r${String(index)}.png`;
    const doc = original(Array.from({ length: count }, (_, index) => done(url(index))));

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = splitByContent(doc);
    expect(split.size).toBe(count);
    const placed = Array.from({ length: count }, (_, index) => split.get(url(index))!.abs);
    expect(new Set(placed.map((at) => at.x)).size).toBe(columns);
    expect(new Set(placed.map((at) => at.y)).size).toBe(Math.ceil(count / columns));
    placed.forEach((at, index) => {
      expect(at).toEqual({ x: placed[index % columns]!.x, y: placed[index - (index % columns)]!.y });
    });
  });
});

describe('splitNodeResults — a sound node (music and sound effects)', () => {
  it('splits four tracks into four sound nodes in one column, each holding its track', () => {
    const track = (content: string): NodeResultCell => ({
      status: 'done',
      result: { content, coverUrl: null, width: null, height: null, duration: 30, mimeType: 'audio/mpeg', size: 4096 },
    });
    addNode(PID, SID, {
      id: 'orig',
      type: 'audio',
      position: ORIGIN,
      data: {
        name: 'Rain', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [],
        content: 'https://assets.example.test/r0.mp3', outputCount: 4, selectedResult: 0,
        results: [0, 1, 2, 3].map((i) => track(`https://assets.example.test/r${String(i)}.mp3`)),
      },
    } as unknown as CanvasNodeFields);
    const doc = getDoc(docName.canvasSpace(PID, SID));

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = [0, 1, 2, 3].map((i) => splitByContent(doc).get(`https://assets.example.test/r${String(i)}.mp3`)!);
    expect(split.map((node) => node.type)).toEqual(['audio', 'audio', 'audio', 'audio']);
    expect(new Set(split.map((node) => node.abs.x)).size).toBe(1);
    for (let i = 1; i < 4; i++) expect(split[i]!.abs.y).toBeGreaterThan(split[i - 1]!.abs.y);
    expect(split.map((node) => node.data.name)).toEqual(['SPLIT-1-Rain', 'SPLIT-2-Rain', 'SPLIT-3-Rain', 'SPLIT-4-Rain']);
    expect(split[0]!.data).toMatchObject({ duration: 30, mimeType: 'audio/mpeg' });
    expect(split[0]!.data.coverUrl).toBeUndefined();
    expect(readNodes(doc).filter((node) => node.type === 'group').map((group) => group.data.name)).toEqual(['SPLIT-Rain']);
  });
});

describe('splitNodeResults — group and edges', () => {
  it('puts the new nodes in one group named SPLIT-<name> and wires the original to each', () => {
    const doc = original([done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const groups = readNodes(doc).filter((node) => node.type === 'group');
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group.data.name).toBe('SPLIT-IMG');
    const split = [...splitByContent(doc).values()];
    expect(split.map((node) => node.parentId)).toEqual([group.id, group.id]);
    const edges = [...doc.getMap<Y.Map<unknown>>('edgesMap').values()].map((edge) => ({
      source: edge.get('source'),
      target: edge.get('target'),
      toolId: edge.get('toolId'),
    }));
    expect(edges).toHaveLength(2);
    expect(edges.map((edge) => edge.source)).toEqual(['orig', 'orig']);
    // `toolId` tells them from a connection somebody drew.
    expect(edges.every((edge) => edge.toolId !== undefined)).toBe(true);
    expect(edges.map((edge) => edge.target).sort()).toEqual(split.map((node) => node.id).sort());
  });

  it('names each new node SPLIT-<cell number>-<name>, as a mini tool names its tiles', () => {
    const doc = original([
      done('https://assets.example.test/r0.png'),
      FAILED,
      done('https://assets.example.test/r2.png'),
      done('https://assets.example.test/r3.png'),
    ]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const split = splitByContent(doc);
    expect(split.get('https://assets.example.test/r0.png')!.data.name).toBe('SPLIT-1-IMG');
    expect(split.get('https://assets.example.test/r2.png')!.data.name).toBe('SPLIT-3-IMG');
    expect(split.get('https://assets.example.test/r3.png')!.data.name).toBe('SPLIT-4-IMG');
  });

  it('names them after the split button in the interface language, not after cutting a video in two', () => {
    setLocaleMessages('zh-CN', JSON.parse(readFileSync(resolve(process.cwd(), '../../locales/zh-CN.json'), 'utf8')) as Record<string, unknown>);
    setLocale('zh-CN');
    try {
      const doc = original([done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')]);
      splitNodeResults(PID, SID, 'orig', 'u2');
      expect(splitByContent(doc).get('https://assets.example.test/r0.png')!.data.name).toBe('拆分-1-IMG');
      expect(readNodes(doc).filter((node) => node.type === 'group').map((group) => group.data.name)).toEqual(['拆分-IMG']);
    } finally {
      setLocale('en');
    }
  });

  it('writes nothing on the original, leaving its own content and results alone', () => {
    const results = [done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')];
    const doc = original(results);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const data = originalData(doc);
    expect(data.get('results')).toEqual(results);
    expect(data.get('content')).toBe('https://assets.example.test/r0.png');
    expect(data.get('selectedResult')).toBe(0);
  });
});

describe('splitNodeResults — one undo step', () => {
  it('takes back the nodes, the group and the edges with a single undo', () => {
    const doc = original([
      done('https://assets.example.test/r0.png'),
      done('https://assets.example.test/r1.png'),
      done('https://assets.example.test/r2.png'),
      done('https://assets.example.test/r3.png'),
    ]);
    const name = docName.canvasSpace(PID, SID);
    const undo = getCanvasUndoManager(doc, name);
    undo.clear();

    splitNodeResults(PID, SID, 'orig', 'u2');
    expect(readNodes(doc)).toHaveLength(6);
    expect(undo.undoStack).toHaveLength(1);

    undo.undo();

    expect(readNodes(doc).map((node) => node.id)).toEqual(['orig']);
    expect(doc.getMap('edgesMap').size).toBe(0);
  });
});

/**
 * A group's footprint on the canvas.
 * @param doc - The canvas document.
 * @param id - The group's id.
 * @returns Its left, right, top and bottom edges.
 */
function groupBounds(doc: Y.Doc, id: string): { left: number; right: number; top: number; bottom: number } {
  const group = doc.getMap<Y.Map<unknown>>('nodesMap').get(id)!;
  const position = group.get('position') as { x: number; y: number };
  const data = group.get('data') as Y.Map<unknown>;
  return { left: position.x, right: position.x + (data.get('width') as number), top: position.y, bottom: position.y + (data.get('height') as number) };
}

describe('splitNodeResults — splitting again', () => {
  it('puts a second press in a second group right of the first, with its own nodes and edges', () => {
    const doc = original([done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')]);

    const first = splitNodeResults(PID, SID, 'orig', 'u2');
    const second = splitNodeResults(PID, SID, 'orig', 'u2');

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const groups = readNodes(doc).filter((node) => node.type === 'group');
    expect(groups.map((group) => group.id).sort()).toEqual([first!.id, second!.id].sort());
    expect(groups.map((group) => group.data.name)).toEqual(['SPLIT-IMG', 'SPLIT-IMG']);
    const a = groupBounds(doc, first!.id);
    const b = groupBounds(doc, second!.id);
    expect(b.left).toBeGreaterThan(a.right);
    const members = (id: string): string[] => readNodes(doc).filter((node) => node.parentId === id).map((node) => node.id);
    expect(members(first!.id)).toHaveLength(2);
    expect(members(second!.id)).toHaveLength(2);
    expect(members(first!.id).filter((id) => members(second!.id).includes(id))).toEqual([]);
    const targets = [...doc.getMap<Y.Map<unknown>>('edgesMap').values()].map((edge) => edge.get('target') as string);
    expect(targets.sort()).toEqual([...members(first!.id), ...members(second!.id)].sort());
  });

  it('puts the next group right of a group the user moved away from, whichever is further right', () => {
    const doc = original([done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')]);
    const first = splitNodeResults(PID, SID, 'orig', 'u2')!;
    const moved = doc.getMap<Y.Map<unknown>>('nodesMap').get(first.id)!;
    moved.set('position', { x: first.position.x + 2000, y: first.position.y });

    const second = splitNodeResults(PID, SID, 'orig', 'u2')!;

    expect(groupBounds(doc, second.id).left).toBeGreaterThan(groupBounds(doc, first.id).right);
  });
});

describe('splitNodeResults — what it hands back', () => {
  it('returns the group it built: its id, position and footprint', async () => {
    const doc = original([done('https://assets.example.test/r0.png'), done('https://assets.example.test/r1.png')]);

    const built = await splitNodeResults(PID, SID, 'orig', 'u2');

    const group = doc.getMap<Y.Map<unknown>>('nodesMap').get(readNodes(doc).find((node) => node.type === 'group')!.id)!;
    const data = group.get('data') as Y.Map<unknown>;
    expect(built).toEqual({
      id: readNodes(doc).find((node) => node.type === 'group')!.id,
      position: group.get('position'),
      width: data.get('width'),
      height: data.get('height'),
    });
    expect(typeof data.get('width')).toBe('number');
    expect(typeof data.get('height')).toBe('number');
  });

  it('returns nothing when there is nothing to split', async () => {
    original([done('https://assets.example.test/r0.png'), FAILED]);

    expect(await splitNodeResults(PID, SID, 'orig', 'u2')).toBeUndefined();
  });
});

describe('splitNodeResults — history of the new nodes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records each new node with its content the way a duplicate does, in one paste request', async () => {
    const paste = vi.spyOn(canvasApi, 'paste').mockResolvedValue({ map: {}, media: {} });
    const doc = original([
      done('https://assets.example.test/r0.png'),
      FAILED,
      done('https://assets.example.test/r2.png'),
    ]);

    await splitNodeResults(PID, SID, 'orig', 'u2');

    await vi.waitFor(() => expect(paste).toHaveBeenCalledOnce());
    const split = splitByContent(doc);
    const body = paste.mock.calls[0][0];
    expect(body.project_id).toBe(PID);
    expect([...body.history ?? []].sort((a, b) => a.content.localeCompare(b.content))).toEqual(
      ['https://assets.example.test/r0.png', 'https://assets.example.test/r2.png'].map((content) => ({
        node_id: split.get(content)!.id,
        kind: 'media',
        content,
        width: 1024,
        height: 1024,
        mimeType: 'image/png',
        size: 4096,
      })),
    );
  });
});

describe('splitNodeResults — the history request names the media', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the split nodes\' media addresses with their history, as a duplicate does', async () => {
    const paste = vi.spyOn(canvasApi, 'paste').mockResolvedValue({ map: {}, media: {} });
    const stored = (i: number): string => `https://assets.example.test/studio-1/2026-11-29/1700000000000_0000000${i}-1111-4111-8111-111111111111.png`;
    const doc = original([done(stored(0)), done(stored(1))]);

    await splitNodeResults(PID, SID, 'orig', 'u2');

    await vi.waitFor(() => expect(paste).toHaveBeenCalledOnce());
    const nodes = doc.getMap<Y.Map<unknown>>('nodesMap');
    const split = [...splitByContent(doc).values()].map((node) => {
      const live = nodes.get(node.id)!;
      return { id: node.id, type: node.type, position: live.get('position'), data: node.data } as unknown as Parameters<typeof collectAddresses>[0][number];
    });
    const expected = collectAddresses(split);
    expect(expected.urls.sort()).toEqual([stored(0), stored(1)]);
    const body = paste.mock.calls[0][0];
    expect([...body.urls].sort()).toEqual(expected.urls);
    expect(body.pairs).toEqual(expected.pairs);
  });
});

describe('splitNodeResults — results with no usable size', () => {
  it.each([
    ['undefined', undefined],
    ['zero', 0],
    ['null', null],
  ])('writes finite positions and sizes when a done result\'s width and height are %s', (_label, size) => {
    /**
     * A done cell whose size is unusable.
     * @param content - Its address.
     * @returns The cell.
     */
    const sizeless = (content: string): NodeResultCell => {
      const cell = done(content) as Extract<NodeResultCell, { status: 'done' }>;
      return { status: 'done', result: { ...cell.result, width: size, height: size } as unknown as NodeTaskResult };
    };
    const doc = original([
      sizeless('https://assets.example.test/r0.png'),
      sizeless('https://assets.example.test/r1.png'),
      sizeless('https://assets.example.test/r2.png'),
      sizeless('https://assets.example.test/r3.png'),
    ]);

    splitNodeResults(PID, SID, 'orig', 'u2');

    const nodes = doc.getMap<Y.Map<unknown>>('nodesMap');
    const written = [...nodes.entries()].filter(([id]) => id !== 'orig');
    expect(written).toHaveLength(5);
    for (const [, node] of written) {
      const position = node.get('position') as { x: unknown; y: unknown };
      expect(Number.isFinite(position.x)).toBe(true);
      expect(Number.isFinite(position.y)).toBe(true);
      const data = node.get('data') as Y.Map<unknown>;
      for (const value of [node.get('width'), node.get('height'), data.get('width'), data.get('height')]) {
        if (value !== undefined) expect(Number.isFinite(value)).toBe(true);
      }
    }
    const group = written.find(([, node]) => node.get('type') === 'group')![1].get('data') as Y.Map<unknown>;
    expect(Number.isFinite(group.get('width'))).toBe(true);
    expect(Number.isFinite(group.get('height'))).toBe(true);
  });
});
