// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Copying and cutting where a table whose cells hold blocks is involved
 * (inner#1619 design 5.7).
 *
 * BlockNote's copy (`copyExtension.ts`) reads a cell selection as cells of
 * words alone, which comes out empty for cells that hold blocks, writes the
 * plain text through its Markdown export, which flattens every cell of a
 * table to its words, and copies words in one cell inside the table around
 * them. Here, ahead of it:
 *
 * - selected cells copy as a table of those cells, their blocks kept, and a
 *   cut then empties them;
 * - words in one cell copy as the cell's blocks, without the table;
 * - a selection that takes a table whole copies that table whole
 *   (`heldRange`), from the table's edge;
 * - a selection across columns that starts at a nested line copies with that
 *   line at the top of its column (`columnLed`);
 * - any other selection that holds a table copies as BlockNote copies it,
 *   with the plain text people read (`blocksPlainText`).
 *
 * A stored (legacy) table copies by the same rules (inner#1351 design §5.4.3
 * "stored tables"): words in one of its cells as those words, a selection
 * across its cells, or leaving or entering it, with the whole table, and a
 * cut and a drag's move take away what the copy carries. Temporary, with #1362's conversion of
 * stored tables: it goes once no stored document holds a `table` node.
 *
 * Every other selection is BlockNote's.
 */

import {
  createExtension,
  fragmentToBlocks,
  nodeToBlock,
  selectedFragmentToHTML,
  type BlockNoteEditor,
} from '@blocknote/core';
import { Fragment, Slice, type ResolvedPos } from '@tiptap/pm/model';
import type { Selection} from '@tiptap/pm/state';
import { AllSelection, NodeSelection, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { CellSelection, deleteCellSelection } from '@tiptap/pm/tables';
import type { EditorView } from '@tiptap/pm/view';

import { withScreenSides } from '@web/spaces/document/document-line-sides';
import { blocksPlainText } from '@web/spaces/document/document-table-markdown';
import { bodyEdgeBetween } from '@web/spaces/document/document-body-edge-selection';
import { heldRange, replaceHeld, type HeldTables } from '@web/spaces/document/document-table-leave-selection';
import { bodyDepthBetween } from '@web/spaces/document/document-body-carrier';
import { DOC_COLUMN } from '@web/spaces/document/document-column-geometry';
import { DOC_TABLE, tableAround, type TableAt } from '@web/spaces/document/document-table-nodes';

/** The editor, as far as copying reads it. */
type CopyEditor = BlockNoteEditor<never, never, never>;

/** What goes on the clipboard. */
export interface Clipped {
  readonly internal: string;
  readonly external: string;
  readonly plain: string;
}

/**
 * The innermost cell or column (inner#1314) both ends of a selection are in,
 * when they are in one.
 * @param selection - The selection.
 * @returns Its depth, or -1.
 */
function oneCellDepth(selection: Selection): number {
  const { $from, $to } = selection;
  // The innermost cell or column (inner#1314): a column in a cell is a body
  // of its own inside the cell's, and columns selected there lie in the cell.
  // Words from one cell of a table to another are in none.
  const depth = bodyDepthBetween($from, $to);
  const role = $from.node($from.sharedDepth($to.pos)).type.spec['tableRole'];
  return depth > 0 && role !== 'table' && role !== 'row' ? depth : -1;
}

/**
 * Whether a selection's range holds a whole table or part of one.
 * @param selection - The selection.
 * @returns True when a table is in it.
 */
function holdsTable(selection: Selection): boolean {
  let found = false;
  selection.$from.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.type.name === DOC_TABLE) found = true;
    return !found;
  });
  return found;
}

/**
 * The internal HTML of a slice, as ProseMirror writes it for its own paste.
 * @param view - The editor view.
 * @param slice - The slice.
 * @returns The HTML.
 */
function internalHTML(view: EditorView, slice: Slice): string {
  return view.serializeForClipboard(slice).dom.innerHTML;
}

/**
 * The blocks a copy of the selection carries where it is not BlockNote's to
 * write, and the slice ProseMirror pastes back from them.
 */
export interface ClippedBlocks {
  readonly blocks: never[];
  /** The slice for the internal HTML, or null where the selection's own export writes it. */
  readonly slice: Slice | null;
}

/** Blocks whose copy writes its own slice. */
type SlicedBlocks = ClippedBlocks & { readonly slice: Slice };

/**
 * Selected cells, as a table of those cells.
 * @param view - The editor view.
 * @param selection - The cell selection.
 * @returns The blocks and the slice.
 */
export function cellsBlocks(view: EditorView, selection: CellSelection): SlicedBlocks {
  const slice = selection.content();
  const first = slice.content.firstChild;
  // prosemirror-tables hands the whole table when every cell is selected, and
  // its rows otherwise.
  const table =
    first?.type.name === DOC_TABLE ? first : view.state.schema.nodes[DOC_TABLE].create(null, slice.content);
  return { blocks: [nodeToBlock(table, view.state.doc) as never], slice };
}

/**
 * Words in one cell, as the cell's blocks.
 * @param view - The editor view.
 * @param depth - The cell's depth.
 * @returns The blocks and the slice.
 */
function inCellBlocks(view: EditorView, depth: number): ClippedBlocks {
  const { selection } = view.state;
  // A selection's content carries every node from the document down to the
  // ends; the levels down to the cell are the table around the words, and
  // what is left is what the cell holds (Outline `TableCell.ts`
  // `transformCopied` cuts the same levels).
  const whole = selection.content();
  let content: Fragment = whole.content;
  for (let level = 0; level < depth; level += 1) {
    content = content.firstChild?.content ?? Fragment.empty;
  }
  // The cell's blocks go back into a block group, as the body's own copy
  // starts, so each end opens as deep as the same lines copied in the body.
  const group = view.state.schema.nodes['blockGroup'].create(null, content);
  const slice = columnLed(new Slice(Fragment.from(group), Math.max(0, whole.openStart - depth) + 1, Math.max(0, whole.openEnd - depth) + 1));
  return { blocks: fragmentToBlocks(slice.content.firstChild!.content as never) as never[], slice };
}

/**
 * The stored (legacy) table a position is in.
 * @param $at - The position.
 * @returns It, or null outside any.
 */
function storedAround($at: ResolvedPos): TableAt | null {
  for (let d = 1; d <= $at.depth; d += 1) if ($at.node(d).type.name === 'table') return { pos: $at.before(d), node: $at.node(d) };
  return null;
}

/**
 * The tables at the ends of a selection reaching into a stored (legacy)
 * table, stored or not, taken whole as a selection leaving a table of blocks
 * takes them (`heldTables`): a selection across a stored table's cells takes
 * it whole. Words in one cell are the selection's own; selections of cells,
 * of a node and of everything are their own.
 * @param selection - The selection.
 * @returns The table at each end, or null when the selection reaches no stored table or stays in one of its cells.
 */
function storedEnds(selection: Selection): HeldTables | null {
  if (selection.empty || selection instanceof CellSelection || selection instanceof NodeSelection || selection instanceof AllSelection) return null;
  const { $from, $to } = selection;
  const from = storedAround($from);
  const to = storedAround($to);
  if ($from.sameParent($to) || (from === null && to === null)) return null;
  return { from: from ?? tableAround($from), to: to ?? tableAround($to) };
}

/**
 * What a selection reaching into a stored (legacy) table acts on: its range
 * widened over the table at each end, stored or not (`heldRange`). A stored
 * table's range starts with its block, so the copy carries the block it
 * stands in, and ends with the table, the lines nested under it left out.
 * @param selection - The selection.
 * @returns The range, or null when the selection reaches no stored table or stays in one of its cells.
 */
export function storedTableRange(selection: Selection): { from: number; to: number } | null {
  const ends = storedEnds(selection);
  const range = heldRange(selection, ends);
  return range !== null && ends?.from?.node.type.name === 'table' ? { ...range, from: ends.from.pos - 1 } : range;
}

/**
 * Takes away what a selection reaching into a stored (legacy) table acts on,
 * as a selection leaving a table of blocks is taken away (`replaceHeld`): the
 * table at each end turns into an empty line, a stored one into the line of
 * its block, which keeps the lines nested under it.
 * @param selection - The selection, on the transaction's document.
 * @param tr - The transaction.
 * @returns Whether the selection reached a stored table; false leaves it to the caller.
 */
export function replaceStoredHeld(selection: Selection, tr: Transaction): boolean {
  const ends = storedEnds(selection);
  return ends !== null && replaceHeld(selection, tr, undefined, bodyEdgeBetween, ends);
}

/**
 * Words in one cell of a stored (legacy) table, as a line of those words
 * opened into the line at both ends.
 * @param view - The editor view.
 * @returns The blocks and the slice, or null when the selection is not inside one stored cell.
 */
function inStoredCell(view: EditorView): ClippedBlocks | null {
  const { selection, schema } = view.state;
  const { $from, $to } = selection;
  if (!$from.sameParent($to) || storedAround($from) === null) return null;
  const words = $from.parent.content.cut($from.parentOffset, $to.parentOffset);
  const line = schema.nodes['blockContainer'].create(null, schema.nodes['paragraph'].create(null, words));
  const group = schema.nodes['blockGroup'].create(null, line);
  return { blocks: fragmentToBlocks(group.content as never) as never[], slice: new Slice(Fragment.from(group), 3, 3) };
}

/**
 * The range a selection that takes tables whole acts on: one reaching into a
 * stored (legacy) table (`storedTableRange`) first, then one leaving a table
 * of blocks (`heldRange`). The copy and Add to Agent's gate both read it, so
 * what is judged is what is handed.
 * @param selection - The selection.
 * @returns The range, or null when the selection takes no table whole.
 */
export function wholeTablesRange(selection: Selection): { from: number; to: number } | null {
  return storedTableRange(selection) ?? heldRange(selection);
}

/**
 * A range that starts in a column at a nested line, with that line taken out
 * of the parents cut away, which keep nothing but their block groups: a
 * column holds whole blocks. In the body a paste takes them out
 * (`lifted` in `document-paste-slice.ts`).
 * @param slice - The range.
 * @returns It with its first column led by a block of its own, or the same when it is.
 */
function columnLed(slice: Slice): Slice {
  let lifts = 0;
  /**
   * Leads the first of some nodes by a block of its own.
   * @param content - The nodes.
   * @param inColumn - Whether they lie in a column.
   * @returns Them, so led.
   */
  const led = (content: Fragment, inColumn: boolean): Fragment => {
    const first = content.firstChild;
    if (first === null || first.isTextblock || first.isLeaf) return content;
    if (inColumn && first.type.name === 'blockContainer' && first.firstChild?.type.name === 'blockGroup') {
      lifts += 1;
      return led(first.firstChild.content.append(content.cut(first.nodeSize)), true);
    }
    return content.replaceChild(0, first.copy(led(first.content, inColumn || first.type.name === DOC_COLUMN)));
  };
  const content = led(slice.content, false);
  return lifts === 0 ? slice : new Slice(content, slice.openStart - 2 * lifts, slice.openEnd);
}

/**
 * The blocks a copy of the selection carries, where it is not BlockNote's to
 * write: selected cells, words in one cell, a range holding a table, or one
 * starting at a nested line of a column.
 * @param view - The editor view.
 * @returns The blocks, or null to leave the copy to BlockNote.
 */
export function tableClippedBlocks(view: EditorView): ClippedBlocks | null {
  const { selection } = view.state;
  if (selection.empty) return null;
  if (selection instanceof CellSelection) return cellsBlocks(view, selection);
  // A node selected in a cell (a picture, a video) is BlockNote's to copy, as
  // in the body: its content carries the node alone, not the levels above.
  if (selection instanceof NodeSelection) return null;
  const storedCell = inStoredCell(view);
  if (storedCell !== null) return storedCell;
  // A selection reaching into a stored table, or leaving a table, carries the
  // whole table (inner#1619 T14). It never stays in one cell, so the order
  // against the one-cell branch below changes nothing.
  const held = wholeTablesRange(selection);
  if (held !== null) {
    const slice = columnLed(view.state.doc.slice(held.from, held.to));
    // The blocks are read with the nodes around the range: when both ends
    // share a block, the table nested under it, the range opens inside that
    // block and its own words sit outside any block of their own.
    const whole = columnLed(view.state.doc.slice(held.from, held.to, true));
    return { blocks: fragmentToBlocks(whole.content as never) as never[], slice };
  }
  const depth = oneCellDepth(selection);
  if (depth > 0) return inCellBlocks(view, depth);
  const own = selection.content();
  const led = columnLed(own);
  if (led === own && !holdsTable(selection)) return null;
  return { blocks: fragmentToBlocks(led.content as never) as never[], slice: led === own ? null : led };
}

/** What BlockNote's own copy says in its HTML that it is one, read where a paste finds the HTML alone. */
export const OWN_COPY = 'data-blocknote-clipboard';

/**
 * The HTML of a copy, saying that it is the body's own.
 * @param html - The HTML.
 * @returns It, marked as BlockNote marks its own.
 */
function ownCopy(html: string): string {
  return `<template ${OWN_COPY}="true"></template>${html}`;
}

/**
 * What a copy of the selection puts on the clipboard, where it is not
 * BlockNote's to write.
 * @param editor - The editor.
 * @param view - The editor view.
 * @returns The clipboard, or null to leave the copy to BlockNote.
 */
export function tableClipped(editor: CopyEditor, view: EditorView): Clipped | null {
  const picked = tableClippedBlocks(view);
  if (picked === null) return null;
  if (picked.slice === null) {
    const { clipboardHTML, externalHTML } = selectedFragmentToHTML(view, editor);
    return { internal: clipboardHTML, external: ownCopy(externalHTML), plain: blocksPlainText(editor, picked.blocks) };
  }
  return clippedOf(editor, view, { blocks: picked.blocks, slice: picked.slice });
}

/**
 * The plain text a copy of the selection writes for people, which a drag of
 * the same selection carries too: ProseMirror serialises both alike, and the
 * chat box takes a drop's plain text.
 * @param editor - The editor.
 * @param view - The editor view.
 * @returns The plain text.
 */
function copiedPlainText(editor: CopyEditor, view: EditorView): string {
  return tableClipped(editor, view)?.plain ?? selectedFragmentToHTML(view, editor).plain;
}

/**
 * What a copy of some blocks and their slice puts on the clipboard.
 * @param editor - The editor.
 * @param view - The editor view.
 * @param picked - The blocks and the slice.
 * @returns The clipboard.
 */
function clippedOf(editor: CopyEditor, view: EditorView, picked: SlicedBlocks): Clipped {
  return {
    internal: internalHTML(view, picked.slice),
    external: ownCopy(withScreenSides(editor.blocksToHTMLLossy(picked.blocks))),
    plain: blocksPlainText(editor, picked.blocks),
  };
}

/**
 * What a copy of some cells puts on the clipboard, the same as Cmd+C with
 * those cells selected.
 * @param editor - The editor.
 * @param view - The editor view.
 * @param cells - The cells.
 * @returns The clipboard.
 */
export function cellsClipped(editor: CopyEditor, view: EditorView, cells: CellSelection): Clipped {
  return clippedOf(editor, view, cellsBlocks(view, cells));
}

/**
 * Writes what a copy carries onto the clipboard.
 * @param event - The copy or cut.
 * @param clipped - What it carries.
 */
export function writeClipped(event: ClipboardEvent, clipped: Clipped): void {
  const data = event.clipboardData;
  if (data === null) return;
  event.preventDefault();
  data.clearData();
  data.setData('blocknote/html', clipped.internal);
  data.setData('text/html', clipped.external);
  data.setData('text/plain', clipped.plain);
}

/**
 * The extension that takes these copies and cuts, and gives a selection drag
 * the plain text its copy writes.
 * @returns The extension, for the assembly to register.
 */
export const documentTableCopyExtension = createExtension(({ editor }) => {
  // Set while the body's own dragstart runs, the one serialising whose plain
  // text is kept; `writing` is the serialising the copy itself does inside.
  let dragging = false;
  let writing = false;
  const copyEditor = editor as unknown as CopyEditor;
  return {
    key: 'documentTableCopy',
    // BlockNote's own copy and block drag pass the HTML they write for other
    // programs through this (its patch, `clipboardHTML`).
    clipboardHTML: withScreenSides,
    prosemirrorPlugins: [
      new Plugin({
        key: new PluginKey('documentTableCopy'),
        props: {
          // A selection drag carries the plain text a copy of it writes, as
          // ProseMirror serialises a copy and a drag alike; every other
          // serialising is Tiptap's. A selected block's drag is BlockNote's
          // own, which moves the selection onto the block's container first.
          clipboardTextSerializer: (_slice, view) => {
            if (!dragging || writing) return '';
            writing = true;
            try {
              return copiedPlainText(copyEditor, view);
            } finally {
              writing = false;
            }
          },
          // A drag of the selection carries what its copy does (words in a cell
          // without the table around them, a range leaving a table with the
          // table): ProseMirror keeps this slice at dragstart (`view.dragging`),
          // before the selection can move (Outline `TableCell.ts` clips the same).
          transformCopied: (slice, view) =>
            (slice.eq(view.state.selection.content()) ? tableClippedBlocks(view)?.slice : null) ?? slice,
          handleDOMEvents: {
            dragstart: () => {
              dragging = true;
              queueMicrotask(() => {
                dragging = false;
              });
              return false;
            },
            copy: (view, event) => {
              const clipped = tableClipped(copyEditor, view);
              if (clipped === null) return false;
              writeClipped(event, clipped);
              return true;
            },
            cut: (view, event) => {
              const clipped = tableClipped(copyEditor, view);
              if (clipped === null) return false;
              writeClipped(event, clipped);
              if (!view.editable) return true;
              const tr = view.state.tr;
              if (view.state.selection instanceof CellSelection) {
                deleteCellSelection(view.state, view.dispatch);
              } else {
                if (!replaceStoredHeld(view.state.selection, tr)) tr.deleteSelection();
                view.dispatch(tr);
              }
              return true;
            },
          },
        },
      }),
    ],
  };
});
