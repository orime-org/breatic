// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A selection with one end in a table and the other outside it takes the whole
 * table (inner#1619 T14), as Lexical (`$fixRangeSelectionForSelectedTable`) and
 * CKEditor 5 (its selection post-fixer) do: everything acting on such a
 * selection acts on the whole table.
 *
 * A ProseMirror selection's range has to stay where its ends are: the view
 * reads it back from the page while the pointer drags (prosemirror-view
 * `selectionFromDOM`, and our body-edge pointer from the selection's ends), and
 * a range set apart from them turns a drag into a caret. So the selection
 * keeps its ends on the table's first or last words (`TableSpanSelection`, and
 * the body-edge selection's end in text), which makes its range every word of
 * the table; what has to act on the whole table, the blocks without words at
 * its edges included, reads `heldRange`: the decoration
 * drawing every cell selected, and copying and a drag's content
 * (`document-table-copy.ts`).
 *
 * Deleting is the selection's own replace, `replaceHeld`, shared by
 * `TableSpanSelection` and the body-edge selection: each table it takes
 * becomes an empty line (`swapHeld`), and the selection then goes as the
 * body's own does. Cut, a drag's move, Enter and Shift+Enter
 * (`document-enter.ts`) and a paste reach it through the selection's replace, and a typed key through
 * `tr.insertText`; a pasted link marks the selection, as in the body. These
 * take it away first through `takeAwayHeldTables`, which leaves the caret
 * where the body's deletes do: Backspace, Delete, the word and line deletes
 * (`document-table-keys.ts`) and the browser's own deletes (`beforeinput`). A
 * pasted table turns the held tables into empty lines first
 * (`swapHeldTables`) and then goes over what is left as in the body.
 *
 * What the browser would put in itself is taken here for every selection the
 * body has its own replace for, across columns (`document-column-span-selection.ts`)
 * and to an edge of the body (`document-body-edge-selection.ts`) too: an input
 * method's composition finds the selection gone (`makeWay`), and text that
 * comes with no key goes in as a typed letter does (`typeWithNoKey`).
 */

import { createExtension } from '@blocknote/core';
import { Slice, type Node as PMNode } from '@tiptap/pm/model';
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state';
import { CellSelection, __pastedCells as pastedCells } from '@tiptap/pm/tables';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { bodyEdgeAt, bodyEdgePos } from '@web/spaces/document/document-body-edge-pos';
import { DOC_TABLE, isTableCell, tableAround, type TableAt } from '@web/spaces/document/document-table-nodes';

/** The class every cell of a table in such a selection carries. */
export const IN_SELECTION = 'doc-table-in-selection';

/** The tables a selection takes whole: the one around each of its ends, if any. */
export interface HeldTables {
  /** Around the end towards the start. */
  readonly from: TableAt | null;
  /** Around the end towards the end. */
  readonly to: TableAt | null;
}

/**
 * The position after a table.
 * @param table - The table.
 * @returns The position.
 */
function endOf(table: TableAt): number {
  return table.pos + table.node.nodeSize;
}

/**
 * The tables a selection takes whole: one end in a table and the other
 * outside it, in another table, or on an edge of the body (which can lie in
 * a table the body starts or ends with). Selections of cells, of a node and
 * of everything are their own.
 * @param selection - The selection.
 * @returns The tables, or null when no end leaves a table.
 */
export function heldTables(selection: Selection): HeldTables | null {
  if (selection.empty || selection instanceof CellSelection || selection instanceof NodeSelection || selection instanceof AllSelection) {
    return null;
  }
  const doc = selection.$anchor.doc;
  const start = Math.min(selection.anchor, selection.head);
  const end = Math.max(selection.anchor, selection.head);
  const from = tableAround(doc.resolve(start));
  const to = tableAround(doc.resolve(end));
  if (from === null && to === null) return null;
  const onEdge = bodyEdgeAt(doc, start) !== null || bodyEdgeAt(doc, end) !== null;
  return from !== null && to !== null && from.pos === to.pos && !onEdge ? null : { from, to };
}

/**
 * What a selection that takes tables whole acts on: its range widened over
 * those tables.
 * @param selection - The selection.
 * @param tables - The tables it takes whole; passed only for a stored (legacy) table's ends (`document-table-copy.ts`), temporary with #1362's conversion of stored tables.
 * @returns The range, or null when it takes no table whole.
 */
export function heldRange(selection: Selection, tables = heldTables(selection)): { from: number; to: number } | null {
  if (tables === null) return null;
  return {
    from: tables.from?.pos ?? Math.min(selection.anchor, selection.head),
    to: tables.to === null ? Math.max(selection.anchor, selection.head) : endOf(tables.to),
  };
}

/** Builds a selection of one kind between two positions. */
type Rebuild = (doc: PMNode, anchor: number, head: number) => Selection;

/**
 * The empty line a table turns into: a paragraph carrying the table's own
 * props it has, its quote and colour among them, as the line the table stood
 * for would.
 * @param table - The table.
 * @returns The line's block.
 */
function emptyLineFor(table: PMNode): PMNode {
  const { schema } = table.type;
  const paragraph = schema.nodes['paragraph']!;
  const attrs = Object.fromEntries(Object.keys(paragraph.spec.attrs ?? {}).filter((name) => name in table.attrs).map((name) => [name, table.attrs[name]]));
  return schema.nodes['blockContainer']!.create(null, paragraph.create(attrs));
}

/**
 * Turns each table a selection takes whole into an empty line, its end in the
 * table moved onto that line: the selection the body would hold had the
 * table been an empty line.
 * @param selection - The selection.
 * @param tr - The transaction.
 * @param rebuild - Builds a selection of the same kind on the changed document.
 * @param tables - The tables it takes whole; passed only for a stored (legacy) table's ends (`document-table-copy.ts`), temporary with #1362's conversion of stored tables.
 * @returns That selection on the changed document, or null when the selection takes no table whole.
 */
export function swapHeld(selection: Selection, tr: Transaction, rebuild: Rebuild, tables = heldTables(selection)): Selection | null {
  if (tables === null) return null;
  const doc = tr.doc;
  // The later table first, so the earlier one's position still holds.
  const held = [tables.to, tables.from?.pos === tables.to?.pos ? null : tables.from].filter((table): table is TableAt => table !== null);
  const steps = tr.steps.length;
  for (const table of held) {
    const line = emptyLineFor(table.node);
    // A table standing in a block (a stored one) turns into that block's line.
    // Temporary, with #1362's conversion of stored tables: it goes once no
    // stored document holds a `table` node.
    tr.replaceWith(table.pos, endOf(table), doc.resolve(table.pos).parent.type === line.type ? line.firstChild! : line);
  }
  const mapping = tr.mapping.slice(steps);
  /**
   * Where an end of the selection lands on the changed document.
   * @param pos - The end.
   * @returns The position.
   */
  const place = (pos: number): number => {
    const edge = bodyEdgeAt(doc, pos);
    if (edge !== null) return bodyEdgePos(tr.doc, edge);
    const table = held.find((t) => pos > t.pos && pos < endOf(t));
    // In the words of the line that took the table's place.
    return table === undefined ? mapping.map(pos) : Selection.findFrom(tr.doc.resolve(mapping.map(table.pos, -1)), 1, true)!.from;
  };
  return rebuild(tr.doc, place(selection.anchor), place(selection.head));
}

/**
 * Replaces a selection that takes tables whole, the tables whole: what a
 * selection's own `replace` and `replaceWith` do for a selection leaving a
 * table and for one to an edge of the body. Each table it takes becomes an
 * empty line (`swapHeld`), and the selection then goes the way the body's own
 * does: the lines at its ends join, the blocks between go, and an end on an
 * edge of the body takes everything to that edge.
 * @param selection - The selection.
 * @param tr - The transaction.
 * @param content - What goes in its place: a slice (`replace`), a node (`replaceWith`), or nothing.
 * @param rebuild - Builds a selection of the same kind on the changed document.
 * @param tables - The tables it takes whole; passed only for a stored (legacy) table's ends (`document-table-copy.ts`), temporary with #1362's conversion of stored tables.
 * @returns Whether the selection took a table whole; false leaves it to the selection's usual replace.
 */
export function replaceHeld(selection: Selection, tr: Transaction, content: Slice | PMNode | undefined, rebuild: Rebuild, tables = heldTables(selection)): boolean {
  const rest = swapHeld(selection, tr, rebuild, tables);
  if (rest === null) return false;
  if (content === undefined || content instanceof Slice) rest.replace(tr, content);
  else rest.replaceWith(tr, content);
  return true;
}

/**
 * The body-edge selection, which rebuilds itself through `bodyEdgeBetween`
 * when its tables turn into empty lines; this module cannot import that.
 */
interface SwapsTables {
  swapTables(tr: Transaction): Selection | null;
}

/**
 * Turns the tables the editor's selection takes whole into empty lines and
 * leaves the selection over what is left, for an input the body then handles
 * as its own: a pasted table, a paste over ends in code blocks (`putContent`
 * in `document-put.ts`).
 * @param view - The editor view.
 */
export function swapHeldTables(view: EditorView): void {
  const { selection } = view.state;
  const tr = view.state.tr;
  const rest = 'swapTables' in selection ? (selection as SwapsTables).swapTables(tr) : swapHeld(selection, tr, textBetween);
  if (rest !== null) view.dispatch(tr.setSelection(rest));
}

/**
 * A text selection between two positions.
 * @param doc - The document.
 * @param anchor - The anchor.
 * @param head - The head.
 * @returns The selection.
 */
const textBetween: Rebuild = (doc, anchor, head) => TextSelection.between(doc.resolve(anchor), doc.resolve(head));

/** A selection leaving a table, its ends on the table's first or last words. */
export class TableSpanSelection extends TextSelection {
  /**
   * Replaces the selection, the tables at its ends whole.
   * @param tr - The transaction.
   * @param content - What goes in its place.
   */
  override replace(tr: Transaction, content?: Slice): void {
    if (!replaceHeld(this, tr, content, textBetween)) super.replace(tr, content);
  }

  /**
   * Replaces the selection with a node, the tables at its ends whole.
   * @param tr - The transaction.
   * @param node - The node.
   */
  override replaceWith(tr: Transaction, node: PMNode): void {
    if (!replaceHeld(this, tr, node, textBetween)) super.replaceWith(tr, node);
  }
}

/**
 * The first (towards the start) or last (towards the end) place in a table a
 * caret can stand: where an end of a selection taking the table whole sits.
 * @param doc - The document.
 * @param table - The table.
 * @param dir - -1 for the end towards the start, 1 for the end towards the end.
 * @returns The position.
 */
export function tableEdgeText(doc: PMNode, table: TableAt, dir: -1 | 1): number {
  // A selection's end in the table is such a place, so one is always found
  // inside the table.
  return dir < 0
    ? Selection.findFrom(doc.resolve(table.pos + 1), 1, true)!.from
    : Selection.findFrom(doc.resolve(endOf(table) - 1), -1, true)!.to;
}

/**
 * The body-edge selection, which moves its own end in text; this module
 * cannot import it.
 */
interface HoldsTablesWhole {
  wholeTables(): Selection | null;
}

/**
 * The selection a selection leaving a table becomes: its ends in the tables
 * it takes whole moved onto those tables' outer words, so that its range is
 * every word of them, as every reader of the range needs.
 * @param state - The editor state.
 * @returns The selection taking the whole table, or null when it is already so or does not leave a table.
 */
function wholeTableSelection(state: EditorState): Selection | null {
  const { selection, doc } = state;
  if ('wholeTables' in selection) return (selection as HoldsTablesWhole).wholeTables();
  const tables = selection instanceof TextSelection ? heldTables(selection) : null;
  if (tables === null) return null;
  const from = tables.from === null ? selection.from : tableEdgeText(doc, tables.from, -1);
  const to = tables.to === null ? selection.to : tableEdgeText(doc, tables.to, 1);
  if (selection instanceof TableSpanSelection && from === selection.from && to === selection.to) return null;
  const [anchor, head] = selection.anchor <= selection.head ? [from, to] : [to, from];
  return new TableSpanSelection(doc.resolve(anchor), doc.resolve(head));
}

/**
 * The table around the selection's moving end, when the selection takes it whole.
 * @param state - The editor state.
 * @returns The table, or null.
 */
export function tableAtLeavingHead(state: EditorState): TableAt | null {
  return heldTables(state.selection) === null ? null : tableAround(state.selection.$head);
}

/** The selection across columns, which keeps a column for what comes in; this module cannot import that. */
interface MakesWay {
  makeWay(tr: Transaction): void;
}

/**
 * Deletes a transaction's selection, the caret left where the body's own
 * deletes leave it. For one reaching the start of the body that is where it
 * started (Tiptap's `deleteSelection` puts the caret there while an end stays
 * on the edge); the replace alone puts it on the next line.
 * @param tr - The transaction.
 * @returns The transaction.
 */
function deleteToStart(tr: Transaction): Transaction {
  const { selection, doc } = tr;
  const steps = tr.steps.length;
  tr.deleteSelection();
  if (selection instanceof NodeSelection || bodyEdgeAt(doc, selection.from) !== 'start') return tr;
  return tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.slice(steps).map(selection.from, -1))));
}

/**
 * Takes a transaction's selection away for what comes in its place, the caret
 * left where that goes: over whole columns the one the selection starts in
 * stays, which a delete would take.
 * @param tr - The transaction.
 * @returns The transaction.
 */
export function makeWay(tr: Transaction): Transaction {
  if (!('makeWay' in tr.selection)) return deleteToStart(tr);
  (tr.selection as unknown as MakesWay).makeWay(tr);
  return tr;
}

/**
 * Takes away a selection that takes tables whole, through the selection's own
 * replace, the caret left where the body's own deletes leave it.
 * @param view - The editor view.
 * @returns Whether there was one to take away.
 */
export function takeAwayHeldTables(view: EditorView): boolean {
  if (heldTables(view.state.selection) === null) return false;
  view.dispatch(deleteToStart(view.state.tr).scrollIntoView());
  return true;
}

/**
 * Puts text the browser would insert with no key or composition (an emoji
 * picker) where a typed letter goes, as prosemirror-view's `keypress` does:
 * over a selection inside one line the browser inserts it, over any other it
 * replaces the selection, and a selected node takes none (BlockNote's
 * `NodeSelectionKeyboard`).
 * @param view - The editor view.
 * @param text - The text.
 * @returns False when it is the browser's to insert.
 */
function typeWithNoKey(view: EditorView, text: string | null): boolean {
  const { selection } = view.state;
  const { from, to, $from, $to } = selection;
  if (text === null || text === '' || view.composing || (selection instanceof TextSelection && $from.sameParent($to))) return false;
  if (selection instanceof NodeSelection) return true;
  /**
   * The text over the selection.
   * @returns The transaction.
   */
  const insert = (): Transaction => view.state.tr.insertText(text).scrollIntoView();
  if (view.someProp('handleTextInput', (handle) => handle(view, from, to, text, insert)) !== true) view.dispatch(insert());
  return true;
}

/**
 * Every cell of the tables a selection holds whole.
 * @param state - The editor state.
 * @returns The decorations.
 */
function cellsInSelection(state: EditorState): DecorationSet {
  const range = heldRange(state.selection);
  if (range === null) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  state.doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (node.type.name !== DOC_TABLE) return true;
    node.descendants((child, at) => {
      if (!isTableCell(child)) return true;
      const cellPos = pos + 1 + at;
      decorations.push(Decoration.node(cellPos, cellPos + child.nodeSize, { class: IN_SELECTION }));
      return false;
    });
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

/**
 * The extension.
 * @returns The extension, for the assembly to register.
 */
export const documentTableLeaveSelectionExtension = createExtension(() => ({
  key: 'documentTableLeaveSelection',
  prosemirrorPlugins: [
    new Plugin({
      key: new PluginKey('documentTableLeaveSelection'),
      appendTransaction: (transactions, _old, state) => {
        if (!transactions.some((tr) => tr.selectionSet || tr.docChanged)) return null;
        const whole = wholeTableSelection(state);
        return whole === null ? null : state.tr.setSelection(whole);
      },
      props: {
        decorations: cellsInSelection,
        // A pasted table over an end in a table would go into that table's
        // cells (prosemirror-tables `handlePaste`, which runs next), so the
        // held tables turn into empty lines first; every other paste goes
        // through the selection's own replace, or a link onto it, as in the
        // body.
        handlePaste: (view, _event, slice) => {
          if (heldTables(view.state.selection) !== null && pastedCells(slice) !== null) swapHeldTables(view);
          return false;
        },
        // A typed key replaces the selection with its letter, through the
        // selection's own replace, as the body's typing does. From a table,
        // the letter takes the marks of the empty line in the table's place:
        // none unless the user picked some.
        handleTextInput: (view, _from, _to, text) => {
          const tables = heldTables(view.state.selection);
          if (tables === null) return false;
          const tr = view.state.tr;
          if (tables.from !== null && tr.storedMarks === null) tr.setStoredMarks([]);
          view.dispatch(tr.insertText(text).scrollIntoView());
          return true;
        },
        handleDOMEvents: {
          compositionstart: (view) => {
            const { selection, tr } = view.state;
            if (heldTables(selection) !== null || 'makeWay' in selection || 'swapTables' in selection) view.dispatch(makeWay(tr).scrollIntoView());
            return false;
          },
          beforeinput: (view, event) => {
            const taken = event.inputType === 'insertText' ? typeWithNoKey(view, event.data) : event.inputType.startsWith('delete') && takeAwayHeldTables(view);
            if (!taken) return false;
            event.preventDefault();
            return true;
          },
        },
      },
    }),
  ],
}));
