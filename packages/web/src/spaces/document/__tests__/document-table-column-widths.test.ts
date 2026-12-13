// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1126 A12: dragging a column's edge changes that column only. Before
 * the drag, every column without a stored width takes the width it is drawn
 * at, so the dragged column grows the table rather than taking room from the
 * columns the browser was sizing.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { Node as PMNode } from '@tiptap/pm/model';
import { columnResizingPluginKey } from '@tiptap/pm/tables';

import { documentBodyFragment } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { holdColumnWidths } from '@web/spaces/document/document-table-column-widths';
import { insertRow } from '@web/spaces/document/document-table-run';
import { tableBlock, type TableInput } from '@web/spaces/document/__tests__/table-fixtures';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  for (const editor of mounted.splice(0)) editor.unmount();
  document.body.innerHTML = '';
});

/**
 * Opens an editor holding one table.
 * @param rows - The table's rows.
 * @param columnWidths - The widths stored for its columns, if any.
 * @returns The editor.
 */
function open(rows: TableInput['rows'], columnWidths?: (number | undefined)[]): Editor {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  const host = document.createElement('div');
  document.body.appendChild(host);
  editor.mount(host);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, [tableBlock({ rows, columnWidths })] as never);
  return editor;
}

/**
 * Where the table node starts.
 * @param doc - The document.
 * @returns Its position.
 */
function tableOf(doc: PMNode): number {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === 'docTable') at = pos;
    return at < 0;
  });
  return at;
}

/**
 * Every cell's stored width, row by row.
 * @param doc - The document.
 * @returns The widths.
 */
function widths(doc: PMNode): unknown[][] {
  const out: unknown[][] = [];
  doc.nodeAt(tableOf(doc))!.forEach((row) => {
    const cells: unknown[] = [];
    row.forEach((cell) => cells.push(cell.attrs['colwidth']));
    out.push(cells);
  });
  return out;
}

describe('holding a table\'s column widths before a column is dragged (A12)', () => {
  it('gives every column the width it is drawn at', () => {
    const editor = open([{ cells: ['a1', 'b1', 'c1'] }, { cells: ['a2', 'b2', 'c2'] }]);
    const state = editor.prosemirrorState;
    const tr = holdColumnWidths(state.tr, tableOf(state.doc), [120, 407, 120]);

    expect(widths(tr.doc)).toEqual([
      [[120], [407], [120]],
      [[120], [407], [120]],
    ]);
  });

  it('keeps a width already stored', () => {
    const editor = open([{ cells: ['a1', 'b1'] }, { cells: ['a2', 'b2'] }], [undefined, 300]);
    const state = editor.prosemirrorState;
    const tr = holdColumnWidths(state.tr, tableOf(state.doc), [140, 290]);

    expect(widths(tr.doc)).toEqual([
      [[140], [300]],
      [[140], [300]],
    ]);
  });

  it('gives a cell spanning two columns the width of each', () => {
    const editor = open([
      { cells: [{ type: 'docTableCell', content: 'ab', props: { colspan: 2 } }] },
      { cells: ['a2', 'b2'] },
    ]);
    const state = editor.prosemirrorState;
    const tr = holdColumnWidths(state.tr, tableOf(state.doc), [150, 200]);

    expect(widths(tr.doc)).toEqual([[[150, 200]], [[150], [200]]]);
  });

  it('changes nothing when every column already has its width', () => {
    const editor = open([{ cells: ['a'] }], [100]);
    const state = editor.prosemirrorState;

    expect(holdColumnWidths(state.tr, tableOf(state.doc), [100]).docChanged).toBe(false);
  });
});

describe('a row added to a table with set column widths', () => {
  it('takes the width of each column', () => {
    const editor = open([{ cells: ['a1', 'b1'] }, { cells: ['a2', 'b2'] }], [140, 300]);

    insertRow(editor as never, tableOf(editor.prosemirrorState.doc) + 2, 'below');

    expect(widths(editor.prosemirrorState.doc)).toEqual([
      [[140], [300]],
      [[140], [300]],
      [[140], [300]],
    ]);
  });
});

// inner#2291 design 7.2: a column edge drag begun while the user may edit, released after the right to edit was lost,
// writes nothing and ends the drag.
describe('a column edge drag released after the right to edit is lost', () => {
  /**
   * Where a cell holding some text starts.
   * @param editor - The editor.
   * @param text - Its words.
   * @returns The position before the cell.
   */
  function cellOf(editor: Editor, text: string): number {
    let at = -1;
    editor.prosemirrorState.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === 'docTableCell' && node.textContent === text) at = pos;
      return at < 0;
    });
    return at;
  }

  it('control: sets the column\'s width when released while the user may edit', () => {
    const editor = open([{ cells: ['a1', 'b1'] }, { cells: ['a2', 'b2'] }]);
    const view = editor.prosemirrorView!;
    view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setHandle: cellOf(editor, 'a1') }));
    view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
    const before = widths(view.state.doc);

    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300 }));

    expect(widths(view.state.doc)).not.toEqual(before);
    expect(columnResizingPluginKey.getState(view.state)?.dragging).toBeFalsy();
  });

  it('writes nothing and ends the drag', () => {
    const editor = open([{ cells: ['a1', 'b1'] }, { cells: ['a2', 'b2'] }]);
    const view = editor.prosemirrorView!;
    view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setHandle: cellOf(editor, 'a1') }));
    view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
    expect(columnResizingPluginKey.getState(view.state)?.dragging).toBeTruthy();
    const before = widths(view.state.doc);
    // The right to edit is lost mid-drag; the page's guard makes the body read-only.
    editor.isEditable = false;
    expect(view.editable).toBe(false);

    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300 }));

    expect(widths(view.state.doc)).toEqual(before);
    expect(columnResizingPluginKey.getState(view.state)?.dragging).toBeFalsy();
  });
});
