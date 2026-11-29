// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Copying a node that holds several results (inner#2037, design 4.3).
 *
 * The done results and which one is selected are content and go with the
 * copy; a failed cell is the run's state, like `errorMessage`, and the split
 * mark belongs to the original's split, so neither is copied.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { NodeResultCell } from '@breatic/shared';

import { captureClipboard, cloneForPaste, parseClipboard, serializeClipboard } from '@web/spaces/canvas/node-clipboard';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';

const PROJECT = 'clip-results-project';
const SPACE = 'clip-results-space';

/**
 * A done cell.
 * @param content - Its address.
 * @returns The cell.
 */
function done(content: string): NodeResultCell {
  return { status: 'done', result: { content, coverUrl: null, width: 800, height: 600, duration: null, mimeType: 'image/png', size: 1000 } };
}

/**
 * Attach an image node holding these results, then return its data map.
 * @param fields - The node's data fields.
 * @returns The data map.
 */
function source(fields: Record<string, unknown>): Y.Map<unknown> {
  const doc = getDoc(docName.canvasSpace(PROJECT, SPACE));
  const node = new Y.Map<unknown>();
  doc.getMap('nodesMap').set('src', node);
  node.set('type', 'image');
  const data = new Y.Map<unknown>();
  node.set('data', data);
  for (const [key, value] of Object.entries({ name: 'IMG', locked: false, ...fields })) data.set(key, value);
  return data;
}

/**
 * Copy and paste the source node through the real clipboard path.
 * @param data - The source's data map.
 * @returns The pasted clone's data.
 */
function copyPaste(data: Y.Map<unknown>): Record<string, unknown> {
  const captured = captureClipboard(['src'], [{ id: 'src', type: 'image', position: { x: 0, y: 0 } }], () => data.toJSON(), [], { projectId: PROJECT, spaceId: SPACE });
  const parsed = parseClipboard(serializeClipboard(captured));
  return cloneForPaste(parsed!, 'copy-user', { dx: 24, dy: 24 }).nodes[0]!.data as Record<string, unknown>;
}

afterEach(() => {
  _resetForTests();
});

describe('copying a node with several results', () => {
  it('carries the done cells and the selection, and drops the split mark', () => {
    const results = [done('https://assets.example.test/a.png'), done('https://assets.example.test/b.png')];
    const data = source({ content: 'https://assets.example.test/b.png', outputCount: 2, results, selectedResult: 1, resultsSplit: true });

    const clone = copyPaste(data);

    expect(clone.results).toEqual(results);
    expect(clone.selectedResult).toBe(1);
    expect(clone.outputCount).toBe(2);
    expect(clone).not.toHaveProperty('resultsSplit');
  });

  it('leaves the failed cells behind, and the selection still points at the result the node shows', () => {
    const data = source({
      content: 'https://assets.example.test/d.png',
      outputCount: 4,
      results: [
        done('https://assets.example.test/a.png'),
        { status: 'failed', reason: 'The model refused the prompt.' },
        { status: 'failed', reason: 'Timed out.' },
        done('https://assets.example.test/d.png'),
      ],
      selectedResult: 3,
    });

    const clone = copyPaste(data);

    expect(clone.results).toEqual([done('https://assets.example.test/a.png'), done('https://assets.example.test/d.png')]);
    const cells = clone.results as NodeResultCell[];
    const picked = cells[clone.selectedResult as number];
    expect(picked?.status === 'done' ? picked.result.content : undefined).toBe('https://assets.example.test/d.png');
    expect(clone.selectedResult).toBe(1);
    expect(data.get('results')).toHaveLength(4);
  });

  it('keeps a single done cell with the selection at 0 when the rest failed', () => {
    const data = source({
      content: 'https://assets.example.test/c.png',
      outputCount: 4,
      results: [
        { status: 'failed', reason: 'a' },
        { status: 'failed', reason: 'b' },
        done('https://assets.example.test/c.png'),
        { status: 'failed', reason: 'c' },
      ],
      selectedResult: 2,
    });

    const clone = copyPaste(data);

    expect(clone.results).toEqual([done('https://assets.example.test/c.png')]);
    expect(clone.selectedResult).toBe(0);
  });
});

describe('copying a node whose results are malformed (inner#2037)', () => {
  it.each([
    ['a null cell', [null]],
    ['a null cell among done ones', [done('https://assets.example.test/a.png'), null, done('https://assets.example.test/c.png')]],
    ['a done cell with no result', [{ status: 'done' }, done('https://assets.example.test/c.png')]],
    ['not an array of cells', 'oops'],
  ])('copies and pastes without throwing and carries no results when they hold %s', (_label, results) => {
    const data = source({ content: 'https://assets.example.test/a.png', results, selectedResult: 0 });

    let clone: Record<string, unknown> | undefined;
    expect(() => { clone = copyPaste(data); }).not.toThrow();

    expect(clone).not.toHaveProperty('results');
    expect(clone).not.toHaveProperty('selectedResult');
    expect(clone!.content).toBe('https://assets.example.test/a.png');
  });
});
