// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as Y from 'yjs';

/** One step on an undo or redo stack. */
export type UndoStep = Y.UndoManager['undoStack'][number];

/**
 * What a step made, as it is now.
 * @param doc - The document.
 * @param step - The step.
 * @returns The items. Text may have come back as several.
 */
export function madeNow(doc: Y.Doc, step: UndoStep): Set<Y.Item> {
  const made = new Set<Y.Item>();
  for (const { id, length } of itemsIn(doc, step.insertions)) {
    for (let done = 0; done < length;) {
      let at = Y.createID(id.client, id.clock + done);
      let one: Y.Item | Y.GC = Y.getItem(doc.store, at);
      let rest = length - done;
      for (;;) {
        rest = Math.min(rest, one.id.clock + one.length - at.clock);
        if (!(one instanceof Y.Item) || one.redone === null) break;
        at = Y.createID(one.redone.client, one.redone.clock + at.clock - one.id.clock);
        one = Y.getItem(doc.store, at);
      }
      if (one instanceof Y.Item && !one.deleted) made.add(one);
      done += rest;
    }
  }
  return made;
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
