// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: on a page laid out right to left the gutter where the blocks'
 * strips stand is right of the body, a table's first column at its right line,
 * and the next column of a group left of the one before. Which block the side
 * menu stands for there, point by point.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { SideMenuExtension } from '@blocknote/core/extensions';

import { columnsBlock, para } from '@web/spaces/document/__tests__/column-fixtures';
import { open as openBody, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

/**
 * Opens a body on a page laid out right to left.
 * @param blocks - Its blocks.
 * @returns The editor.
 */
function open(blocks: unknown[]): Editor {
  layOutRightToLeft();
  let editor!: Editor;
  // A table's frame is drawn by React.
  act(() => {
    ({ editor } = openBody(blocks));
  });
  return editor;
}

/**
 * The elements a selector names in the body, in order.
 * @param editor - The editor.
 * @param selector - The selector.
 * @returns Them.
 */
function all(editor: Editor, selector: string): HTMLElement[] {
  return [...editor.prosemirrorView!.dom.querySelectorAll<HTMLElement>(selector)];
}

/**
 * The id of the block of some words.
 * @param editor - The editor.
 * @param words - The words.
 * @returns It.
 */
function idOf(editor: Editor, words: string): string {
  const row = all(editor, '.bn-block-content').find((content) => content.textContent === words)!;
  return row.closest('[data-id]')!.getAttribute('data-id')!;
}

/**
 * Moves the pointer, then has the side menu name a block, as its own listener
 * does on that move.
 * @param editor - The editor.
 * @param x - The pointer's x.
 * @param blockId - The block it names.
 * @returns The block the menu ends up standing for.
 */
function hover(editor: Editor, x: number, blockId: string): string | undefined {
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: 120 }));
  const sideMenu = editor.getExtension(SideMenuExtension)!;
  sideMenu.store.setState({ show: true, referencePos: new DOMRect(), blockId });
  return sideMenu.store.state?.blockId;
}

describe('the side menu at a table whose first column stands at the right', () => {
  /**
   * A table from 100 to 340, its first cell from 220 on.
   * @returns The editor and the ids.
   */
  function openTable(): { editor: Editor; table: string; a1: string; b1: string } {
    const editor = open([tableBlock({ rows: [{ cells: ['a1', 'b1'] }] })]);
    const [first, second] = all(editor, 'td');
    standAt(first!, [220, 100, 120, 40]);
    standAt(second!, [100, 100, 120, 40]);
    standAt(all(editor, 'tbody')[0]!, [100, 100, 240, 40]);
    standAt(all(editor, '[data-radix-scroll-area-viewport]')[0]!, [40, 90, 300, 60]);
    const table = all(editor, '[data-node-type="docTable"]')[0]!.getAttribute('data-id')!;
    return { editor, table, a1: idOf(editor, 'a1'), b1: idOf(editor, 'b1') };
  }

  it.each([
    ['in the first cell', 280, 'a1'],
    ['in the second cell, left of it', 160, 'b1'],
    ['in the gutter right of the table, where the first column’s strips stand', 378, 'a1'],
    ['further out in that gutter, where the table’s strip stands', 390, 'table'],
    ['left of the table, where nothing of it stands', 90, 'table'],
  ] as const)('%s', (_where, x, expected) => {
    const opened = openTable();

    expect(hover(opened.editor, x, opened.table)).toBe(opened[expected]);
  });

  it('hands the gutter to the first column in view, the first scrolled out behind the frame’s right line', () => {
    const { editor, table, b1 } = openTable();
    const [first, second] = all(editor, 'td');
    standAt(first!, [370, 100, 120, 40]);
    standAt(second!, [250, 100, 120, 40]);
    standAt(all(editor, 'tbody')[0]!, [250, 100, 240, 40]);

    expect(hover(editor, 375, table)).toBe(b1);
    expect(hover(editor, 390, table)).toBe(table);
  });
});

/** Two columns, the first from 372 to 672 and the second, left of it, from 0 to 300. */
const PLACES = [[372, 100, 300, 40], [0, 100, 300, 40]] as const;

describe('the side menu at two columns, the first standing at the right', () => {
  it.each([
    ['in the gap’s right half, next to the first', 352, 'alpha'],
    ['in the gap’s left half, next to the second, where its strip stands', 322, 'beta'],
    ['out in the gutter right of the first', 690, 'alpha'],
    ['in the room left of the second', -10, 'beta'],
  ] as const)('%s', (_where, x, expected) => {
    const editor = open([columnsBlock(['alpha'], ['beta'])]);
    all(editor, '.doc-column').forEach((column, index) => {
      standAt(column, PLACES[index]!);
    });
    const other = expected === 'alpha' ? 'beta' : 'alpha';

    expect(hover(editor, x, idOf(editor, other))).toBe(idOf(editor, expected));
  });

  /**
   * The same, a table in the second column, flush with its right edge.
   * @returns The editor, the table's id and the element the columns stand in.
   */
  function openWithTable(): { editor: Editor; table: string; row: HTMLElement } {
    const editor = open([columnsBlock({ blocks: [para('alpha')] }, { blocks: [tableBlock({ rows: [{ cells: ['a1', 'b1'] }] })] })]);
    all(editor, '.doc-column').forEach((column, index) => {
      standAt(column, PLACES[index]!);
    });
    const table = all(editor, '[data-node-type="docTable"]')[0]!;
    standAt(table, [0, 100, 300, 40]);
    standAt(all(editor, 'tbody')[0]!, [60, 100, 240, 40]);
    standAt(all(editor, '[data-radix-scroll-area-viewport]')[0]!, [0, 90, 300, 60]);
    const [first, second] = all(editor, 'td');
    standAt(first!, [180, 100, 120, 40]);
    standAt(second!, [60, 100, 120, 40]);
    return { editor, table: table.getAttribute('data-id')!, row: all(editor, '.doc-columns-row')[0]! };
  }

  it('stands for the table left of the gap in its right half, where the table’s own strip stands', () => {
    const { editor, table } = openWithTable();

    expect(hover(editor, 352, idOf(editor, 'alpha'))).toBe(table);
  });

  it.each([['in the gap’s left half', 322], ['in the cell', 260]] as const)('stands for the first cell’s block %s', (_where, x) => {
    const { editor } = openWithTable();

    expect(hover(editor, x, idOf(editor, 'alpha'))).toBe(idOf(editor, 'a1'));
  });

  it('comes up for the table in the gap’s right half, where the library finds no block', () => {
    const { editor, table, row } = openWithTable();
    const sideMenu = editor.getExtension(SideMenuExtension)!;
    row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 352, clientY: 120 }));

    sideMenu.store.setState({ show: false, referencePos: new DOMRect(), blockId: table });

    expect(sideMenu.store.state?.show).toBe(true);
    expect(sideMenu.store.state?.blockId).toBe(table);
  });
});
