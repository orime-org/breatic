// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's step changed, and how it left it (inner#2487, design
 * 4.3). A step is only taken back while every place it changed still is as it
 * left it: undoing one that somebody has worked on since would write over what
 * they did.
 */

import * as Y from 'yjs';

import { readNodes } from '@web/data/yjs/canvas-space';
import { itemNow, itemsIn, madeNow, piecesNow, type UndoStep } from '@web/data/yjs/keeping-undo-manager';
import { lockedNodeIds } from '@web/spaces/canvas/group-membership';
import { blocksOf, boxIdOf, boxOf, changedBox, leaveBox, type LeftBox } from '@web/spaces/document/block-state';

/** What a step changed, as the step left it. */
export interface StepPlaces {
  /** What each field held, by its path from the root, written as one string; undefined where the node or the edge is gone. */
  fields: Map<string, string | undefined>;
  /** What stood at each of those fields and at all it lies in, outermost first. */
  stood: Map<string, Y.ID[]>;
  /** The blocks and tables of a document's body. */
  boxes: LeftBox[];
  /** The entries it made: nodes, edges, objects, and settings of a scene. */
  made: Set<string>;
  /** The canvas nodes it placed, moved, sized or removed, and the groups it took them into or out of: what a group's lock holds as well. */
  placed: Set<string>;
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
  // Unlocked reads the same whether it never was locked or is no longer.
  if (keys.at(-1) === 'locked') return String(held === true);
  // All of an object in a 3D scene but where it stands, a pose or a look somebody gave it since included; its lock is a field of its own.
  if (held instanceof Y.Map && root === 'objects') return JSON.stringify([...held].filter(([key]) => key !== 'locked' && !placesNode([root, id, key])).sort());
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
 * What stands at a field and at all it lies in.
 * @param doc - The document.
 * @param path - The path of the field.
 * @returns The last item written at each, outermost first, one that was deleted since included; as far as the path goes.
 */
function standing(doc: Y.Doc, path: string[]): Y.Item[] {
  const [root, ...keys] = path;
  const items: Y.Item[] = [];
  let within: Pick<Y.AbstractType<unknown>, '_map'> | undefined = doc.getMap(root);
  for (const key of keys) {
    const item: Y.Item | undefined = within?._map.get(key);
    if (item === undefined) break;
    items.push(item);
    within = item.content instanceof Y.ContentType ? item.content.type : undefined;
  }
  return items;
}

/**
 * Whether somebody wrote where something stood, were it the same again: yjs
 * brings nothing back there, and would take back the rest of the step alone.
 * @param doc - The document.
 * @param was - What the step left there.
 * @param now - What stands there.
 * @returns True when something else came since that is not the Agent's own and taken back.
 */
function writtenOver(doc: Y.Doc, was: Y.ID, now: Y.Item): boolean {
  const left = piecesNow(doc, was, 1)[0]!.item;
  for (let one: Y.Item | null = now; one !== null && one !== left; one = one.left) {
    if (!one.deleted || one.id.client !== doc.clientID) return true;
  }
  return false;
}

/** Where the lock of a canvas node and of an object of a 3D scene is, within it. */
const LOCKS: Readonly<Record<string, readonly string[]>> = { nodesMap: ['data', 'locked'], objects: ['locked'] };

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
  const placed = new Set<string>();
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
      const [root, id] = path as [string, string];
      const lock = LOCKS[root];
      if (lock !== undefined) paths.push([root, id, ...lock]);
      if (changed === step.insertions && path.length === 2) made.add(id);
      if (root !== 'nodesMap' || !(path.length === 2 || placesNode(path))) continue;
      placed.add(id);
      if (path[2] === 'parentId') for (const group of item.content.getContent()) placed.add(group as string);
    }
  }
  // A node it placed may be moved, and generated on, and is taken back all the same.
  const fields = paths.filter((path) => !(made.has(path[1]!) && placesNode(path))).map((path) => JSON.stringify(path));
  return {
    fields: new Map(fields.map((field) => [field, read(doc, field)])),
    stood: new Map(fields.map((field) => {
      const path = JSON.parse(field) as string[];
      // Locked and unlocked again is no change, and no undo writes a lock.
      if (path.at(-1) === 'locked') return [field, []];
      // What it made goes whole, whatever was written in it and back.
      return [field, standing(doc, made.has(path[1]!) ? path.slice(0, 2) : path).map(({ id }) => id)];
    })),
    boxes: [...boxes].map((box) => leaveBox(box, boxOf(box)!, Y.isDeleted(step.insertions, box.id))),
    made,
    placed,
  };
}

/**
 * What of a step's places somebody has changed or locked since. One that is no longer
 * there is left out: nothing of theirs is in it. A block somebody moved is
 * there, as another with its id.
 * @param doc - The document.
 * @param step - The step.
 * @param places - The places, as the step left them.
 * @returns The ids of the nodes, edges and blocks.
 */
export function changedSince(doc: Y.Doc, step: UndoStep, places: StepPlaces): string[] {
  const made = madeNow(doc, step);
  const changed = [...places.fields].filter(([field, was]) => {
    const now = read(doc, field);
    if (now === undefined) return false;
    const there = standing(doc, JSON.parse(field) as string[]);
    return now !== was || places.stood.get(field)!.some((id, at) => there[at] !== undefined && writtenOver(doc, id, there[at]));
  }).map(([field]) => (JSON.parse(field) as string[])[1]!);
  const ids = new Set(blocksOf(doc).map(boxIdOf));
  const boxes = places.boxes.filter((left) => changedBox(doc, left, made) !== null || (itemNow(doc, Y.getItem(doc.store, left.at)) === null && ids.has(left.id))).map(({ id }) => id);
  // Without its group a node would stand elsewhere.
  const groups = [...doc.getMap<Y.Map<unknown>>('nodesMap')].filter(([id]) => !places.made.has(id)).map(([, node]) => node.get('parentId') as string).filter((group) => places.made.has(group));
  const locked = lockedNodeIds(readNodes(doc));
  return [...new Set([...changed, ...boxes, ...groups, ...[...places.placed].filter((id) => locked.has(id))])];
}
