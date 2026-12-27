// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Words a step moved between two blocks (inner#2487, design 4.3). Splitting a
 * block writes its second half anew in the one it makes, and putting a block
 * behind the one before writes its words anew there. Both blocks then go back
 * together or not at all: with only one of them, the words are in the document
 * twice, or what somebody else typed among them is left in the other block.
 */

import * as Y from 'yjs';

import { itemNow, itemsIn, type UndoStep } from '@web/data/yjs/keeping-undo-manager';
import { boxIdOf, boxOf, holdsBoxes, textItems, written } from '@web/spaces/document/block-state';

/** Words a step moved from one block to the next one, or the one before. */
export interface MovedWords {
  /** The block they were in. */
  from: Y.ID;
  /** Whether the step left that block in the document. */
  fromStands: boolean;
  /** The block they went to. */
  to: Y.ID;
  /** The words. */
  words: string;
  /** How they look there: each with its marks. */
  look: string;
}

/**
 * Write out the text of items.
 * @param items - The items.
 * @returns The text.
 */
function wordsOf(items: readonly Y.Item[]): string {
  return items.map(({ content }) => (content as Y.ContentString).str).join('');
}

/**
 * How words look in a block.
 * @param block - The block's item.
 * @param words - The words.
 * @returns Each of them with its marks, or null when the block does not hold them together.
 */
function lookOf(block: Y.Item, words: string): string | null {
  const units: [string, string][] = [];
  /**
   * Reads the words of a part of the block.
   * @param part - The part.
   */
  const walk = (part: unknown): void => {
    if (holdsBoxes(part)) return;
    if (part instanceof Y.XmlElement) part.toArray().forEach(walk);
    else if (part instanceof Y.XmlText) {
      for (const { insert, attributes = {} } of part.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        const marks = written(attributes);
        if (typeof insert === 'string') units.push(...insert.split('').map((unit): [string, string] => [unit, marks]));
      }
    }
  };
  boxOf(block)?.toArray().forEach(walk);
  const at = units.map(([unit]) => unit).join('').indexOf(words);
  return at < 0 ? null : JSON.stringify(units.slice(at, at + words.length));
}

/**
 * The block that was ahead of one before a step, in the order a user reads them.
 * @param block - The block's item, or the item of one that was deleted.
 * @param made - What the step made.
 * @returns The item of the block ahead, or null.
 */
function blockAhead(block: Y.Item, made: ReadonlySet<Y.Item>): Y.Item | null {
  let ahead = block.left;
  while (ahead !== null && (ahead.deleted || made.has(ahead))) ahead = ahead.left;
  for (let box = ahead && boxOf(ahead); box; box = ahead && boxOf(ahead)) {
    const last: unknown = box.toArray().find((part) => part instanceof Y.XmlElement && part.nodeName === 'blockGroup');
    const nested = last instanceof Y.XmlElement ? (last.toArray().at(-1)?._item ?? null) : null;
    if (nested === null) return ahead;
    ahead = nested;
  }
  for (let around = (block.parent as Y.AbstractType<unknown>)._item; around !== null; around = (around.parent as Y.AbstractType<unknown>)._item) {
    if (boxIdOf(around) !== undefined) return around.deleted ? null : around;
  }
  return null;
}

/**
 * The words a step moved between blocks.
 * @param doc - The document, as the step left it.
 * @param step - The step.
 * @returns Them.
 */
export function movedWords(doc: Y.Doc, step: UndoStep): MovedWords[] {
  if (step.insertions.clients.size === 0 || step.deletions.clients.size === 0) return [];
  const made = new Set(itemsIn(doc, step.insertions).filter((item) => !item.deleted));
  const took = new Set(itemsIn(doc, step.deletions).filter((item) => !Y.isDeleted(step.insertions, item.id)));
  /**
   * The blocks among items, by id.
   * @param items - The items.
   * @returns Them.
   */
  const boxes = (items: ReadonlySet<Y.Item>): Map<string, Y.Item> => new Map([...items].flatMap((item) => { const id = boxIdOf(item); return id === undefined ? [] : [[id, item]]; }));
  const [newOnes, oldOnes] = [boxes(made), boxes(took)];
  const moved: MovedWords[] = [];
  /**
   * Notes words that went from one block to another.
   * @param from - The block they were in.
   * @param to - The block they are in.
   * @param words - The words.
   */
  const add = (from: Y.Item, to: Y.Item, words: string): void => {
    const look = words === '' ? null : lookOf(to, words);
    if (look !== null) moved.push({ from: from.id, fromStands: !from.deleted, to: to.id, words, look });
  };
  for (const [id, block] of newOnes) {
    const ahead = oldOnes.has(id) ? null : blockAhead(block, made);
    if (ahead === null) continue;
    const text = textItems(ahead, (item) => !item.deleted || took.has(item));
    if (text.length > 0 && took.has(text.at(-1)!)) add(ahead, block, wordsOf(text.filter((item) => took.has(item))));
  }
  for (const [id, block] of oldOnes) {
    const ahead = newOnes.has(id) ? null : blockAhead(block, made);
    if (ahead === null) continue;
    const [was, now] = [wordsOf(textItems(block, (item) => took.has(item))), wordsOf(textItems(ahead, (item) => made.has(item)))];
    if (now !== '' && was.endsWith(now)) add(block, ahead, now);
    else if (now.includes(was)) add(block, ahead, was);
  }
  return moved;
}

/**
 * Whether the words a step moved no longer are as it left them.
 * @param doc - The document.
 * @param moved - The words.
 * @param made - What the step made, as it is now.
 * @returns True when somebody changed them, or a block of theirs is gone.
 */
export function changedWords(doc: Y.Doc, moved: MovedWords, made: ReadonlySet<Y.Item>): boolean {
  const to = itemNow(doc, Y.getItem(doc.store, moved.to));
  if (to === null || lookOf(to, moved.words) !== moved.look || !wordsOf(textItems(to, (item) => made.has(item))).includes(moved.words)) return true;
  return moved.fromStands && itemNow(doc, Y.getItem(doc.store, moved.from)) === null;
}
