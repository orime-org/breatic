// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a step left the blocks of a document's body (inner#2487, design 4.3).
 * Taking a step back takes away what it made, and what others did in there
 * with it; so every step keeps how its blocks looked, and a block that no
 * longer looks that way has been worked on since.
 */

import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';
import { itemNow } from '@web/data/yjs/keeping-undo-manager';
import { COMMENT_MARK } from '@web/spaces/document/document-comment-extension';

/** Attributes that are no user's edit: what the services write of a file, and the widths a table holds as it is drawn. */
const WRITTEN_FOR_THE_USER = /^(url|mediaWidth|mediaHeight|upload.*|colwidth)$/;

/** A box as a step left it: a block, a table, or a row or cell of one. */
export interface LeftBox {
  /** The box, or its content where the step made only that. */
  at: Y.ID;
  /** The box's own id. */
  id: string;
  /** What it holds itself. */
  own: string;
  /** What the boxes in it hold, for one the step made. */
  inside?: string;
}

/**
 * The element an item is.
 * @param item - The item.
 * @returns The element, or null when it is none.
 */
function elementOf(item: Y.Item): Y.XmlElement | null {
  return item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlElement ? item.content.type : null;
}

/**
 * What gives an item its id, for a box.
 * @param item - The item, or one that was deleted.
 * @returns The item of its id, or undefined when it is no box.
 */
export function idItemOf(item: Y.Item): Y.Item | undefined {
  return elementOf(item)?._map.get('id');
}

/**
 * The id of the box an item is, or was before it was deleted.
 * @param item - The item.
 * @returns The id, or undefined when it is no box.
 */
export function boxIdOf(item: Y.Item): string | undefined {
  return idItemOf(item)?.content.getContent().at(-1) as string | undefined;
}

/**
 * The box an item is.
 * @param item - The item.
 * @returns The box, or null when it is none.
 */
export function boxOf(item: Y.Item): Y.XmlElement | null {
  const element = elementOf(item);
  return element?.getAttribute('id') === undefined ? null : element;
}

/**
 * The blocks of a document's body, with the tables, rows and cells.
 * @param doc - The document.
 * @returns Their items.
 */
export function blocksOf(doc: Y.Doc): Y.Item[] {
  const found: Y.Item[] = [];
  /**
   * Reads the blocks in a part of the body.
   * @param within - The part.
   */
  const walk = (within: Y.XmlFragment): void => {
    for (const part of within.toArray()) {
      if (!(part instanceof Y.XmlElement)) continue;
      if (boxOf(part._item!) !== null) found.push(part._item!);
      walk(part);
    }
  };
  walk(documentBodyFragment(doc));
  return found;
}

/**
 * The box an item is the content of: a block's text or file, beside the
 * blocks nested in it.
 * @param item - The item.
 * @returns The box, or null when it is no box's content.
 */
export function boxHolding(item: Y.Item): Y.XmlElement | null {
  const box = (item.parent as Y.AbstractType<unknown>)._item;
  return item.parentSub !== null || box === null || elementOf(item) === null || holdsBoxes(elementOf(item)) ? null : boxOf(box);
}

/**
 * Whether a part of a box is a box of its own, or the list of those in it.
 * @param part - The part.
 * @returns True when it is.
 */
export function holdsBoxes(part: unknown): boolean {
  return part instanceof Y.XmlElement && (part.nodeName === 'blockGroup' || (part._item !== null && boxIdOf(part._item) !== undefined));
}

/**
 * Write out attributes or marks to compare them by.
 * @param held - Them, by name.
 * @returns The ones a user sets.
 */
export function written(held: Record<string, unknown>): string {
  return JSON.stringify(Object.entries(held)
    // One that is not set, y-prosemirror writes in one editor and takes out in another.
    .filter(([name, value]) => value !== undefined && value !== null && value !== 'undefined' && !WRITTEN_FOR_THE_USER.test(name) && name !== COMMENT_MARK && !name.startsWith(`${COMMENT_MARK}--`))
    .sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Write out what a part of the body holds, to compare it by.
 * @param part - The element or text.
 * @returns It, without what users comment on in it.
 */
function read(part: Y.XmlElement | Y.XmlText): string {
  if (part instanceof Y.XmlElement) return `${part.nodeName}${written(part.getAttributes())}{${part.toArray().map((one) => read(one as Y.XmlElement)).join()}}`;
  const runs: [text: string, marks: string][] = [];
  for (const { insert, attributes = {} } of part.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    const [text, marks] = [typeof insert === 'string' ? insert : JSON.stringify(insert), written(attributes)];
    const last = runs.at(-1);
    if (last?.[1] === marks) last[0] += text;
    else runs.push([text, marks]);
  }
  return JSON.stringify(runs);
}

/**
 * The text of a block, without the blocks nested in it. A formula, a line
 * break or whatever else stands among the words counts as one letter.
 * @param block - The block's item.
 * @param counts - Which items count.
 * @returns The items of the text that count, in order.
 */
export function textItems(block: Y.Item, counts: (item: Y.Item) => boolean): Y.Item[] {
  const found: Y.Item[] = [];
  /**
   * Reads the text in a part of the block.
   * @param type - The part.
   * @param inLine - Whether it is the block's line, and not the block.
   */
  const walk = (type: Y.AbstractType<unknown>, inLine: boolean): void => {
    for (let item = type._start; item !== null; item = item.right) {
      const held = item.content instanceof Y.ContentType ? item.content.type : null;
      if (item.content instanceof Y.ContentString || (inLine && held instanceof Y.XmlElement)) {
        if (counts(item)) found.push(item);
      } else if (held !== null && !holdsBoxes(held)) walk(held, true);
    }
  };
  if (block.content instanceof Y.ContentType) walk(block.content.type, false);
  return found;
}

/**
 * How a box is now.
 * @param at - The item to know it by: the box's own, or that of its content.
 * @param box - The box.
 * @param made - Whether the step made the box, and not its content alone.
 * @returns How it is.
 */
export function leaveBox(at: Y.Item, box: Y.XmlElement, made: boolean): LeftBox {
  const parts = box.toArray() as (Y.XmlElement | Y.XmlText)[];
  return {
    at: at.id,
    id: box.getAttribute('id')!,
    own: written(box.getAttributes()) + parts.filter((part) => !holdsBoxes(part)).map(read).join(),
    ...(made && { inside: parts.filter(holdsBoxes).map(read).join() }),
  };
}

/**
 * Whether somebody has changed a box since a step left it.
 * @param doc - The document.
 * @param left - The box, as the step left it.
 * @param made - What the step made, as it is now.
 * @returns Its item, or null when it is as it was, or gone: nothing of theirs is in it.
 */
export function changedBox(doc: Y.Doc, left: LeftBox, made: ReadonlySet<Y.Item>): Y.Item | null {
  const item = itemNow(doc, Y.getItem(doc.store, left.at));
  if (item === null) return null;
  const box = boxOf(item) ?? boxHolding(item);
  if (box === null) return null;
  // Words somebody took out and put back are theirs, and would stay behind without the rest.
  if (made.has(item) && textItems(box._item!, (text) => !text.deleted && !made.has(text)).length > 0) return item;
  const now = leaveBox(item, box, left.inside !== undefined);
  return now.id === left.id && now.own === left.own && now.inside === left.inside ? null : item;
}
