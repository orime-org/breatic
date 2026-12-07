// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Picking one of a node's results, and what a history restore does to them
 * (inner#2037, design 2.2 and 4.3).
 *
 * Clicking a done thumbnail is the user choosing which result the node shows,
 * the same kind of write as a history restore (`restoreNodeMedia`): the
 * selection, the content and the media land in one `CONTENT_WRITE`
 * transaction, which the canvas undo manager does not track. A failed cell
 * cannot be chosen. A node's strip follows its history: restoring an entry
 * from a run of several results brings back that run's strip with the entry's
 * cell marked, and restoring any other entry leaves the node with no strip.
 */

import type { CanvasNodeFields, NodeResultCell, NodeTaskResult } from '@breatic/shared';
import type * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';

import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import {
  CONTENT_WRITE,
  _resetCanvasUndoCacheForTests,
  addNode,
  getCanvasUndoManager,
  restoreNodeMedia,
  selectNodeResult,
} from '@web/data/yjs/canvas-space';
import { toNodeView } from '@web/data/yjs/node-view';

const PID = 'p-results';
const SID = 's-results';

/**
 * A done result.
 * @param content - Its address.
 * @param width - Its pixel width.
 * @returns The result.
 */
function media(content: string, width = 1024): NodeTaskResult {
  return { content, coverUrl: null, width, height: 768, duration: null, mimeType: 'image/png', size: 4096 };
}

const RESULTS: NodeResultCell[] = [
  { status: 'done', result: media('https://assets.example.test/a.png', 1024) },
  { status: 'failed', reason: 'The model refused the prompt.' },
  { status: 'done', result: media('https://assets.example.test/c.png', 1536) },
  { status: 'done', result: media('https://assets.example.test/d.png', 2048) },
];

/**
 * Add an image node holding a run of four results with the first selected.
 * @param type - The node's modality.
 * @returns The node's live data map.
 */
function nodeWithResults(type: 'image' | 'video' = 'image'): Y.Map<unknown> {
  const fields = {
    id: 'n1',
    type,
    position: { x: 0, y: 0 },
    data: {
      name: 'IMG',
      createdAt: 1000,
      createdBy: 'u1',
      locked: false,
      attachments: [],
      content: 'https://assets.example.test/a.png',
      mediaWidth: 1024,
      mediaHeight: 768,
      outputCount: 4,
      results: RESULTS,
      selectedResult: 0,
    },
  } as unknown as CanvasNodeFields;
  addNode(PID, SID, fields);
  const doc = getDoc(docName.canvasSpace(PID, SID));
  return (doc.getMap('nodesMap').get('n1') as Y.Map<unknown>).get('data') as Y.Map<unknown>;
}

beforeEach(() => {
  _resetForTests();
  _resetCanvasUndoCacheForTests();
});

describe('selectNodeResult — clicking a done thumbnail', () => {
  it('puts that result on the node: selection, content and media', () => {
    const data = nodeWithResults();

    selectNodeResult(PID, SID, 'n1', 2);

    expect(data.get('selectedResult')).toBe(2);
    expect(data.get('content')).toBe('https://assets.example.test/c.png');
    expect(data.get('mediaWidth')).toBe(1536);
    expect(data.get('mimeType')).toBe('image/png');
    expect(data.get('results')).toEqual(RESULTS);
  });

  it('writes in one CONTENT_WRITE transaction that the undo stack does not take', () => {
    nodeWithResults();
    const name = docName.canvasSpace(PID, SID);
    const doc = getDoc(name);
    const undo = getCanvasUndoManager(doc, name);
    undo.clear();
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      origins.push(tr.origin);
    });

    selectNodeResult(PID, SID, 'n1', 3);

    expect(origins).toEqual([CONTENT_WRITE]);
    expect(undo.undoStack).toHaveLength(0);
    const data = (doc.getMap('nodesMap').get('n1') as Y.Map<unknown>).get('data') as Y.Map<unknown>;
    expect(data.get('content')).toBe('https://assets.example.test/d.png');
  });

  it('does nothing for a failed cell', () => {
    const data = nodeWithResults();
    const before = data.toJSON();
    const doc = getDoc(docName.canvasSpace(PID, SID));
    let transactions = 0;
    doc.on('afterTransaction', () => {
      transactions += 1;
    });

    selectNodeResult(PID, SID, 'n1', 1);

    expect(transactions).toBe(0);
    expect(data.toJSON()).toEqual(before);
  });

  it('gives a video its cover from the picked cell', () => {
    const data = nodeWithResults('video');
    data.set('results', [
      { status: 'done', result: { ...media('https://assets.example.test/a.mp4'), coverUrl: 'https://assets.example.test/a.jpg', duration: 5 } },
      { status: 'done', result: { ...media('https://assets.example.test/b.mp4'), coverUrl: 'https://assets.example.test/b.jpg', duration: 8 } },
    ]);

    selectNodeResult(PID, SID, 'n1', 1);

    expect(data.get('content')).toBe('https://assets.example.test/b.mp4');
    expect(data.get('coverUrl')).toBe('https://assets.example.test/b.jpg');
    expect(data.get('duration')).toBe(8);
    expect(data.get('selectedResult')).toBe(1);
  });
});

describe('restoreNodeMedia — the strip follows the restored history entry', () => {
  const MEDIA = { coverUrl: null, width: 640, height: 480, duration: null, mimeType: 'image/png', size: 100 };
  /** A run of two results, the second failed, as a history row of it carries them. */
  const RUN: NodeResultCell[] = [
    { status: 'done', result: media('https://assets.example.test/e.png', 640) },
    { status: 'failed', reason: 'The model refused the prompt.' },
  ];

  it('brings back the run of the entry with its cell marked', () => {
    const data = nodeWithResults();

    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/e.png', media: MEDIA, run: { results: RUN, resultIndex: 0 } });

    expect(data.get('content')).toBe('https://assets.example.test/e.png');
    expect(data.get('results')).toEqual(RUN);
    expect(data.get('selectedResult')).toBe(0);
  });

  it('brings back a run onto a node that holds none', () => {
    addNode(PID, SID, { id: 'n2', type: 'image', position: { x: 0, y: 0 }, data: { name: 'IMG', createdAt: 1, createdBy: 'u1', locked: false, attachments: [] } } as unknown as CanvasNodeFields);
    const data = (getDoc(docName.canvasSpace(PID, SID)).getMap('nodesMap').get('n2') as Y.Map<unknown>).get('data') as Y.Map<unknown>;

    restoreNodeMedia(PID, SID, 'n2', { content: 'https://assets.example.test/e.png', media: MEDIA, run: { results: RUN, resultIndex: 0 } });

    expect(data.get('results')).toEqual(RUN);
    expect(data.get('selectedResult')).toBe(0);
  });

  it('takes away the strip when the entry came from no run of several results', () => {
    const data = nodeWithResults();

    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/history.png', media: MEDIA });

    expect(data.get('content')).toBe('https://assets.example.test/history.png');
    expect(data.has('results')).toBe(false);
    expect(data.has('selectedResult')).toBe(false);
  });

  it.each([
    ['results that are not cells', { results: [{ status: 'done' }], resultIndex: 0 }],
    ['results that are not a list', { results: 'many', resultIndex: 0 }],
    ['an index past the cells', { results: RUN, resultIndex: 2 }],
    ['an index on a failed cell', { results: RUN, resultIndex: 1 }],
    ['no index', { results: RUN }],
  ])('treats %s as no run', (_label, run) => {
    const data = nodeWithResults();

    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/history.png', media: MEDIA, run });

    expect(data.has('results')).toBe(false);
    expect(data.has('selectedResult')).toBe(false);
  });
});

describe('toNodeView carries the run fields the strip and the panel read', () => {
  it('passes outputCount, results and selectedResult through for image and video', () => {
    for (const type of ['image', 'video'] as const) {
      const fields = {
        id: 'v1',
        type,
        position: { x: 0, y: 0 },
        data: {
          name: 'N', createdAt: 1, createdBy: 'u1', locked: false, attachments: [],
          outputCount: 4, results: RESULTS, selectedResult: 2,
        },
      } as unknown as CanvasNodeFields;

      const view = toNodeView(fields);

      expect(view?.data).toMatchObject({ outputCount: 4, results: RESULTS, selectedResult: 2 });
    }
  });
});
