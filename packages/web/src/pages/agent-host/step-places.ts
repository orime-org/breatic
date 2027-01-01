// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's step changed, and how it left it (inner#2487, design
 * 4.3). A step is only taken back while every place it changed still is as it
 * left it: undoing one that somebody has worked on since would write over what
 * they did.
 */

import * as Y from 'yjs';

import { itemNow, itemsIn, madeNow, type UndoStep } from '@web/data/yjs/keeping-undo-manager';
import { blocksOf, boxIdOf, boxOf, changedBox, leaveBox, type LeftBox } from '@web/spaces/document/block-state';

/** What a step changed, as the step left it. */
export interface StepPlaces {
  /** What each field held, by its path from the root, written as one string; undefined where the node or the edge is gone. */
  fields: Map<string, string | undefined>;
  /** The blocks and tables of a document's body. */
  boxes: LeftBox[];
  /** The nodes, edges and objects it made. */
  made: Set<string>;
}

/**
 * The innermost block, table, row or cell an item is or lies in.
 * @param item - The item.
 * @returns Its item, or null outside a document's body.
 */
function boxAround(item: Y.Item): Y.Item | null {
  for (let one: Y.Item | null = item; one !== null; one = (one.parent as Y.AbstractType<unknown>)._item) {
    if (boxOf(one) !== null) return one;
  }
  return null;
}

/**
 * The field an item lies in. What lies in a list counts as the field that
 * holds the list.
 * @param doc - The document.
 * @param item - The item.
 * @returns The path from the root; empty when it lies in none.
 */
function pathTo(doc: Y.Doc, item: Y.Item): string[] {
  let keys: string[] = [];
  for (let one = item; ;) {
    keys = one.parentSub === null ? [] : [one.parentSub, ...keys];
    const parent = one.parent as Y.AbstractType<unknown>;
    if (parent._item === null) {
      const root = [...doc.share].find(([, type]) => type === parent)?.[0];
      return root === undefined || keys.length === 0 ? [] : [root, ...keys];
    }
    one = parent._item;
  }
}

/**
 * Read a field as it is now.
 * @param doc - The document.
 * @param field - The field.
 * @returns What it holds, without what lies in fields of its own; undefined when the node or the edge is not there.
 */
function read(doc: Y.Doc, field: string): string | undefined {
  const [root, id, ...keys] = JSON.parse(field) as [string, string, ...string[]];
  const one: unknown = doc.getMap(root).get(id);
  if (one === undefined) return undefined;
  const held = keys.reduce<unknown>((within, key) => (within instanceof Y.Map ? within.get(key) : undefined), one);
  // All of an object in a 3D scene but where it stands, a pose or a look somebody gave it since included.
  if (held instanceof Y.Map && root === 'objects') return JSON.stringify([...held].filter(([key]) => !placesNode([root, id, key])).sort());
  if (held instanceof Y.Map) return 'a map';
  return JSON.stringify(held instanceof Y.AbstractType ? held.toJSON() : held) ?? 'nothing';
}

/**
 * Whether a field says where a node or an object of a 3D scene is, or how large it is.
 * @param path - The path.
 * @returns True when it does.
 */
function placesNode(path: string[]): boolean {
  const [root, , field, key] = path;
  if (root === 'objects') return field === 'position' || field === 'rotation' || field === 'scale';
  return field === 'data' ? key === 'width' || key === 'height' : field !== undefined;
}

/**
 * The places a step changed, as they are now.
 * @param doc - The document.
 * @param step - The step, just made.
 * @returns The places.
 */
export function placesOf(doc: Y.Doc, step: UndoStep): StepPlaces {
  const paths: string[][] = [];
  const boxes = new Set<Y.Item>();
  const made = new Set<string>();
  for (const changed of [step.insertions, step.deletions]) {
    for (const item of itemsIn(doc, changed)) {
      const box = boxAround(item);
      if (box !== null) {
        if (!box.deleted) boxes.add(box);
        continue;
      }
      const path = pathTo(doc, item);
      if (path.length === 0) continue;
      paths.push(path);
      if (changed === step.insertions && path.length === 2 && path[0] !== 'scene') made.add(path[1]!);
    }
  }
  return {
    // A node it placed may be moved, and generated on, and is taken back all the same.
    fields: new Map(paths.filter((path) => !(made.has(path[1]!) && placesNode(path))).map((path) => JSON.stringify(path)).map((field) => [field, read(doc, field)])),
    boxes: [...boxes].map((box) => leaveBox(box, boxOf(box)!, Y.isDeleted(step.insertions, box.id))),
    made,
  };
}

/**
 * What of a step's places somebody has changed since. One that is no longer
 * there is left out: nothing of theirs is in it. A block somebody moved is
 * there, as another with its id.
 * @param doc - The document.
 * @param step - The step.
 * @param places - The places, as the step left them.
 * @returns The ids of the nodes, edges and blocks.
 */
export function changedSince(doc: Y.Doc, step: UndoStep, places: StepPlaces): string[] {
  const made = madeNow(doc, step);
  const changed = [...places.fields].filter(([field, was]) => ![was, undefined].includes(read(doc, field))).map(([field]) => (JSON.parse(field) as string[])[1]!);
  const ids = new Set(blocksOf(doc).map(boxIdOf));
  const boxes = places.boxes.filter((left) => changedBox(doc, left, made) !== null || (itemNow(doc, Y.getItem(doc.store, left.at)) === null && ids.has(left.id))).map(({ id }) => id);
  // Without its group a node would stand elsewhere.
  const groups = [...doc.getMap<Y.Map<unknown>>('nodesMap')].filter(([id]) => !places.made.has(id)).map(([, node]) => node.get('parentId') as string).filter((group) => places.made.has(group));
  return [...new Set([...changed, ...boxes, ...groups])];
}
