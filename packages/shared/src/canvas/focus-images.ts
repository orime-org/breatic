// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A node's focus crops: the one sanitizer every reader of `data.focusImages`
 * agrees on, and the append collab writes a registered crop with (#1782,
 * breatic#1532 design 4.6a).
 *
 * The field is collaborative Yjs data, so a reader trusts nothing in it: an
 * entry counts only when it carries the full five-field shape inside the
 * bounds below. The writer runs the same rules, so an entry its readers would
 * drop is never written. The append is keyed by the crop's id because the
 * event that carries it can be delivered more than once.
 */

import * as Y from 'yjs';

import { CANVAS_NODES_KEY, type FocusImage } from '@shared/types/canvas-node.js';

/** Bounds of each field (#1782 round-4); a url mirrors the server ledger's `.max(2048)`. */
const MAX_ID = 128;
const MAX_URL = 2048;
const MAX_DIM = 100000;

/**
 * The most entries a reader keeps, and the most the writer appends to: above
 * the configurable pool cap, and a hard ceiling against a hostile write of
 * many valid-shaped entries.
 */
export const MAX_FOCUS_ENTRIES = 200;

/** The longest source-name snapshot an entry may carry. */
export const MAX_FOCUS_NAME = 300;

/** How an append ended. */
export type FocusAppendOutcome = 'added' | 'already-present' | 'invalid-entry' | 'pool-full';

/**
 * Narrow an untrusted `focusImages` value to its valid entries, each projected
 * onto a fresh five-field object; the first entry with a given id wins.
 * @param raw - The raw `data.focusImages` value, as a plain array.
 * @returns The valid entries, at most {@link MAX_FOCUS_ENTRIES}.
 */
export function validFocusImages(raw: unknown): FocusImage[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const kept: FocusImage[] = [];
  for (const entry of raw as unknown[]) {
    if (kept.length >= MAX_FOCUS_ENTRIES) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const f = entry as Partial<Record<keyof FocusImage, unknown>>;
    if (
      typeof f.id !== 'string' || f.id.length === 0 || f.id.length > MAX_ID ||
      typeof f.url !== 'string' || f.url.length === 0 || f.url.length > MAX_URL ||
      typeof f.name !== 'string' || f.name.length > MAX_FOCUS_NAME ||
      !validDimension(f.width) || !validDimension(f.height) ||
      seen.has(f.id)
    ) {
      continue;
    }
    seen.add(f.id);
    kept.push({ id: f.id, url: f.url, name: f.name, width: f.width, height: f.height });
  }
  return kept;
}

/**
 * Whether a value is a usable pixel dimension.
 * @param value - The raw value.
 * @returns True for a finite number above zero and within bounds.
 */
function validDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_DIM;
}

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
