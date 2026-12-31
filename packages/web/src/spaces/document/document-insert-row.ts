// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the insert menu does to the row it was opened on.
 *
 * Two entries open that menu. The grip menu's insert-below makes a new row
 * under the pressed one (#113, A7): a paragraph carrying that row's quoting,
 * with the caret in it, which the caller then turns into the type picked
 * (`runBlockType`), so the document never holds a half-made row waiting on a
 * decision. The plus on an empty paragraph puts the pick on that row itself
 * (#1097): the row keeps its id and becomes the type, or gets a divider above
 * it.
 */

import type { BlockTypeId } from '@web/spaces/document/document-block-ticks';
import { runBlockType } from '@web/spaces/document/document-block-run';
import { DOC_COLUMN, DOC_COLUMN_LIST } from '@web/spaces/document/document-column-geometry';
import { DIVIDER } from '@web/spaces/document/document-divider';
import { quotedAs, type BlockSpec } from '@web/spaces/document/document-file-input';
import {
  type HandleEditor,
  type PressedBlock,
} from '@web/spaces/document/document-handle-commands';
import { QUOTED } from '@web/spaces/document/document-list-block';
import { MATH_BLOCK } from '@web/spaces/document/document-math';
import { markOwnUndoStep } from '@web/spaces/document/document-undo-step';
import { DOC_TABLE, DOC_TABLE_CELL, DOC_TABLE_ROW } from '@web/spaces/document/document-table-nodes';
import { takesAdd } from '@web/spaces/document/document-takes-add';

/** How many rows and columns a new table has. */
export interface TableSize {
  readonly rows: number;
  readonly cols: number;
}

/** The insert menu's formula entry (inner#1423). */
export const FORMULA = 'formula';

/** The insert menu's columns entry (inner#1314 design §5.3). */
export const COLUMNS = 'columns';

/** One entry of the insert menu: a block type, the divider, columns, a formula, or a table of a size. */
export type InsertChoice =
  | BlockTypeId
  | typeof DIVIDER
  | typeof COLUMNS
  | typeof FORMULA
  | { readonly table: TableSize };

/**
 * Two columns, each holding one empty paragraph.
 * @returns The group block.
 */
function emptyColumns(): BlockSpec {
  const column = { type: DOC_COLUMN, children: [{ type: 'paragraph' }] };
  return { type: DOC_COLUMN_LIST, children: [column, column] } as BlockSpec;
}

/**
 * Puts the caret at the start of a group's first column.
 * @param editor - The editor.
 * @param groupId - The group's id.
 */
function caretInFirstColumn(editor: HandleEditor, groupId: string): void {
  const group = editor.getBlock(groupId) as { children?: { children?: { id: string }[] }[] } | undefined;
  const first = group?.children?.[0]?.children?.[0];
  if (first !== undefined) editor.setTextCursorPosition(first.id, 'start');
}

/**
 * An empty table of a size.
 * @param size - Rows and columns.
 * @param quoted - Whether it sits in a quote.
 * @returns The block, every cell one empty paragraph.
 */
function emptyTable(size: TableSize, quoted: boolean): BlockSpec {
  return {
    type: DOC_TABLE,
    props: { [QUOTED]: quoted },
    children: Array.from({ length: size.rows }, () => ({
      type: DOC_TABLE_ROW,
      children: Array.from({ length: size.cols }, () => ({
        type: DOC_TABLE_CELL,
        children: [{ type: 'paragraph' }],
      })),
    })),
  };
}

/**
 * Makes the row under the pressed one, and puts the caret in it.
 *
 * The new row goes directly under the pressed row's own content and BEFORE
 * anything indented under it, which is why the pressed row is not handed to
 * `insertBlocks` with `'after'` — `getInsertionPos` puts it at the
 * container's end (`getBlockInfoFromPos.ts:580-582`), and a container holds its nested blocks
 * (`BlockContainer.ts:71`), so the new row would land below the whole subtree.
 * Referencing the first child with `'before'` is the same place the user
 * gets from pressing Enter.
 *
 * Blocks named in `lead` go in first, in the same place, and the row comes
 * after them: the Divider entry is a divider with the row under it (#124, A2).
 *
 * Everything made inherits the pressed row's quoting: the schema's default is
 * `quoted: false` (`document-schema-blocknote.ts:53`), and a row inserted
 * inside a quote has to stay in the quote, the way Enter's does.
 * @param editor - The editor to write to.
 * @param row - The block the menu was opened on.
 * @param lead - Blocks to place before the row, in order.
 * @returns The id of the row that was made.
 * @throws {Error} `Block with ID … not found`, from BlockNote's
 *   `insertBlocks`, when the pressed block is no longer in the document.
 */
export function insertRowForMenu(
  editor: HandleEditor,
  row: PressedBlock,
  lead: readonly BlockSpec[] = [],
): string {
  const quoted = row.props?.[QUOTED] === true;
  // A table's children are its rows, which hold no block to go before; the
  // row goes under the table, as under any block without children.
  const firstChild = row.type === DOC_TABLE ? undefined : row.children?.[0];
  const made = editor.insertBlocks(
    quotedAs([...lead, { type: 'paragraph' }], quoted) as never,
    firstChild?.id ?? row.id,
    firstChild === undefined ? 'after' : 'before',
  ) as { id: string }[];
  // `insertBlocks` hands back one block for every block it was given.
  const rowMade = made[made.length - 1]!;
  editor.setTextCursorPosition(rowMade.id, 'start');
  return rowMade.id;
}

/**
 * The insert-below submenu's pick, made under the pressed row (#113 A7).
 *
 * A block type is a new row turned into that type; a divider is a divider with
 * the new row under it (#124 A2); a table is the table with the new row under
 * it and the caret in its first cell (inner#1126 A1), so the user writes in
 * the table and has a line below it to carry on. Columns are two empty
 * columns with the new row under them and the caret in the first column
 * (inner#1314 design §5.3). A formula is the formula with
 * the new row under it, its box for the menu to open once it closes (inner#1423).
 * @param editor - The editor to write to.
 * @param row - The block the menu was opened on.
 * @param choice - The entry that was picked.
 * @returns The id of a formula block made, whose box opens next; none when
 *   the Space takes no add, which leaves the document as it was.
 * @throws {Error} `Block with ID … not found`, from BlockNote's
 *   `insertBlocks`, when the pressed block is no longer in the document.
 */
export function insertBelow(
  editor: HandleEditor,
  row: PressedBlock,
  choice: InsertChoice,
): string | undefined {
  if (!takesAdd(editor.prosemirrorState)) return undefined;
  if (choice === DIVIDER) {
    insertRowForMenu(editor, row, [{ type: DIVIDER }]);
  } else if (choice === COLUMNS) {
    const made = insertRowForMenu(editor, row, [emptyColumns()]);
    const group = editor.getPrevBlock(made) as { id: string } | undefined;
    if (group !== undefined) caretInFirstColumn(editor, group.id);
  } else if (choice === FORMULA) {
    // Like the divider and the table: the formula with a line under it to
    // carry on in.
    const made = insertRowForMenu(editor, row, [{ type: MATH_BLOCK }]);
    return (editor.getPrevBlock(made) as { id: string } | undefined)?.id;
  } else if (typeof choice === 'object') {
    const made = insertRowForMenu(editor, row, [emptyTable(choice.table, false)]);
    const table = editor.getPrevBlock(made) as { id: string } | undefined;
    if (table !== undefined) editor.setTextCursorPosition(table.id, 'start');
  } else {
    runBlockType(editor, choice, insertRowForMenu(editor, row), false);
  }
  return undefined;
}

/**
 * The insert-below submenu's media entries: the blocks the chosen files
 * become go under the pressed row, with the empty line the menu makes under
 * them and the caret in that line, in one insert that is an undo step of its
 * own — one undo takes both away (inner#1351 + inner#1390 design §5.9).
 * @param editor - The editor to write to.
 * @param row - The block the menu was opened on.
 * @param blocks - The pending media blocks.
 * @throws {Error} `Block with ID … not found`, from BlockNote's
 *   `insertBlocks`, when the pressed block is no longer in the document.
 */
export function insertMediaBelow(editor: HandleEditor, row: PressedBlock, blocks: readonly BlockSpec[]): void {
  editor.transact((tr) => {
    markOwnUndoStep(tr);
    insertRowForMenu(editor, row, blocks);
  });
}

/**
 * The plus menu's media entries: the blocks go above the empty line it was
 * opened on, quoted as that line, and the caret stays in it; the insert is an
 * undo step of its own.
 * @param editor - The editor to write to.
 * @param row - The empty paragraph the plus is on.
 * @param blocks - The pending media blocks.
 * @throws {Error} `Block with ID … not found`, from BlockNote, when the row is
 *   no longer in the document.
 */
export function insertMediaOnRow(editor: HandleEditor, row: PressedBlock, blocks: readonly BlockSpec[]): void {
  const quoted = row.props?.[QUOTED] === true;
  editor.transact((tr) => {
    markOwnUndoStep(tr);
    editor.insertBlocks(quotedAs(blocks, quoted) as never, row.id, 'before');
    editor.setTextCursorPosition(row.id, 'start');
  });
}

/**
 * Whether the handle shows the plus for this row (#1097, A1): a paragraph
 * with nothing in it. The same emptiness BlockNote's own add button reads
 * (`AddBlockButton.tsx`), held to paragraphs — an empty heading or list item
 * already carries a type the user chose.
 * @param row - The row, as the document holds it now.
 * @returns True for an empty paragraph; false for anything else or no row.
 */
export function isEmptyParagraph(row: PressedBlock | undefined): boolean {
  return (
    row?.type === 'paragraph' &&
    Array.isArray(row.content) &&
    row.content.length === 0
  );
}

/**
 * Puts the chosen block on the empty paragraph itself (#1097, A3/A4).
 *
 * A block type, and the formula, become the row's own type, so the row keeps
 * its id; the formula's box is the menu's to open once it closes. The divider goes above the row, which stays the empty paragraph under it — what
 * typing `---` at the start of a line leaves. The caret is set into the row
 * for a block type and the divider: the handle follows the pointer, so the
 * user's caret can be in any other row, and the menu closing only hands the
 * focus back.
 *
 * One transaction, so one undo takes it all back (A6).
 * @param editor - The editor to write to.
 * @param row - The empty paragraph the plus is on, read from the document now.
 * @param choice - The entry that was picked.
 * @returns The id of a formula block made, whose box opens next; none when
 *   the Space takes no add, which leaves the document as it was.
 * @throws {Error} `Block with ID … not found`, from BlockNote, when the row is
 *   no longer in the document.
 */
export function fillEmptyRow(
  editor: HandleEditor,
  row: PressedBlock,
  choice: InsertChoice,
): string | undefined {
  if (!takesAdd(editor.prosemirrorState)) return undefined;
  if (choice === FORMULA) {
    // `updateBlock` keeps the row's id and its quote.
    editor.updateBlock(row.id, { type: MATH_BLOCK } as never);
    return row.id;
  }
  editor.transact(() => {
    if (choice === COLUMNS) {
      editor.updateBlock(row.id, emptyColumns() as never);
      caretInFirstColumn(editor, row.id);
      return;
    }
    if (typeof choice === 'object') {
      // `updateBlock` keeps the row's id and merges its props, so the quote
      // stays on the table it becomes.
      editor.updateBlock(row.id, emptyTable(choice.table, row.props?.[QUOTED] === true) as never);
    } else if (choice === DIVIDER) {
      editor.insertBlocks(
        [{ type: DIVIDER, props: { [QUOTED]: row.props?.[QUOTED] === true } }] as never,
        row.id,
        'before',
      );
    } else {
      runBlockType(editor, choice, row.id, false);
    }
    editor.setTextCursorPosition(row.id, 'start');
  });
  return undefined;
}
