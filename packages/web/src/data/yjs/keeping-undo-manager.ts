// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as Y from 'yjs';

/** One step on an undo or redo stack. */
export type UndoStep = Y.UndoManager['undoStack'][number];

/** Some of what an item holds, as the document has it now. */
interface Piece {
  /** How far into what was asked for it starts. */
  at: number;
  /** Where it is now. */
  id: Y.ID;
  length: number;
  /** The item it is in. */
  item: Y.Item | Y.GC;
}

/**
 * Where something of a document is now: undoing what deleted it brings it
 * back as another item, or as several.
 * @param doc - The document.
 * @param id - Where it starts.
 * @param length - How long it is.
 * @returns It, in pieces that went the same way.
 */
export function piecesNow(doc: Y.Doc, id: Y.ID, length: number): Piece[] {
  const pieces: Piece[] = [];
  for (let at = 0; at < length;) {
    let now = Y.createID(id.client, id.clock + at);
    let item: Y.Item | Y.GC = Y.getItem(doc.store, now);
    let same = length - at;
    for (;;) {
      same = Math.min(same, item.id.clock + item.length - now.clock);
      if (!(item instanceof Y.Item) || item.redone === null) break;
      now = Y.createID(item.redone.client, item.redone.clock + now.clock - item.id.clock);
      item = Y.getItem(doc.store, now);
    }
    pieces.push({ at, id: now, length: same, item });
    at += same;
  }
  return pieces;
}

/**
 * What a step made, as it is now.
 * @param doc - The document.
 * @param step - The step.
 * @returns The items. Text may have come back as several.
 */
export function madeNow(doc: Y.Doc, step: UndoStep): Set<Y.Item> {
  return new Set(itemsIn(doc, step.insertions).flatMap(({ id, length }) => piecesNow(doc, id, length)).flatMap(({ item }) => (item instanceof Y.Item && !item.deleted ? [item] : [])));
}

/** What of a step is not taken back, as the document is now. */
export interface Staying {
  /** What stays whole, each with all that lies in it. */
  kept: Iterable<Y.Item>;
  /** Whether an item the step deleted may come back, for one that does not lie in what stays; every one may when left out. */
  back?: (item: Y.Item) => boolean;
}

/** What is read of a step before it is taken back. */
interface Taking extends Staying {
  step: UndoStep;
  /** What it made, as it is now. */
  made: ReadonlySet<Y.Item>;
  kept: ReadonlySet<Y.Item>;
}

/**
 * The items of a document in a step's insertions or deletions.
 * @param doc - The document.
 * @param changed - Which of it, by client and clock.
 * @returns The items.
 */
export function itemsIn(doc: Y.Doc, changed: UndoStep['insertions']): Y.Item[] {
  return [...changed.clients].flatMap(([client, ranges]) => {
    const structs = doc.store.clients.get(client) ?? [];
    return ranges.flatMap(({ clock, len }) => (len === 0 ? [] : structs.slice(Y.findIndexSS(structs, clock), Y.findIndexSS(structs, clock + len - 1) + 1)));
  }).filter((struct) => struct instanceof Y.Item);
}

/**
 * What an item is now: undoing what deleted it brings it back as another.
 * @param doc - The document.
 * @param item - The item.
 * @returns The item it is, or null when it is gone.
 */
export function itemNow(doc: Y.Doc, item: Y.Item): Y.Item | null {
  let now: Y.Item | Y.GC = item;
  while (now instanceof Y.Item && now.redone !== null) now = Y.getItem(doc.store, now.redone);
  return now instanceof Y.Item && !now.deleted ? now : null;
}

/**
 * Whether an item is, or lies in, one of a set.
 * @param doc - The document.
 * @param item - The item, or one that was deleted.
 * @param set - The set.
 * @returns True when it does.
 */
export function liesIn(doc: Y.Doc, item: Y.Item, set: ReadonlySet<Y.Item>): boolean {
  if (set.size === 0) return false;
  for (let one: Y.Item | null = item; one !== null; one = (one.parent as Y.AbstractType<unknown>)._item) {
    one = itemNow(doc, one) ?? one;
    if (set.has(one)) return true;
  }
  return false;
}

/**
 * An undo manager that leaves whole what somebody else has worked in since a
 * step made it (inner#2487, design 4.3): taking it back would take what they
 * did along. The rest of the step is taken back. What stays, each kind of
 * document says itself.
 */
export abstract class KeepingUndoManager extends Y.UndoManager {
  /** The step being taken back. */
  private taking: Taking | null = null;

  /**
   * What of a step stays, as the document is now.
   * @param step - The step.
   * @param made - What the step made, as it is now.
   * @returns What stays.
   */
  protected abstract stays(step: UndoStep, made: ReadonlySet<Y.Item>): Staying;

  /**
   * Whether an undo may delete an item that does not lie in what stays.
   * @param _item - The item.
   * @param _made - What the step made, as it is now.
   * @returns True to allow it.
   */
  protected mayGo(_item: Y.Item, _made: ReadonlySet<Y.Item>): boolean {
    return true;
  }

  /**
   * What is known of a step, read the first time yjs asks about it: that is
   * ahead of anything it writes.
   * @param step - The step.
   * @returns What the step made, and what of it stays.
   */
  private read(step: UndoStep): Taking {
    if (this.taking?.step !== step) {
      const made = madeNow(this.doc, step);
      const { kept, back } = this.stays(step, made);
      this.taking = { step, made, kept: new Set(kept), back };
    }
    return this.taking;
  }

  /**
   * What an undo may delete.
   * @param item - The item it proposes to delete.
   * @param step - The step being taken back.
   * @returns True to allow it.
   */
  override deleteFilter = (item: Y.Item, step: UndoStep): boolean => {
    const { made, kept } = this.read(step);
    return !liesIn(this.doc, item, kept) && this.mayGo(item, made);
  };

  /**
   * What an undo may bring back.
   * @param item - The item the step deleted.
   * @param step - The step being taken back.
   * @returns True to allow it.
   */
  override restoreFilter = (item: Y.Item, step: UndoStep): boolean => {
    const { kept, back } = this.read(step);
    return !liesIn(this.doc, item, kept) && (back?.(item) ?? true);
  };
}
