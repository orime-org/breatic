// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A node's focus crops, appended by collab once the crop's upload has
 * registered (breatic#1532 design 4.6a, F12).
 *
 * The append moved out of web so collab writes the pool with the same rules
 * the page reads it with: one sanitizer, one ceiling, one append. What collab
 * adds is that the same event can arrive more than once — a stream entry not
 * acknowledged before a crash is delivered again — so the append is keyed by
 * the crop's id: a crop already in the pool is not written a second time.
 */

import * as Y from 'yjs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  appendFocusImage,
  appendFocusImageCore,
  MAX_FOCUS_ENTRIES,
  MAX_FOCUS_NAME,
  validFocusImages,
} from '@shared/canvas/focus-images.js';
import * as sharedEntry from '@shared/index.js';
import { CANVAS_NODES_KEY, type FocusImage } from '@shared/types/canvas-node.js';

/**
 * One crop, shaped as the event carries it.
 * @param id - Its id.
 * @returns The crop.
 */
function crop(id: string): FocusImage {
  return { id, url: `https://cdn.example.com/${id}.png`, name: 'Image Node 1', width: 640, height: 360 };
}

/**
 * A canvas document holding the given nodes, each with an empty data map, the
 * way the canvas stores them.
 * @param nodeIds - The nodes.
 * @returns The document.
 */
function canvasWith(...nodeIds: string[]): Y.Doc {
  const doc = new Y.Doc();
  const nodes = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  for (const id of nodeIds) {
    const node = new Y.Map<unknown>();
    node.set('type', 'image');
    node.set('data', new Y.Map<unknown>());
    nodes.set(id, node);
  }
  return doc;
}

/**
 * The node's data map.
 * @param doc - The document.
 * @param nodeId - The node.
 * @returns Its data map.
 */
function dataOf(doc: Y.Doc, nodeId: string): Y.Map<unknown> {
  return doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId)!.get('data') as Y.Map<unknown>;
}

/**
 * The node's pool as stored, every entry, without the reader's sanitizing.
 * @param doc - The document.
 * @param nodeId - The node.
 * @returns The raw entries.
 */
function rawPool(doc: Y.Doc, nodeId: string): unknown[] {
  const raw = dataOf(doc, nodeId).get('focusImages');
  if (raw instanceof Y.Array) return raw.toArray();
  return Array.isArray(raw) ? raw : [];
}

/**
 * Fill a node's pool to the ceiling.
 * @param doc - The document.
 * @param nodeId - The node.
 */
function fillPool(doc: Y.Doc, nodeId: string): void {
  const arr = new Y.Array<FocusImage>();
  arr.push(Array.from({ length: MAX_FOCUS_ENTRIES }, (_, i) => crop(`full-${i}`)));
  dataOf(doc, nodeId).set('focusImages', arr);
}

describe('the focus pool rules live in shared', () => {
  it('exports the sanitizer and the ceilings from the package entry, and both appends only from the subpath', () => {
    // The appends build Yjs values, so they stay off the main entry
    // (packages/shared/AGENTS.md#main-entry-and-subpaths).
    expect(sharedEntry.validFocusImages).toBe(validFocusImages);
    expect(typeof appendFocusImage).toBe('function');
    expect(typeof appendFocusImageCore).toBe('function');
    expect('appendFocusImage' in sharedEntry).toBe(false);
    expect('appendFocusImageCore' in sharedEntry).toBe(false);
    expect(sharedEntry.MAX_FOCUS_ENTRIES).toBe(200);
    expect(sharedEntry.MAX_FOCUS_NAME).toBe(300);
    expect(MAX_FOCUS_ENTRIES).toBe(200);
    expect(MAX_FOCUS_NAME).toBe(300);
  });

  it('keeps only full-shape entries, first occurrence of an id winning', () => {
    expect(validFocusImages([crop('a'), { id: 'b' }, null, crop('a'), crop('c')])).toEqual([crop('a'), crop('c')]);
    expect(validFocusImages('nope')).toEqual([]);
  });
});

describe('appendFocusImage', () => {
  it('appends the crop into a Y.Array on the node', () => {
    const doc = canvasWith('gen');

    expect(appendFocusImage(doc, 'gen', crop('a'))).toBe('added');

    expect(dataOf(doc, 'gen').get('focusImages')).toBeInstanceOf(Y.Array);
    expect(rawPool(doc, 'gen')).toEqual([crop('a')]);
  });

  it('writes a crop already in the pool only once', () => {
    const doc = canvasWith('gen');
    appendFocusImage(doc, 'gen', crop('a'));

    expect(appendFocusImage(doc, 'gen', crop('a'))).toBe('already-present');

    expect(rawPool(doc, 'gen')).toEqual([crop('a')]);
  });

  it('writes nothing for a node the document no longer holds', () => {
    const doc = canvasWith('gen');
    const before = Y.encodeStateVector(doc);

    expect(appendFocusImage(doc, 'gone', crop('a'))).toBe('node-missing');

    expect(Y.encodeStateVector(doc)).toEqual(before);
  });

  it('writes nothing into a full pool', () => {
    const doc = canvasWith('gen');
    fillPool(doc, 'gen');
    const before = Y.encodeStateVector(doc);

    expect(appendFocusImage(doc, 'gen', crop('late'))).toBe('pool-full');

    expect(Y.encodeStateVector(doc)).toEqual(before);
    expect(rawPool(doc, 'gen')).toHaveLength(MAX_FOCUS_ENTRIES);
  });

  it('answers a full pool that already holds the crop as already there', () => {
    const doc = canvasWith('gen');
    fillPool(doc, 'gen');

    expect(appendFocusImage(doc, 'gen', crop('full-3'))).toBe('already-present');
  });

  it('refuses an entry its readers would drop, and writes nothing', () => {
    const doc = canvasWith('gen');
    const before = Y.encodeStateVector(doc);

    expect(appendFocusImage(doc, 'gen', { ...crop('a'), name: 'x'.repeat(MAX_FOCUS_NAME + 1) })).toBe('invalid-entry');

    expect(Y.encodeStateVector(doc)).toEqual(before);
  });

  it('appends past malformed entries a remote client left in the pool, leaving them for readers to drop', () => {
    const doc = canvasWith('gen');
    const arr = new Y.Array<unknown>();
    arr.push([null, crop('a')]);
    dataOf(doc, 'gen').set('focusImages', arr);

    expect(appendFocusImage(doc, 'gen', crop('b'))).toBe('added');

    expect(rawPool(doc, 'gen')).toEqual([null, crop('a'), crop('b')]);
    expect(validFocusImages(rawPool(doc, 'gen'))).toEqual([crop('a'), crop('b')]);
  });

  it('heals an old plain-array pool into a Y.Array on the first append', () => {
    const doc = canvasWith('gen');
    dataOf(doc, 'gen').set('focusImages', [crop('a'), { junk: true }]);

    expect(appendFocusImage(doc, 'gen', crop('b'))).toBe('added');

    expect(dataOf(doc, 'gen').get('focusImages')).toBeInstanceOf(Y.Array);
    expect(rawPool(doc, 'gen')).toEqual([crop('a'), crop('b')]);
  });
});

describe('appendFocusImageCore', () => {
  it('appends onto the data map it is handed and keys the append by id', () => {
    const doc = canvasWith('gen');
    const data = dataOf(doc, 'gen');

    expect(appendFocusImageCore(data, crop('a'))).toBe('added');
    expect(appendFocusImageCore(data, crop('a'))).toBe('already-present');

    expect(rawPool(doc, 'gen')).toEqual([crop('a')]);
  });
});

// F12: an event can be delivered any number of times, interleaved with the
// events of other crops, and a node can be deleted while they are in flight.
describe('appendFocusImage under redelivery', () => {
  it('leaves each crop in the pool exactly once, never past the ceiling, and nothing on a missing node', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_FOCUS_ENTRIES + 5 }),
        fc.array(
          fc.record({
            node: fc.constantFrom('gen', 'gone'),
            id: fc.integer({ min: 0, max: 7 }).map((n) => `crop-${n}`),
          }),
          { minLength: 1, maxLength: 40 },
        ),
        (seeded, deliveries) => {
          const doc = canvasWith('gen');
          const start = Math.min(seeded, MAX_FOCUS_ENTRIES);
          if (start > 0) {
            const arr = new Y.Array<FocusImage>();
            arr.push(Array.from({ length: start }, (_, i) => crop(`seed-${i}`)));
            dataOf(doc, 'gen').set('focusImages', arr);
          }

          const accepted = new Set<string>();
          for (const { node, id } of deliveries) {
            const before = rawPool(doc, 'gen').length;
            const outcome = appendFocusImage(doc, node, crop(id));
            if (node === 'gone') {
              expect(outcome).toBe('node-missing');
              expect(rawPool(doc, 'gen')).toHaveLength(before);
              continue;
            }
            if (outcome === 'added') accepted.add(id);
          }

          const pool = rawPool(doc, 'gen') as FocusImage[];
          expect(pool.length).toBeLessThanOrEqual(MAX_FOCUS_ENTRIES);
          const ids = pool.map((entry) => entry.id);
          expect(new Set(ids).size).toBe(ids.length);
          for (const id of accepted) expect(ids.filter((x) => x === id)).toHaveLength(1);
          // A crop refused only because the pool was full is absent, never half-written.
          for (const { id } of deliveries) {
            if (!accepted.has(id)) expect(ids).not.toContain(id);
          }
          expect(doc.getMap(CANVAS_NODES_KEY).has('gone')).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});
