// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A text selection whose ends stand in different columns, or one in a column
 * and the other outside its group (inner#1314 design §5.5). Replacing it
 * (a delete, a cut, typing, a paste, a drag's move) never runs words from one
 * column into another: each column keeps what was not selected in it, as a
 * cell does (`takeAwayCellContent`); a column the selection covers from its
 * first word to its last goes whole, and the repair rule
 * (`document-column-repair.ts`) dissolves a group left with one column. What
 * goes in lands where the selection started. Where the column it started in is
 * covered whole, that is ahead of what is left of the line it ended in, else
 * in that column, which stays, as a whole cell does
 * (`document-cell-content-selection.ts`). A selection over all lines of one
 * column is of this kind too.
 *
 * The selection keeps its ends where they are, as `TableSpanSelection` does,
 * and only its replace differs; a plugin turns a text selection that runs
 * across columns into one after every change. Typing reaches the replace
 * through `tr.insertText(text)`; an input method's composition, Enter and a
 * paste of blocks make way for what they put in first (`makeWay`), and the
 * browser's own deletes take the selection away.
 */

import { createExtension } from '@blocknote/core';
import type { Node as PMNode, ResolvedPos, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Transform } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';

import { bodyDepthBetween } from '@web/spaces/document/document-body-carrier';
import { DOC_COLUMN, DOC_COLUMN_LIST } from '@web/spaces/document/document-column-geometry';
import { heldRange, heldTables, makeWay, swapHeld, TableSpanSelection, tableEdgeText } from '@web/spaces/document/document-table-leave-selection';

/** A range taken out of the document. */
interface Piece {
  readonly from: number;
  readonly to: number;
  /** Whether it is the whole column the selection starts in, which goes with it. */
  readonly startGoes: boolean;
}

/**
 * The id of the innermost column around a position.
 * @param doc - The document.
 * @param pos - The position.
 * @returns The id, or null outside any column.
 */
export function columnAt(doc: PMNode, pos: number): string | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name === DOC_COLUMN) return String(node.attrs['id']);
  }
  return null;
}

/**
 * Whether a selection's ends stand in different columns, or one in a column
 * and the other outside it.
 * @param selection - The selection.
 * @returns True when it runs across columns.
 */
function spansColumns(selection: Selection): boolean {
  if (selection.empty || !(selection instanceof TextSelection)) return false;
  const doc = selection.$from.doc;
  return columnAt(doc, selection.from) !== columnAt(doc, selection.to);
}

/**
 * Whether a selection covers every line of one column, more than one: taking
 * it away takes the column out of its group, as `wholeCellContent` says of a
 * cell and its row.
 * @param selection - The selection.
 * @returns True when it does.
 */
function wholeColumn(selection: Selection): boolean {
  const { $from, $to } = selection;
  if (!(selection instanceof TextSelection) || selection.empty || $from.sameParent($to)) return false;
  const depth = bodyDepthBetween($from, $to);
  if ($from.node(depth).type.name !== DOC_COLUMN) return false;
  const { doc } = $from;
  return Selection.findFrom(doc.resolve($from.start(depth)), 1)?.from === selection.from && Selection.findFrom(doc.resolve($from.end(depth)), -1)?.to === selection.to;
}

/**
 * The pieces a selection across columns takes away, in document order: the
 * selected part of each column it starts or ends in, each column it covers
 * whole, and the body's words around the groups. A group left with one column
 * or none goes by the repair rule.
 * @param doc - The document.
 * @param from - The selection's start.
 * @param to - The selection's end.
 * @returns The pieces.
 */
function piecesOf(doc: PMNode, from: number, to: number): Piece[] {
  const pieces: Piece[] = [];
  let cursor = from;
  /**
   * Takes the body's words from the cursor to a position.
   * @param end - The position.
   */
  const bodyTo = (end: number): void => {
    if (end > cursor) pieces.push({ from: cursor, to: end, startGoes: false });
  };
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== DOC_COLUMN_LIST || pos + node.nodeSize <= from || pos >= to) return true;
    const groupEnd = pos + node.nodeSize;
    const parts: Piece[] = [];
    node.forEach((column, offset) => {
      const start = pos + 1 + offset;
      const end = start + column.nodeSize;
      if (end <= from || start >= to) return;
      // Its first and last content, a picture or a divider as much as words.
      const first = Selection.findFrom(doc.resolve(start + 1), 1)?.from ?? start + 1;
      const last = Selection.findFrom(doc.resolve(end - 1), -1)?.to ?? end - 1;
      if (from <= first && to >= last) parts.push({ from: start, to: end, startGoes: from > start });
      else if (from > start) parts.push({ from, to: end - 1, startGoes: false });
      else parts.push({ from: start + 1, to, startGoes: false });
    });
    bodyTo(Math.min(pos, to));
    pieces.push(...parts);
    cursor = Math.max(cursor, Math.min(groupEnd, to));
    return false;
  });
  bodyTo(to);
  return pieces;
}

/**
 * Where the caret goes beside a column taken away with nothing put in: to the
 * end of the column before it, else to the start of the one behind, as where
 * an empty column goes (`document-column-keys.ts`). Code takes no such caret:
 * what is typed next would become part of it.
 * @param $gone - Where the column stood, once it is gone.
 * @returns The caret, or null where no words are beside it.
 */
function caretBeside($gone: ResolvedPos): number | null {
  if ($gone.parent.type.name !== DOC_COLUMN_LIST) return null;
  return [-1, 1].map((step) => Selection.findFrom($gone, step)).find((found) =>
    found instanceof TextSelection && !found.$head.parent.type.spec.code && found.$head.sharedDepth($gone.pos) >= $gone.depth)?.head ?? null;
}

/**
 * A selection across columns with the table it starts in turned into an empty
 * line, as `TableSpanSelection` does: for what comes in, and where taking that
 * table away would leave the caret no plain words to go to (code takes none,
 * as `caretBeside` says).
 * @param selection - The selection.
 * @param tr - The transaction, still on the selection's document.
 * @param comes - Whether something comes in its place.
 * @returns It on the changed document, or the same when it starts in no table or words are there.
 */
function withLineForCaret(selection: Selection, tr: Transaction, comes: boolean): Selection {
  const tables = heldTables(selection);
  const range = heldRange(selection, tables);
  if (tables === null || tables.from === null || range === null) return selection;
  if (!comes) {
    const left = new Transform(tr.doc);
    for (const piece of piecesOf(tr.doc, range.from, range.to).reverse()) left.delete(piece.from, piece.to);
    const caret = Selection.near(left.doc.resolve(left.mapping.map(range.from, -1)), -1);
    if (caret instanceof TextSelection && !caret.$head.parent.type.spec.code) return selection;
  }
  return swapHeld(selection, tr, (doc, anchor, head) => new ColumnSpanSelection(doc.resolve(anchor), doc.resolve(head)), { from: tables.from, to: null }) ?? selection;
}

/**
 * Takes a selection across columns away, the caret left where what comes in
 * goes, or where the user goes on when nothing does.
 * @param taken - The selection.
 * @param tr - The transaction.
 * @param comes - Whether something comes in its place, for which the column it starts in stays.
 */
function takeAcross(taken: Selection, tr: Transaction, comes: boolean): void {
  const selection = withLineForCaret(taken, tr, comes);
  // A table at an end goes whole, as a selection leaving a table takes it.
  const range = heldRange(selection) ?? selection;
  const pieces = piecesOf(tr.doc, range.from, range.to);
  const startGoes = pieces[0]?.startGoes === true;
  const first = tr.steps.length;
  for (const piece of pieces.slice(1).reverse()) tr.delete(piece.from, piece.to);
  const [start] = pieces;
  if (start !== undefined && startGoes) {
    const rest = tr.mapping.slice(first).map(selection.to, 1);
    const gone = new Transform(tr.doc).delete(start.from, start.to);
    const $rest = gone.doc.resolve(gone.mapping.map(rest, 1));
    const besideColumn = comes ? null : caretBeside(gone.doc.resolve(start.from));
    const caret = $rest.parent.isTextblock ? $rest.pos : besideColumn;
    if (caret === null) {
      // For what comes in, or with no words beside it, a column with an empty
      // line takes its place, as a line does a table's; in one step, which a
      // full Space takes as a delete, and with no id, which the repair would
      // take as an emptied one.
      const column = tr.doc.nodeAt(start.from)!;
      tr.replaceWith(start.from, start.to, column.type.createAndFill({ ...column.attrs, id: null })!);
      tr.setSelection(Selection.near(tr.doc.resolve(start.from + 1), 1));
    } else {
      tr.delete(start.from, start.to);
      tr.setSelection(TextSelection.create(tr.doc, caret));
    }
    return;
  }
  if (start !== undefined) tr.delete(start.from, start.to);
  tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.slice(first).map(selection.from, -1)), -1));
}

/**
 * Takes a selection across columns away for a drag's move, which puts no caret
 * where it was and so leaves no empty line for one.
 * @param selection - The selection.
 * @param tr - The transaction.
 * @returns Whether it was one.
 */
export function dragColumnSpan(selection: Selection, tr: Transaction): boolean {
  if (!(selection instanceof ColumnSpanSelection)) return false;
  const range = heldRange(selection) ?? selection;
  for (const piece of piecesOf(tr.doc, range.from, range.to).reverse()) tr.delete(piece.from, piece.to);
  return true;
}

/** A text selection across columns, or over all lines of one. */
export class ColumnSpanSelection extends TextSelection {
  /**
   * Replaces the selection, column by column.
   * @param tr - The transaction.
   * @param content - What goes in its place.
   */
  override replace(tr: Transaction, content?: Slice): void {
    const comes = content !== undefined && content.size > 0;
    takeAcross(this, tr, comes);
    if (comes) tr.selection.replace(tr, content);
  }

  /**
   * Replaces the selection with a node, column by column.
   * @param tr - The transaction.
   * @param node - The node.
   */
  override replaceWith(tr: Transaction, node: PMNode): void {
    takeAcross(this, tr, true);
    tr.selection.replaceWith(tr, node);
  }

  /**
   * Takes the selection away for what comes in its place (`makeWay` in
   * `document-table-leave-selection.ts`).
   * @param tr - The transaction.
   */
  makeWay(tr: Transaction): void {
    takeAcross(this, tr, true);
  }

  /**
   * This selection with its ends in the tables it takes whole moved onto
   * those tables' outer words, as a selection leaving a table has them
   * (`document-table-leave-selection.ts`).
   * @returns It, or null when its ends are there already.
   */
  wholeTables(): Selection | null {
    const tables = heldTables(this);
    if (tables === null) return null;
    const doc = this.$anchor.doc;
    const from = tables.from === null ? this.from : tableEdgeText(doc, tables.from, -1);
    const to = tables.to === null ? this.to : tableEdgeText(doc, tables.to, 1);
    if (from === this.from && to === this.to) return null;
    const [anchor, head] = this.anchor <= this.head ? [from, to] : [to, from];
    return new ColumnSpanSelection(doc.resolve(anchor), doc.resolve(head));
  }
}

/**
 * The selection a text selection across columns, or over all lines of one, becomes.
 * @param state - The editor state.
 * @returns It, or null when it is already one or is neither.
 */
function columnSpanSelection(state: EditorState): Selection | null {
  const { selection } = state;
  // A plain text selection, or a table's leave selection whose ends stand in
  // different columns; one already across columns and a body-edge selection
  // keep their own kind.
  const plain = Object.getPrototypeOf(selection) === TextSelection.prototype || selection instanceof TableSpanSelection;
  if (!plain || !(spansColumns(selection) || wholeColumn(selection))) return null;
  return new ColumnSpanSelection(selection.$anchor, selection.$head);
}

/**
 * Takes a selection across columns away, through its own replace: the
 * body's deletes take a range by position.
 * @param view - The editor view.
 * @returns Whether there was one.
 */
export function takeAwayColumnSpan(view: EditorView): boolean {
  if (!(view.state.selection instanceof ColumnSpanSelection)) return false;
  view.dispatch(view.state.tr.deleteSelection().scrollIntoView());
  return true;
}

/**
 * The extension.
 * @returns The extension, for the assembly to register.
 */
export const documentColumnSpanSelectionExtension = createExtension(() => ({
  key: 'document-column-span-selection',
  prosemirrorPlugins: [
    new Plugin({
      key: new PluginKey('documentColumnSpanSelection'),
      appendTransaction: (transactions, _old, state) => {
        if (!transactions.some((tr) => tr.selectionSet || tr.docChanged)) return null;
        const span = columnSpanSelection(state);
        return span === null ? null : state.tr.setSelection(span);
      },
      props: {
        handleTextInput: (view, _from, _to, text) => {
          if (!(view.state.selection instanceof ColumnSpanSelection)) return false;
          view.dispatch(view.state.tr.insertText(text).scrollIntoView());
          return true;
        },
        handleDOMEvents: {
          compositionstart: (view) => {
            if (view.state.selection instanceof ColumnSpanSelection) view.dispatch(makeWay(view.state.tr).scrollIntoView());
            return false;
          },
          beforeinput: (view, event) => {
            if (!event.inputType.startsWith('delete') || !takeAwayColumnSpan(view)) return false;
            event.preventDefault();
            return true;
          },
        },
      },
    }),
  ],
}));
