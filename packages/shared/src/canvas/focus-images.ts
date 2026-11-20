// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The append collab writes a registered focus crop into its node's pool with
 * (breatic#1532 design 4.6a), beside the sanitizer and ceilings it shares with
 * every reader (`focus-pool.ts`): an entry its readers would drop is never
 * written. The append is keyed by the crop's id because the event that carries
 * it can be delivered more than once.
 *
 * It ships as its own entry point, `@breatic/shared/canvas/focus-images`,
 * because it builds Yjs values; through the package's main entry it would put
 * Yjs into the chunk every page of web downloads.
 */

import * as Y from 'yjs';

import { MAX_FOCUS_ENTRIES, validFocusImages } from '@shared/canvas/focus-pool.js';
import { CANVAS_NODES_KEY, type FocusImage } from '@shared/types/canvas-node.js';

export { MAX_FOCUS_ENTRIES, MAX_FOCUS_NAME, validFocusImages } from '@shared/canvas/focus-pool.js';

/** How an append ended. */
export type FocusAppendOutcome = 'added' | 'already-present' | 'invalid-entry' | 'pool-full';

/**
 * Append a crop onto a node's data map; call inside an open transaction.
 *
 * The pool is a `Y.Array`, so two concurrent appends both survive; an old
 * plain-array value is rewritten as one, sanitized, on the first append.
 * @param data - The node's data map.
 * @param image - The crop.
 * @returns What happened; anything but `added` wrote nothing.
 */
export function appendFocusImageCore(data: Y.Map<unknown>, image: FocusImage): FocusAppendOutcome {
  const raw = data.get('focusImages');
  const list = validFocusImages(raw instanceof Y.Array ? raw.toArray() : raw);
  const [entry] = validFocusImages([image]);
  if (entry === undefined) return 'invalid-entry';
  if (list.some((f) => f.id === entry.id)) return 'already-present';
  if (list.length >= MAX_FOCUS_ENTRIES) return 'pool-full';
  if (raw instanceof Y.Array) {
    (raw as Y.Array<FocusImage>).push([entry]);
  } else {
    const arr = new Y.Array<FocusImage>();
    arr.push([...list, entry]);
    data.set('focusImages', arr);
  }
  return 'added';
}

/**
 * Append a crop to a node's pool in a canvas document, in one transaction
 * with the caller's origin.
 * @param doc - The canvas document.
 * @param nodeId - The node whose pool it is.
 * @param image - The crop.
 * @param origin - The transaction origin.
 * @returns What happened; `node-missing` when the document holds no such node.
 */
export function appendFocusImage(
  doc: Y.Doc,
  nodeId: string,
  image: FocusImage,
  origin?: unknown,
): FocusAppendOutcome | 'node-missing' {
  const data = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId)?.get('data');
  if (!(data instanceof Y.Map)) return 'node-missing';
  let outcome: FocusAppendOutcome = 'invalid-entry';
  doc.transact(() => {
    outcome = appendFocusImageCore(data, image);
  }, origin);
  return outcome;
}
