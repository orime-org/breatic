// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A node's `data.draft` follows the content the user puts on it (inner#2410, design 5.4 and 6).
 *
 * `data.draft` says the node's current content is a Seedance 2.5 draft; the badge and the "make the final" strip read
 * it. Every browser path that writes `content` decides it in the same transaction: picking a result of the strip
 * (`selectNodeResult`) writes the picked cell's draft or deletes the field; a history restore (`restoreNodeMedia`,
 * handed the row's metadata as `run`, as `CanvasSpace` hands it) writes the row's `metadata.draft` or deletes the
 * field, and so does every other caller of it (an upload's landing, a content replacement), which passes none.
 * Invariant (design 6.5): whenever `data.draft` is present, the content is that draft's result.
 */

import type { CanvasNodeFields, NodeResultCell, NodeTaskResult } from '@breatic/shared';
import type * as Y from 'yjs';
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';

import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import {
  CONTENT_WRITE,
  _resetCanvasUndoCacheForTests,
  addNode,
  restoreNodeMedia,
  selectNodeResult,
} from '@web/data/yjs/canvas-space';
import { toNodeView } from '@web/data/yjs/node-view';

const PID = 'p-draft';
const SID = 's-draft';
const MEDIA = { coverUrl: 'https://assets.example.test/h.jpg', width: 854, height: 480, duration: 8, mimeType: 'video/mp4', size: 100 };

/** What a draft result carries about itself (design 5.3). */
interface DraftInfo {
  taskId: string;
  resultIndex: number;
  createdAt: number;
  duration: number;
  aspectRatio: string;
  videoSeconds: number;
}

/**
 * The draft info of one result.
 * @param taskId - The draft task.
 * @param resultIndex - Its place in the run.
 * @returns The info.
 */
function info(taskId: string, resultIndex: number): DraftInfo {
  return { taskId, resultIndex, createdAt: 1_765_000_000_000, duration: 8, aspectRatio: '16:9', videoSeconds: 0 };
}

/**
 * One done video result, a draft when `draft` is given.
 * @param content - Its address.
 * @param draft - Its draft info, if any.
 * @returns The result.
 */
function video(content: string, draft?: DraftInfo): NodeTaskResult {
  const result = { content, coverUrl: `${content}.jpg`, width: 854, height: 480, duration: 8, mimeType: 'video/mp4', size: 4096 };
  return (draft === undefined ? result : { ...result, draft }) as NodeTaskResult;
}

/**
 * Add a video node holding a run of results, the first shown, and `data.draft` as collab left it.
 * @param results - The run's cells.
 * @returns The node's live data map.
 */
function nodeWithRun(results: NodeResultCell[]): Y.Map<unknown> {
  const first = results.findIndex((cell) => cell.status === 'done');
  const shown = results[first];
  const shownResult = shown?.status === 'done' ? (shown.result as NodeTaskResult & { draft?: DraftInfo }) : undefined;
  addNode(PID, SID, {
    id: 'n1',
    type: 'video',
    position: { x: 0, y: 0 },
    data: {
      name: 'VID', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [],
      content: shownResult?.content,
      results,
      selectedResult: first,
      ...(shownResult?.draft !== undefined && { draft: shownResult.draft }),
    },
  } as unknown as CanvasNodeFields);
  return (getDoc(docName.canvasSpace(PID, SID)).getMap('nodesMap').get('n1') as Y.Map<unknown>).get('data') as Y.Map<unknown>;
}

beforeEach(() => {
  _resetForTests();
  _resetCanvasUndoCacheForTests();
});

describe('selectNodeResult writes data.draft from the picked cell', () => {
  it('writes the picked draft cell\'s draft beside its content', () => {
    const data = nodeWithRun([
      { status: 'done', result: video('https://assets.example.test/a.mp4') },
      { status: 'done', result: video('https://assets.example.test/b.mp4', info('task-r', 1)) },
    ]);
    expect(data.has('draft')).toBe(false);

    selectNodeResult(PID, SID, 'n1', 1);

    expect(data.get('content')).toBe('https://assets.example.test/b.mp4');
    expect(data.get('draft')).toEqual(info('task-r', 1));
  });

  it('moves data.draft to the other draft cell picked', () => {
    const data = nodeWithRun([
      { status: 'done', result: video('https://assets.example.test/a.mp4', info('task-r', 0)) },
      { status: 'done', result: video('https://assets.example.test/b.mp4', info('task-r', 1)) },
    ]);

    selectNodeResult(PID, SID, 'n1', 1);

    expect(data.get('draft')).toEqual(info('task-r', 1));
  });

  it('deletes data.draft when the picked cell is no draft', () => {
    const data = nodeWithRun([
      { status: 'done', result: video('https://assets.example.test/a.mp4', info('task-r', 0)) },
      { status: 'done', result: video('https://assets.example.test/b.mp4') },
    ]);
    expect(data.get('draft')).toEqual(info('task-r', 0));

    selectNodeResult(PID, SID, 'n1', 1);

    expect(data.get('content')).toBe('https://assets.example.test/b.mp4');
    expect(data.has('draft')).toBe(false);
  });

  it('writes data.draft in the same CONTENT_WRITE transaction as the content', () => {
    nodeWithRun([
      { status: 'done', result: video('https://assets.example.test/a.mp4') },
      { status: 'done', result: video('https://assets.example.test/b.mp4', info('task-r', 1)) },
    ]);
    const doc = getDoc(docName.canvasSpace(PID, SID));
    const seen: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      const data = (doc.getMap('nodesMap').get('n1') as Y.Map<unknown>).get('data') as Y.Map<unknown>;
      seen.push([tr.origin, data.get('content'), data.get('draft')]);
    });

    selectNodeResult(PID, SID, 'n1', 1);

    expect(seen).toEqual([[CONTENT_WRITE, 'https://assets.example.test/b.mp4', info('task-r', 1)]]);
  });
});

describe('restoreNodeMedia writes data.draft from the history row', () => {
  it('writes the row\'s metadata.draft when the restored entry was a draft', () => {
    const data = nodeWithRun([{ status: 'done', result: video('https://assets.example.test/a.mp4') }]);

    // CanvasSpace hands the history row's metadata as `run`.
    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/h.mp4', media: MEDIA, run: { draft: info('task-h', 0) } as never });

    expect(data.get('content')).toBe('https://assets.example.test/h.mp4');
    expect(data.get('draft')).toEqual(info('task-h', 0));
  });

  it('writes the draft of a row from a run of several, with that run\'s strip', () => {
    const data = nodeWithRun([{ status: 'done', result: video('https://assets.example.test/a.mp4') }]);
    const run: NodeResultCell[] = [
      { status: 'done', result: video('https://assets.example.test/r0.mp4', info('task-h', 0)) },
      { status: 'done', result: video('https://assets.example.test/r1.mp4', info('task-h', 1)) },
    ];

    restoreNodeMedia(PID, SID, 'n1', {
      content: 'https://assets.example.test/r1.mp4', media: MEDIA, run: { results: run, resultIndex: 1, draft: info('task-h', 1) } as never,
    });

    expect(data.get('selectedResult')).toBe(1);
    expect(data.get('draft')).toEqual(info('task-h', 1));
  });

  it('deletes data.draft when the restored row was no draft', () => {
    const data = nodeWithRun([{ status: 'done', result: video('https://assets.example.test/a.mp4', info('task-r', 0)) }]);
    expect(data.get('draft')).toEqual(info('task-r', 0));

    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/h.mp4', media: MEDIA, run: { credits: 3 } as never });

    expect(data.get('content')).toBe('https://assets.example.test/h.mp4');
    expect(data.has('draft')).toBe(false);
  });

  it('deletes data.draft for an upload landing or a replacement, which pass no row', () => {
    const data = nodeWithRun([{ status: 'done', result: video('https://assets.example.test/a.mp4', info('task-r', 0)) }]);

    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/upload.mp4', media: MEDIA });

    expect(data.has('draft')).toBe(false);
  });
});

describe('toNodeView carries the draft the badge and the strip read', () => {
  it('passes data.draft and each cell\'s draft through for a video node', () => {
    const cells: NodeResultCell[] = [
      { status: 'done', result: video('https://assets.example.test/a.mp4', info('task-r', 0)) },
      { status: 'done', result: video('https://assets.example.test/b.mp4') },
    ];
    const view = toNodeView({
      id: 'v1', type: 'video', position: { x: 0, y: 0 },
      data: { name: 'V', createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://assets.example.test/a.mp4', results: cells, selectedResult: 0, draft: info('task-r', 0) },
    } as unknown as CanvasNodeFields);

    expect((view?.data as { draft?: unknown }).draft).toEqual(info('task-r', 0));
    expect((view?.data as { results?: NodeResultCell[] }).results).toEqual(cells);
  });
});

/** One user action in a random sequence. */
type Op =
  | { kind: 'land'; cells: boolean[] }
  | { kind: 'select'; index: number }
  | { kind: 'restore'; draft: boolean };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('land' as const), cells: fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }) }),
  fc.record({ kind: fc.constant('select' as const), index: fc.integer({ min: 0, max: 3 }) }),
  fc.record({ kind: fc.constant('restore' as const), draft: fc.boolean() }),
);

describe('property: data.draft names exactly the draft the node shows (critical path, Yjs, design 6.5)', () => {
  it('holds after every select, restore and landing of any sequence', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 10 }), (ops) => {
        _resetForTests();
        _resetCanvasUndoCacheForTests();
        const data = nodeWithRun([{ status: 'done', result: video('https://assets.example.test/start.mp4') }]);
        /** Each content address that reached the node, and its draft if it is one. */
        const draftOf = new Map<string, DraftInfo | undefined>([['https://assets.example.test/start.mp4', undefined]]);
        ops.forEach((op, step) => {
          const taskId = `task-${String(step)}`;
          if (op.kind === 'land') {
            // A landing is collab's write (node-task-counts-draft.test.ts in collab pins it): the cells, the first
            // shown, and data.draft from it. Here it only sets up the node the browser acts on.
            const cells: NodeResultCell[] = op.cells.map((isDraft, index) => {
              const content = `https://assets.example.test/${taskId}/${String(index)}.mp4`;
              const draft = isDraft ? info(taskId, index) : undefined;
              draftOf.set(content, draft);
              return { status: 'done', result: video(content, draft) };
            });
            const first = cells[0];
            const shown = first?.status === 'done' ? (first.result as NodeTaskResult & { draft?: DraftInfo }) : undefined;
            getDoc(docName.canvasSpace(PID, SID)).transact(() => {
              data.set('content', shown?.content);
              data.set('results', cells);
              data.set('selectedResult', 0);
              if (shown?.draft === undefined) data.delete('draft');
              else data.set('draft', shown.draft);
            });
          } else if (op.kind === 'select') {
            selectNodeResult(PID, SID, 'n1', op.index);
          } else {
            const content = `https://assets.example.test/${taskId}/history.mp4`;
            const draft = op.draft ? info(taskId, 0) : undefined;
            draftOf.set(content, draft);
            restoreNodeMedia(PID, SID, 'n1', { content, media: MEDIA, run: (draft === undefined ? {} : { draft }) as never });
          }
          const content = data.get('content') as string;
          const draft = data.get('draft') as DraftInfo | undefined;
          expect(draft).toEqual(draftOf.get(content));
        });
      }),
    );
  });
});
