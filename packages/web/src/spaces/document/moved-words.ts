// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Words a step moved between two blocks (inner#2487, design 4.3). Splitting a
 * block writes its second half anew in the one it makes, and putting a block
 * behind the one before writes its words anew there. Both blocks then go back
 * together or not at all: with only one of them, the words are in the document
 * twice, or what somebody else typed among them is left in the other block.
 *
 * Yjs only knows that letters went and others came. Which are the same ones,
 * the editor's own transactions say: they map each place in the document
 * before them to one after. One of ours that lays a whole line anew says it
 * itself (`tellLaidWords`).
 *
 * A formula, a line break or whatever else stands among the words is a letter
 * here.
 *
 * A drag (`tellDrag`) is one place, which goes back whole or not at all, so
 * of its words only what they are where it put them counts (`wordsPut`).
 */

import { Fragment, type Node as PMNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import * as Y from 'yjs';

import { itemNow, itemsIn, piecesNow, type UndoStep } from '@web/data/yjs/keeping-undo-manager';
import { blocksOf, boxIdOf, boxOf, holdsBoxes, idItemOf, textItems, written } from '@web/spaces/document/block-state';

/** Words a transaction lays anew: where they were, and where they start now. */
interface LaidWords {
  from: number;
  to: number;
  at: number;
}

/** The meta that says which words a transaction lays anew. */
const LAID_WORDS = 'documentLaidWords';

/**
 * Says which words of a line a transaction puts in another one, where it
 * replaces the whole line and its mapping has them gone.
 * @param tr - The transaction, with that done.
 * @param from - Where the words started, in the document before it.
 * @param to - Where they ended there.
 * @param at - Where they start now.
 */
export function tellLaidWords(tr: Transaction, from: number, to: number, at: number): void {
  tr.setMeta(LAID_WORDS, { from, to, at } satisfies LaidWords);
}

/** The meta that says a transaction takes away what the same step puts down elsewhere. */
const DRAGS = 'documentDrags';

/**
 * Says that a transaction takes away what the same step puts down elsewhere.
 * @param tr - The transaction.
 */
export function tellDrag(tr: Transaction): void {
  tr.setMeta(DRAGS, true);
}

/** What the user did in the editor at once, with all that plugins added to it. */
export interface Dispatch {
  /** The document before it. */
  before: PMNode;
  /** The document after it. */
  after: PMNode;
  /** Which place in the one is which in the other. */
  mapping: Mapping;
  /** The words it says itself it lays anew. */
  laid: LaidWords | null;
  /** Whether it takes away what the same step puts down elsewhere. */
  drags: boolean;
}

/**
 * Starts keeping what the user does in the editor.
 * @param tr - Their transaction.
 * @returns It.
 */
export function dispatched(tr: Transaction): Dispatch {
  return { before: tr.before, after: tr.doc, mapping: new Mapping(tr.mapping.maps), laid: (tr.getMeta(LAID_WORDS) ?? null) as LaidWords | null, drags: tr.getMeta(DRAGS) === true };
}

/**
 * Adds what a plugin did after it.
 * @param dispatch - What the user did.
 * @param tr - The plugin's transaction.
 * @returns Both.
 */
export function followedBy(dispatch: Dispatch, tr: Transaction): Dispatch {
  const mapping = new Mapping(dispatch.mapping.maps);
  mapping.appendMapping(tr.mapping);
  return { before: dispatch.before, after: tr.doc, mapping, laid: dispatch.laid && { ...dispatch.laid, at: tr.mapping.map(dispatch.laid.at) }, drags: dispatch.drags };
}

/** Letters that were written anew: what they were in Yjs, and what they are. */
export interface Rewritten {
  was: Y.ID;
  is: Y.ID;
  length: number;
}

/** Words a step wrote anew that stand together, in another block mostly; in their own when they went to another one and back. */
export interface MovedWords {
  /** The block they were in. */
  from: Y.ID;
  /** What they lay in there, which they go back into; null where the step took the block itself. */
  home: Y.ID | null;
  /** The block they went to. */
  to: Y.ID;
  /** The letters there. */
  letters: { id: Y.ID; length: number }[];
  /** How they look there: each with its marks. */
  look: string;
}

/**
 * An id some way behind another.
 * @param id - The other.
 * @param by - How far.
 * @returns It.
 */
function behind(id: Y.ID, by: number): Y.ID {
  return Y.createID(id.client, id.clock + by);
}

/**
 * The letters of a block, without the blocks nested in it.
 * @param block - The block's item.
 * @param counts - Which items count.
 * @returns Where each is in Yjs, in order.
 */
function lettersOf(block: Y.Item, counts: (item: Y.Item) => boolean): Y.ID[] {
  return textItems(block, counts).flatMap(({ id, length }) => Array.from({ length }, (_, by) => behind(id, by)));
}

/**
 * How the letters of a block look.
 * @param block - The block's item.
 * @returns Each of them with its marks, in order.
 */
function looksOf(block: Y.Item): [letter: string, marks: string][] {
  const looks: [string, string][] = [];
  /**
   * Reads the letters of a part of the block.
   * @param part - The part.
   * @param inLine - Whether it is in the block's line, and not the line itself.
   */
  const walk = (part: unknown, inLine: boolean): void => {
    if (holdsBoxes(part)) return;
    if (part instanceof Y.XmlElement && inLine) looks.push([part.nodeName, written(part.getAttributes())]);
    else if (part instanceof Y.XmlElement) part.toArray().forEach((one) => { walk(one, true); });
    else if (part instanceof Y.XmlText) {
      for (const { insert, attributes = {} } of part.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        const marks = written(attributes);
        if (typeof insert === 'string') looks.push(...insert.split('').map((letter): [string, string] => [letter, marks]));
      }
    }
  };
  boxOf(block)?.toArray().forEach((part) => { walk(part, false); });
  return looks;
}

/**
 * Tells which letter of which block is at a place in the editor.
 * @param doc - The editor's document.
 * @returns What tells it: the block's id and how many letters are ahead in it, or null where there is none.
 */
function letterAt(doc: PMNode): (pos: number) => { block: string; ahead: number } | null {
  let [start, end, block, first] = [0, 0, '', 0];
  return (pos) => {
    if (pos < start || pos >= end) {
      const at = doc.resolve(pos);
      if (!at.nodeAfter?.isInline) return null;
      start = pos - at.textOffset;
      end = pos + at.nodeAfter.nodeSize;
      first = 0;
      for (let index = 0; index < at.index(); index += 1) first += at.parent.child(index).nodeSize;
      block = '';
      for (let depth = at.depth; depth > 0 && block === ''; depth -= 1) block = (at.node(depth).attrs['id'] as string | null | undefined) ?? '';
    }
    return { block, ahead: first + pos - start };
  };
}

/**
 * Adds a letter that was written anew to others.
 * @param rewritten - The others.
 * @param was - What it was.
 * @param is - What it is.
 */
function add(rewritten: Rewritten[], was: Y.ID, is: Y.ID): void {
  const last = rewritten.at(-1);
  if (last && Y.compareIDs(behind(last.was, last.length), was) && Y.compareIDs(behind(last.is, last.length), is)) last.length += 1;
  else rewritten.push({ was, is, length: 1 });
}

/**
 * Where in the document before a dispatch its steps part it. What stands
 * between two of these goes the same way through all of them.
 * @param mapping - The dispatch's mapping.
 * @returns The places, in order.
 */
function partedAt(mapping: Mapping): number[] {
  const { maps } = mapping;
  const back = maps.map((map) => map.invert());
  const places = new Set<number>();
  for (const [index, map] of maps.entries()) {
    map.forEach((start, end) => {
      for (const place of [start, end]) for (const side of [-1, 1]) places.add(back.slice(0, index).reduceRight((pos, one) => one.map(pos, side), place));
    });
  }
  return [...places].sort((a, b) => a - b);
}

/**
 * The line of each block in the editor.
 * @param doc - The editor's document.
 * @returns Them, by the block's id.
 */
function linesOf(doc: PMNode): Map<string, PMNode> {
  const lines = new Map<string, PMNode>();
  doc.descendants((node) => {
    const id: unknown = node.attrs['id'];
    if (typeof id === 'string' && node.firstChild?.inlineContent) lines.set(id, node.firstChild);
  });
  return lines;
}

/**
 * The letters a dispatch wrote anew in Yjs.
 * @param doc - The document, with the dispatch written to it.
 * @param dispatch - The dispatch.
 * @param tr - What wrote it.
 * @returns Them.
 */
export function rewrittenBy(doc: Y.Doc, dispatch: Dispatch, tr: Y.Transaction): Rewritten[] {
  if (tr.deleteSet.clients.size === 0) return [];
  const { before, after, mapping, laid } = dispatch;
  const [start, end] = [before.content.findDiffStart(after.content), before.content.findDiffEnd(after.content)];
  if (start === null || end === null) return [];
  let [first, last] = [Math.min(start, end.a), Math.max(start, end.a)];
  // Each run of words in a line is a text of its own in Yjs: a formula or a line break put among them, or taken out, has the rest of the line written anew.
  if ([...tr.changed].some(([type, keys]) => keys.has(null) && type instanceof Y.XmlElement && !holdsBoxes(type))) {
    const [head, tail] = [before.resolve(first), before.resolve(last)];
    if (head.parent.inlineContent) first = head.start();
    if (tail.parent.inlineContent) last = tail.end();
  }
  const same: [from: { block: string; ahead: number }, to: { block: string; ahead: number }, length: number][] = [];
  const parted = [...partedAt(mapping), ...(laid === null ? [] : [laid.from, laid.to])].sort((a, b) => a - b);
  let next = 0;
  const [here, there] = [letterAt(before), letterAt(after)];
  let lines: [Map<string, PMNode>, Map<string, PMNode>] | null = null;
  const kept = new Map<string, boolean>();
  /**
   * Whether a block has the words it had. One moved whole is deleted and put in anew under its id, which the mapping does not tell.
   * @param block - The block's id.
   * @returns True when it has.
   */
  const asItWas = (block: string): boolean => {
    lines ??= [linesOf(before), linesOf(after)];
    if (!kept.has(block)) kept.set(block, lines[0].get(block)?.content.eq(lines[1].get(block)?.content ?? Fragment.empty) ?? false);
    return kept.get(block)!;
  };
  before.nodesBetween(first, last, (node, pos) => {
    if (!node.isInline) return;
    const behindIt = Math.min(pos + node.nodeSize, last);
    for (let [at, end] = [Math.max(pos, first), 0]; at < behindIt; at = end) {
      while (next < parted.length && parted[next]! <= at) next += 1;
      end = Math.min(parted[next] ?? behindIt, behindIt);
      const [head, tail] = [mapping.mapResult(at, 1), mapping.mapResult(end, -1)];
      const stands = !head.deletedAfter && !tail.deletedBefore && tail.pos === head.pos + end - at;
      const from = here(at);
      if (!stands && (laid === null || at < laid.from || at >= laid.to)) {
        if (from !== null && asItWas(from.block)) same.push([from, from, end - at]);
        continue;
      }
      const to = there(stands ? head.pos : laid!.at + at - laid!.from);
      if (from !== null && to !== null) same.push([from, to, end - at]);
    }
  });
  if (same.length === 0) return [];

  /**
   * Whether an item was in the document ahead of the dispatch.
   * @param item - The item.
   * @returns True when it was.
   */
  const had = (item: Y.Item): boolean => item.id.clock < (tr.beforeState.get(item.id.client) ?? 0) && (!item.deleted || Y.isDeleted(tr.deleteSet, item.id));
  const live = blocksOf(doc);
  const [were, are] = [new Map<string, Y.ID[]>(), new Map<string, Y.ID[]>()];
  const needed = [new Set(same.map(([from]) => from.block)), new Set(same.map(([, to]) => to.block))] as const;
  for (const item of [...live, ...itemsIn(doc, tr.deleteSet)]) {
    if (!had(item)) continue;
    let id = idItemOf(item) ?? null;
    while (id !== null && !had(id)) id = id.left;
    const block = id?.content.getContent().at(-1) as string | undefined;
    if (block !== undefined && needed[0].has(block)) were.set(block, lettersOf(item, had));
  }
  for (const item of live) if (needed[1].has(boxIdOf(item)!)) are.set(boxIdOf(item)!, lettersOf(item, (text) => !text.deleted));

  const rewritten: Rewritten[] = [];
  for (const [from, to, length] of same) {
    for (let by = 0; by < length; by += 1) {
      const [was, is] = [were.get(from.block)?.[from.ahead + by], are.get(to.block)?.[to.ahead + by]];
      if (was === undefined || is === undefined || !Y.isDeleted(tr.deleteSet, was) || is.clock < (tr.beforeState.get(is.client) ?? 0)) continue;
      add(rewritten, was, is);
    }
  }
  return rewritten;
}

/**
 * Tells what letters were before they were written anew.
 * @param rewritten - The letters written anew.
 * @returns What tells it of one: null when it is none of them.
 */
function sourceIn(rewritten: readonly Rewritten[]): (id: Y.ID) => Y.ID | null {
  let last: Rewritten | undefined;
  /**
   * Whether a letter is one of some.
   * @param one - Them.
   * @param id - The letter.
   * @returns True when it is.
   */
  const holds = (one: Rewritten, id: Y.ID): boolean => one.is.client === id.client && id.clock >= one.is.clock && id.clock < one.is.clock + one.length;
  return (id) => {
    if (last === undefined || !holds(last, id)) last = rewritten.find((one) => holds(one, id));
    return last === undefined ? null : behind(last.was, id.clock - last.is.clock);
  };
}

/**
 * The letters a step wrote anew once it goes on: one it wrote anew twice was
 * what it was at first.
 * @param earlier - Those it had.
 * @param later - Those it wrote anew now.
 * @returns All of them.
 */
export function goneOn(earlier: readonly Rewritten[], later: readonly Rewritten[]): Rewritten[] {
  const source = sourceIn(earlier);
  const all = [...earlier];
  for (const { was, is, length } of later) {
    for (let by = 0; by < length; by += 1) add(all, source(behind(was, by)) ?? behind(was, by), behind(is, by));
  }
  return all;
}

/**
 * The letters that taking a step back wrote anew: those the step did, the
 * other way around.
 * @param doc - The document.
 * @param rewritten - Those the step wrote anew.
 * @param step - The step that taking it back made.
 * @returns Them.
 */
export function takenBack(doc: Y.Doc, rewritten: readonly Rewritten[], step: UndoStep): Rewritten[] {
  return rewritten.flatMap(({ was, is, length }) => piecesNow(doc, was, length)
    .filter(({ id, item }) => !item.deleted && Y.isDeleted(step.insertions, id))
    .flatMap((back) => piecesNow(doc, behind(is, back.at), back.length)
      .filter(({ id }) => Y.isDeleted(step.deletions, id))
      .map(({ at, id, length: many }) => ({ was: id, is: behind(back.id, at), length: many }))));
}

/**
 * The block an item lies in.
 * @param item - The item.
 * @returns The block's item, or null when it lies in none.
 */
function blockAround(item: Y.Item): Y.Item | null {
  let around = (item.parent as Y.AbstractType<unknown>)._item;
  while (around !== null && boxIdOf(around) === undefined) around = (around.parent as Y.AbstractType<unknown>)._item;
  return around;
}

/**
 * The words a step wrote anew.
 * @param doc - The document, as the step left it.
 * @param step - The step.
 * @param rewritten - The letters it wrote anew.
 * @returns Them.
 */
export function movedWords(doc: Y.Doc, step: UndoStep, rewritten: readonly Rewritten[]): MovedWords[] {
  const source = sourceIn(rewritten);
  /**
   * Whether the step took an item out that was there before it.
   * @param item - The item.
   * @returns True when it did.
   */
  const took = (item: Y.Item): boolean => Y.isDeleted(step.deletions, item.id) && !Y.isDeleted(step.insertions, item.id);
  const blocks = new Set(rewritten.flatMap(({ is }) => {
    const item = Y.getItem(doc.store, is);
    const block = item instanceof Y.Item && !item.deleted ? blockAround(item) : null;
    return block === null ? [] : [block];
  }));
  const moved: MovedWords[] = [];
  for (const to of blocks) {
    const looks = looksOf(to);
    let words: { from: Y.Item; start: number; moved: MovedWords } | null = null;
    /**
     * Ends the words that stand together.
     * @param end - Where in the block.
     */
    const over = (end: number): void => {
      if (words !== null) moved.push({ ...words.moved, look: JSON.stringify(looks.slice(words.start, end)) });
      words = null;
    };
    const letters = lettersOf(to, (item) => !item.deleted);
    for (const [index, id] of letters.entries()) {
      const was = source(id);
      const item = was && Y.getItem(doc.store, was);
      const from = item instanceof Y.Item && took(item) ? blockAround(item) : null;
      if (words !== null && words.from !== from) over(index);
      if (from === null) continue;
      if (words === null) {
        let home: Y.Item | null = from.deleted ? null : (item!.parent as Y.AbstractType<unknown>)._item;
        while (home !== null && took(home)) home = (home.parent as Y.AbstractType<unknown>)._item;
        // What the step wrote right ahead of them, such as a formula, goes with them: words typed in between would else end up behind them.
        let start = index;
        while (start > 0 && Y.isDeleted(step.insertions, letters[start - 1]!) && source(letters[start - 1]!) === null) start -= 1;
        words = { from, start, moved: { from: from.id, home: home && home.id, to: to.id, letters: letters.slice(start, index).map((one) => ({ id: one, length: 1 })), look: '' } };
      }
      const last = words.moved.letters.at(-1);
      if (last && Y.compareIDs(behind(last.id, last.length), id)) last.length += 1;
      else words.moved.letters.push({ id, length: 1 });
    }
    over(looks.length);
  }
  return moved;
}

/**
 * The words a step put in the document.
 * @param doc - The document, as the step left it.
 * @param step - The step.
 * @returns Them, those that stand together as one.
 */
export function wordsPut(doc: Y.Doc, step: UndoStep): MovedWords[] {
  const blocks = new Set(itemsIn(doc, step.insertions).flatMap((item) => (item.deleted ? [] : blockAround(item) ?? [])));
  return [...blocks].flatMap((block) => {
    const looks = looksOf(block);
    const found: { start: number; letters: Y.ID[] }[] = [];
    for (const [index, id] of lettersOf(block, (item) => !item.deleted).entries()) {
      if (!Y.isDeleted(step.insertions, id)) continue;
      const last = found.at(-1);
      if (last && last.start + last.letters.length === index) last.letters.push(id);
      else found.push({ start: index, letters: [id] });
    }
    return found.map(({ start, letters }) => ({ from: block.id, home: null, to: block.id, letters: letters.map((id) => ({ id, length: 1 })), look: JSON.stringify(looks.slice(start, start + letters.length)) }));
  });
}

/**
 * Whether the words a step moved no longer are as it left them.
 * @param doc - The document.
 * @param moved - The words.
 * @returns True when somebody changed them, or what they go back into is gone.
 */
export function changedWords(doc: Y.Doc, moved: MovedWords): boolean {
  const to = itemNow(doc, Y.getItem(doc.store, moved.to));
  if (to === null) return true;
  const there = lettersOf(to, (item) => !item.deleted);
  const letters = moved.letters.flatMap(({ id, length }) => piecesNow(doc, id, length)).flatMap(({ id, length }) => Array.from({ length }, (_, by) => behind(id, by)));
  const start = there.findIndex((id) => Y.compareIDs(id, letters[0]!));
  if (start < 0 || letters.some((id, index) => !Y.compareIDs(id, there[start + index] ?? null))) return true;
  if (JSON.stringify(looksOf(to).slice(start, start + letters.length)) !== moved.look) return true;
  return moved.home !== null && itemNow(doc, Y.getItem(doc.store, moved.home)) === null;
}
