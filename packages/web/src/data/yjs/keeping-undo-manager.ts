// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as Y from 'yjs';

/** One step on an undo or redo stack. */
export type UndoStep = Y.UndoManager['undoStack'][number];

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
 * An undo manager that leaves whole what somebody else has worked in since a
 * step made it (inner#2487, design 4.3): taking it back would take what they
 * did along. The rest of the step is taken back. What stays, each kind of
 * document says itself.
 */
export abstract class KeepingUndoManager extends Y.UndoManager {
  /** The steps on the stack being taken back, while an undo or a redo runs. */
  protected popping: readonly UndoStep[] = [];

  /** What stays whole of each of them. */
  private kept: readonly ReadonlySet<Y.Item>[] = [];

  /**
   * What of a step stays whole, as the document is now.
   * @param step - The step.
   * @returns The items, each with all that lies in it.
   */
  protected abstract keptOf(step: UndoStep): Y.Item[];

  /**
   * Whether an item lies in something of the step being taken back that stays.
   * @param item - The yjs item undo proposes to delete.
   * @returns True when it does.
   */
  protected staysWhole(item: Y.Item): boolean {
    // yjs takes the step off its stack first, and goes on to the one before when it changes nothing.
    const kept = this.kept[(this.undoing ? this.undoStack : this.redoStack).length];
    for (let one: Y.Item | null = item; one !== null; one = (one.parent as Y.AbstractType<unknown>)._item) {
      if (kept?.has(one)) return true;
    }
    return false;
  }

  /**
   * Takes back the last step of a stack.
   * @param stack - The stack.
   * @param pop - What takes it back.
   * @returns The step, or null.
   */
  private take(stack: readonly UndoStep[], pop: () => UndoStep | null): UndoStep | null {
    this.popping = [...stack];
    // Read before anything is written: yjs puts back what a step deleted ahead of asking what may go.
    this.kept = this.popping.map((step) => new Set(this.keptOf(step)));
    try {
      return pop();
    } finally {
      this.popping = [];
      this.kept = [];
    }
  }

  /**
   * Undoes the last step.
   * @returns The step, or null.
   */
  override undo(): UndoStep | null {
    return this.take(this.undoStack, () => super.undo());
  }

  /**
   * Redoes the last undone step.
   * @returns The step, or null.
   */
  override redo(): UndoStep | null {
    return this.take(this.redoStack, () => super.redo());
  }
}
