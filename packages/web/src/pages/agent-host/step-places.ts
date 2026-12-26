// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's step changed, and how it left it (inner#2487, design
 * 4.3). A step is only taken back while every place it changed still is as it
 * left it: undoing one that somebody has worked on since would write over what
 * they did.
 */

import { documentBodyFragment } from '@breatic/shared';
import * as Y from 'yjs';

/** A place in a Space document, written as one string to compare by: a block by its id, or a field by its path from the root. */
type Place = string;

/** The places a step changed, each as the step left it. */
export type StepPlaces = Map<Place, string | undefined>;

/**
 * The items a step inserted, or deleted.
 * @param doc - The document.
 * @param changed - Which of it, by client and clock.
 * @returns The items.
 */
function itemsIn(doc: Y.Doc, changed: Y.UndoManager['undoStack'][number]['insertions']): Y.Item[] {
  return [...changed.clients].flatMap(([client, ranges]) => {
    const structs = doc.store.clients.get(client) ?? [];
    return ranges.flatMap(({ clock, len }) => (len === 0 ? [] : structs.slice(Y.findIndexSS(structs, clock), Y.findIndexSS(structs, clock + len - 1) + 1)));
  }).filter((struct) => struct instanceof Y.Item);
}

/**
 * The block an item is.
 * @param item - The item.
 * @returns Its container, or null when it is none.
 */
function containerIn(item: Y.Item): Y.XmlElement | null {
  const type = item.content instanceof Y.ContentType ? item.content.type : null;
  return type instanceof Y.XmlElement && type.nodeName === 'blockContainer' ? type : null;
}

/**
 * Where an item lies: in the innermost block around it, or else in a field.
 * What lies in a list counts as the field that holds the list.
 * @param doc - The document.
 * @param item - The item.
 * @returns The path; empty when it lies in neither.
 */
function pathTo(doc: Y.Doc, item: Y.Item): string[] {
  let keys: string[] = [];
  for (let one = item; ;) {
    const id = containerIn(one)?.getAttribute('id');
    if (id !== undefined) return ['block', id];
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
 * Read places of a document as they are now.
 * @param doc - The document.
 * @returns What a place holds, without what lies in places of its own; undefined when the node, the edge or the block is not there.
 */
function reader(doc: Y.Doc): (place: Place) => string | undefined {
  let blocks: Map<string | undefined, string> | undefined;
  /**
   * What each block of the body holds, without the blocks nested in it.
   * @returns It, by the block's id.
   */
  const read = (): Map<string | undefined, string> => new Map(
    ([...documentBodyFragment(doc).createTreeWalker((node) => node instanceof Y.XmlElement && node.nodeName === 'blockContainer')] as unknown as Y.XmlElement[])
      .map((block) => [block.getAttribute('id'), block.toArray().filter((part) => !(part instanceof Y.XmlElement && part.nodeName === 'blockGroup')).join('')]),
  );
  return (place) => {
    const [root, id, ...keys] = JSON.parse(place) as [string, string, ...string[]];
    if (root === 'block') return (blocks ??= read()).get(id);
    const one: unknown = doc.getMap(root).get(id);
    if (one === undefined) return undefined;
    const held = keys.reduce<unknown>((within, key) => (within instanceof Y.Map ? within.get(key) : undefined), one);
    if (held instanceof Y.Map) return 'a map';
    return JSON.stringify(held instanceof Y.AbstractType ? held.toJSON() : held) ?? 'nothing';
  };
}

/**
 * The places a step changed, as they are now.
 * @param doc - The document.
 * @param step - The step, just made.
 * @returns The places.
 */
export function placesOf(doc: Y.Doc, step: Y.UndoManager['undoStack'][number]): StepPlaces {
  const paths: string[][] = [];
  const made = new Set<string>();
  for (const changed of [step.insertions, step.deletions]) {
    for (const item of itemsIn(doc, changed)) {
      const path = pathTo(doc, item);
      if (path.length === 0) continue;
      paths.push(path);
      if (changed === step.insertions && path.length === 2 && path[0] !== 'block') made.add(path[1]!);
    }
  }
  const read = reader(doc);
  return new Map(
    paths
      // A node it placed may be moved, and generated on, and is taken back all the same.
      .filter(([, id, field]) => field === undefined || field === 'data' || !made.has(id!))
      .map((path) => JSON.stringify(path))
      .map((place) => [place, read(place)]),
  );
}

/**
 * What of a step's places somebody has changed since. One that is no longer
 * there is left out: nothing of theirs is in it.
 * @param doc - The document.
 * @param places - The places, as the step left them.
 * @returns The ids of the nodes, edges and blocks.
 */
export function changedSince(doc: Y.Doc, places: StepPlaces): string[] {
  const read = reader(doc);
  const changed = [...places].filter(([place, was]) => ![was, undefined].includes(read(place)));
  return [...new Set(changed.map(([place]) => (JSON.parse(place) as string[])[1]!))];
}
