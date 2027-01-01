// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's step changed, and how it left it (inner#2487, design
 * 4.3). A step is only taken back while every place it changed still is as it
 * left it: undoing one that somebody has worked on since would write over what
 * they did.
 */

import * as Y from 'yjs';
import { MEDIA_ANNOTATION_THREADS_KEY, NODE_MEDIA_KEYS } from '@breatic/shared';
import { serializeCanonicalJson, type VideoToolDraft } from '@breatic/shared/mini-tools';

import { readEdges, readNodes } from '@web/data/yjs/canvas-space';
import { itemNow, itemsIn, madeNow, type UndoStep } from '@web/data/yjs/keeping-undo-manager';
import { REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import { MENTION_LABEL_ATTR, MENTION_THUMBNAIL_ATTR } from '@web/spaces/canvas/generate/reference-mention';
import { lockedNodeIds } from '@web/spaces/canvas/group-membership';
import { isOpeningDraft } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import { NOT_COPIED } from '@web/spaces/canvas/node-clipboard';
import { blocksOf, boxIdOf, boxOf, changedBox, leaveBox, type LeftBox } from '@web/spaces/document/block-state';

/** What a canvas node's data holds of its content, its runs and its lock, which is not what somebody gave it. */
const NODE_STATE = new Set<string>([...NOT_COPIED.filter((key) => key !== MEDIA_ANNOTATION_THREADS_KEY), ...NODE_MEDIA_KEYS, 'content', 'sourceAnimation', 'draft', 'results', 'selectedResult']);

/**
 * Whether a canvas node's data, or an object in a 3D scene, holds under a key what somebody gave it.
 * @param key - The key.
 * @param value - What it holds.
 * @returns False for its state, and for what a video tool writes by opening.
 */
function isGiven(key: string, value: unknown): boolean {
  if (key.startsWith('miniToolDraft:')) return !isOpeningDraft(value as VideoToolDraft);
  return !NODE_STATE.has(key) && !key.startsWith('miniToolAnalysis');
}

/** What a step changed, as the step left it. */
export interface StepPlaces {
  /** What each field held, by its path from the root, written as one string; undefined where the node or the edge is gone. */
  fields: Map<string, string | undefined>;
  /** What each of those fields held before the step. */
  before: Map<string, string | undefined>;
  /** The entries it changed. */
  touched: Set<string>;
  /** Those a lock held already. */
  locked: Set<string>;
  /** The blocks and tables of a document's body. */
  boxes: LeftBox[];
  /** The canvas nodes it placed, moved, sized or removed, and the groups it took them into or out of: what a group's lock holds as well. */
  placed: Set<string>;
  /** The groups of a canvas before the step. */
  groups: Entries;
  /** The fields it wrote again as they were. */
  rewritten: string[][];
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
 * What a value holds, without the name and the picture a mention shows: the
 * prompt editor keeps those in step with the node it names, and nobody wrote them.
 * @param held - The value.
 * @returns It as plain data.
 */
function plain(held: unknown): unknown {
  if (held instanceof Y.Map) return Object.fromEntries([...held].map(([key, one]) => [key, plain(one)]));
  if (held instanceof Y.Array) return held.toArray().map(plain);
  if (!(held instanceof Y.XmlFragment)) {
    if (held instanceof Y.AbstractType) return held.toJSON() as unknown;
    // A slot names a file; the file's cover and length may be filled in later.
    return typeof (held as { url?: unknown } | null | undefined)?.url === 'string' ? { ...held as object, cover: null, duration: null } : held;
  }
  const within = held.toArray().map(plain);
  if (!(held instanceof Y.XmlElement)) return within;
  const attributes = Object.entries(held.getAttributes()).filter(([key]) => held.nodeName !== REFERENCE_MENTION_NODE || (key !== MENTION_LABEL_ATTR && key !== MENTION_THUMBNAIL_ATTR));
  return [held.nodeName, Object.fromEntries(attributes), within];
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
  // All an object in a 3D scene or a canvas node was given but its place, what somebody gave it since included; a lock is asked about apart.
  if (held instanceof Y.Map && (root === 'objects' || (root === 'nodesMap' && keys.length === 1))) {
    const given = [...held].filter(([key, one]) => isGiven(key, one) && !placesNode([root, id, ...keys, key]));
    return serializeCanonicalJson(Object.fromEntries(given.map(([key, one]) => [key, plain(one)])) as never);
  }
  if (held instanceof Y.Map) return 'a map';
  return JSON.stringify(plain(held)) ?? 'nothing';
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

/** What the maps of a document hold, by root, entry and field. */
type Entries = Record<string, Record<string, unknown>>;

/**
 * What the maps of a document hold now.
 * @param doc - The document.
 * @returns A copy of it.
 */
export function entriesOf(doc: Y.Doc): Entries {
  return Object.fromEntries([...doc.share].flatMap(([root, type]) => (type instanceof Y.Map ? [[root, plain(type) as Record<string, unknown>]] : [])));
}

/**
 * The nodes of a canvas.
 * @param entries - What the maps hold.
 * @returns The nodes by id; none in another Space.
 */
function nodesIn(entries: Entries): Entries {
  return (entries['nodesMap'] ?? {}) as Entries;
}

/**
 * What a field holds, written as one string whatever order its keys came in.
 * @param entries - What the maps hold.
 * @param path - The path of the field.
 * @returns It; undefined where nothing is.
 */
function valueAt(entries: Entries, path: string[]): string | undefined {
  const held = path.reduce<unknown>((within, key) => (within as Record<string, unknown> | undefined)?.[key], entries);
  return held === undefined ? undefined : serializeCanonicalJson(held as never);
}

/**
 * What of a step's places a lock holds now: an object or a node by its own,
 * and a node's place by the lock of its group as well.
 * @param doc - The document.
 * @param touched - The entries the step changed.
 * @param placed - The canvas nodes it placed.
 * @returns Their ids.
 */
function lockedOf(doc: Y.Doc, touched: ReadonlySet<string>, placed: ReadonlySet<string>): Set<string> {
  const held = lockedNodeIds(readNodes(doc));
  const own = [...touched].filter((id) => {
    const data = doc.getMap<Y.Map<unknown>>('nodesMap').get(id)?.get('data');
    return (data instanceof Y.Map ? data : doc.getMap<Y.Map<unknown>>('objects').get(id))?.get('locked') === true;
  });
  return new Set([...own, ...[...placed].filter((id) => held.has(id))]);
}

/**
 * The places a step changed, as they are now.
 * @param doc - The document.
 * @param step - The step, just made.
 * @param before - What the maps held before it.
 * @returns The places.
 */
export function placesOf(doc: Y.Doc, step: UndoStep, before: Entries): StepPlaces {
  const paths: string[][] = [];
  const boxes = new Set<Y.Item>();
  const made = new Set<string>();
  const placed = new Set<string>();
  const touched = new Set<string>();
  const now = entriesOf(doc);
  const rewritten: string[][] = [];
  for (const changed of [step.insertions, step.deletions]) {
    for (const item of itemsIn(doc, changed)) {
      const box = boxAround(item);
      if (box !== null) {
        if (!box.deleted) boxes.add(box);
        continue;
      }
      const path = pathTo(doc, item);
      if (path.length === 0) continue;
      // What it wrote again as it was it did not change, and undoing is to leave it as it is then.
      if (valueAt(before, path) === valueAt(now, path)) {
        rewritten.push(path);
        continue;
      }
      const [root, id] = path as [string, string];
      touched.add(id);
      paths.push(path);
      // A place is counted from the group it is in.
      if (path[2] === 'position') paths.push([root, id, 'parentId']);
      if (changed === step.insertions && path.length === 2) made.add(id);
      if (root !== 'nodesMap' || !placesNode(path)) continue;
      placed.add(id);
      if (path[2] === 'parentId') for (const group of item.content.getContent()) placed.add(group as string);
    }
  }
  // A node it placed is compared whole: it may be moved, and generated on, and is taken back all the same.
  const fields = paths.filter((path) => path.at(-1) !== 'locked' && !(made.has(path[1]!) && (path.length > 3 || placesNode(path)))).map((path) => JSON.stringify(path));
  return {
    fields: new Map(fields.map((field) => [field, read(doc, field)])),
    before: new Map(fields.map((field) => [field, valueAt(before, JSON.parse(field) as string[])])),
    touched,
    locked: lockedOf(doc, touched, placed),
    boxes: [...boxes].map((box) => leaveBox(box, boxOf(box)!, Y.isDeleted(step.insertions, box.id))),
    placed,
    groups: Object.fromEntries(Object.entries(nodesIn(before)).filter(([, { type }]) => type === 'group')),
    rewritten,
  };
}

/**
 * What of a step's places somebody has changed since. One that is no longer
 * there is left out: nothing of theirs is in it. A block somebody moved is
 * there, as another with its id. A node the step placed is changed by a
 * connection somebody drew to it or from it, which is a reference.
 * @param doc - The document.
 * @param step - The step.
 * @param places - The places, as the step left them.
 * @returns The ids of the nodes, edges and blocks.
 */
export function changedSince(doc: Y.Doc, step: UndoStep, places: StepPlaces): string[] {
  const made = madeNow(doc, step);
  const changed = [...places.fields].filter(([field, was]) => {
    const now = read(doc, field);
    return now !== undefined && now !== was;
  }).map(([field]) => (JSON.parse(field) as string[])[1]!);
  const connected = readEdges(doc).filter(({ id, toolId }) => toolId === undefined && !places.touched.has(id)).flatMap(({ source, target }) => [source, target])
    .filter((id) => places.fields.get(JSON.stringify(['nodesMap', id])) !== undefined);
  const ids = new Set(blocksOf(doc).map(boxIdOf));
  const boxes = places.boxes.filter((left) => changedBox(doc, left, made) !== null || (itemNow(doc, Y.getItem(doc.store, left.at)) === null && ids.has(left.id))).map(({ id }) => id);
  return [...new Set([...changed, ...connected, ...boxes])];
}

/**
 * What of a step's places somebody has locked since.
 * @param doc - The document.
 * @param places - The places.
 * @returns The ids.
 */
export function lockedSince(doc: Y.Doc, places: StepPlaces): string[] {
  return [...lockedOf(doc, places.touched, places.placed)].filter((id) => !places.locked.has(id));
}

/**
 * What an undo would not bring back to how it was before the step, yjs passing
 * over what somebody else has written since, were it the same again; and what
 * the step left as it was and the undo would not.
 * @param doc - The document.
 * @param undone - A copy of it with the step undone.
 * @param places - The places of the step.
 * @returns The ids. What somebody removed since is left out.
 */
export function notAsBefore(doc: Y.Doc, undone: Y.Doc, places: StepPlaces): string[] {
  const entries = entriesOf(undone);
  const [now, nodes] = [entriesOf(doc), nodesIn(entries)];
  const overwritten = places.rewritten.filter((path) => valueAt(entries, path) !== valueAt(now, path)).map(([, id]) => id!);
  const amiss = [...places.before].filter(([field, before]) => {
    const path = JSON.parse(field) as string[];
    const gone = places.fields.get(field) !== undefined && read(doc, field) === undefined;
    return !gone && valueAt(entries, path) !== before;
  }).map(([field]) => (JSON.parse(field) as string[])[1]!);
  /**
   * Whether a group holds something else there than before the step.
   * @param id - The group.
   * @param path - The path in it.
   * @returns Whether it does.
   */
  const differs = (id: string, ...path: string[]): boolean => valueAt(nodes, [id, ...path]) !== valueAt(places.groups, [id, ...path]);
  // A node is counted from its group's corner. Somebody may have taken the group away, or made it larger over that corner.
  const groups = [...places.placed].flatMap((id) => nodes[id]?.['parentId'] as string | undefined ?? [])
    .filter((id) => differs(id, 'position') && (differs(id, 'data', 'width') || differs(id, 'data', 'height')));
  return [...new Set([...amiss, ...overwritten, ...groups])];
}
