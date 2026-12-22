// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a column's width dragged in a table laid out right to left. The
 * first column stands at the right, so a column ends at its left edge: that is
 * the edge it is dragged by, and it grows as the edge goes left.
 */

import { act } from '@testing-library/react';
import { columnResizingPluginKey } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it } from 'vitest';

import { declarationsOf } from '@web/spaces/document/__tests__/index-css-rules';
import { open as openBody, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

type Page = 'ltr' | 'rtl';

/**
 * Opens a table of three columns, each stored and drawn 200 wide, from 0 to 600.
 * @param page - Which way it is laid out.
 * @returns The editor.
 */
function open(page: Page): Editor {
  if (page === 'rtl') layOutRightToLeft();
  let editor!: Editor;
  // A table's frame is drawn by React.
  act(() => {
    ({ editor } = openBody([
      tableBlock({ rows: [{ cells: ['a1', 'b1', 'c1'] }, { cells: ['a2', 'b2', 'c2'] }], columnWidths: [200, 200, 200] }),
    ]));
  });
  const view = editor.prosemirrorView!;
  view.dom.querySelectorAll('tr').forEach((row, down) => {
    [...row.children].forEach((cell, index) => {
      standAt(cell, [(page === 'ltr' ? index : 2 - index) * 200, down * 30, 200, 30]);
    });
  });
  // jsdom has no layout to find a place in.
  view.posAtCoords = ({ left, top }) => {
    const cell = [...view.dom.querySelectorAll('td')].find((td) => {
      const box = td.getBoundingClientRect();
      return left >= box.left && left < box.right && top >= box.top && top < box.bottom;
    });
    return cell === undefined ? null : { pos: view.posAtDOM(cell, 0), inside: -1 };
  };
  return editor;
}

/**
 * Sends a mouse event at a point of the second row.
 * @param editor - The editor.
 * @param type - Which one.
 * @param clientX - The pointer's x.
 */
function send(editor: Editor, type: string, clientX: number): void {
  const cells = [...editor.prosemirrorView!.dom.querySelectorAll('tr:last-child td')];
  const under = cells.find((cell) => clientX >= cell.getBoundingClientRect().left && clientX < cell.getBoundingClientRect().right);
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 40, buttons: type === 'mouseup' ? 0 : 1 });
  // The button held, which a drag ends without; jsdom leaves it out.
  Object.defineProperty(event, 'which', { value: 1 });
  (under ?? document.body).dispatchEvent(event);
}

/**
 * The words of the cell whose column's edge is armed to be dragged.
 * @param editor - The editor.
 * @returns Them, or null when none is.
 */
function armed(editor: Editor): string | null {
  const { state } = editor.prosemirrorView!;
  const at = columnResizingPluginKey.getState(state)!.activeHandle;
  return at < 0 ? null : state.doc.nodeAt(at)!.textContent;
}

/**
 * The widths stored for the columns.
 * @param editor - The editor.
 * @returns Them, by row.
 */
function stored(editor: Editor): unknown[][] {
  const rows: unknown[][] = [];
  editor.prosemirrorView!.state.doc.descendants((node) => {
    if (node.type.name !== 'docTableRow') return true;
    const widths: unknown[] = [];
    node.forEach((cell) => widths.push(...((cell.attrs['colwidth'] as number[] | null) ?? [null])));
    rows.push(widths);
    return false;
  });
  return rows;
}

describe('the column a point near a cell’s edge arms', () => {
  it.each([
    ['rtl', 'near the left edge of the first cell', 402, 'a2'],
    ['rtl', 'near the right edge of the second, the same line', 398, 'a2'],
    ['rtl', 'near the left edge of the last', 2, 'c2'],
    ['rtl', 'near the right edge of the first, where the table starts', 598, null],
    ['rtl', 'in the middle of a cell', 300, null],
    ['ltr', 'near the right edge of the first cell', 198, 'a2'],
    ['ltr', 'near the left edge of the second, the same line', 202, 'a2'],
    ['ltr', 'near the right edge of the last', 598, 'c2'],
    ['ltr', 'near the left edge of the first, where the table starts', 2, null],
  ] as const)('%s: %s', (page, _where, x, column) => {
    const editor = open(page);

    send(editor, 'mousemove', x);

    expect(armed(editor)).toBe(column);
  });
});

describe('the edge of a column dragged', () => {
  it.each([
    ['rtl', 'left', 'wider', 402, -40, 240],
    ['rtl', 'right', 'narrower', 402, 40, 160],
    ['rtl', 'right past its other edge', 'no narrower than the least', 402, 300, 35],
    ['ltr', 'right', 'wider', 198, 40, 240],
    ['ltr', 'left', 'narrower', 198, -40, 160],
    ['ltr', 'left past its other edge', 'no narrower than the least', 198, -300, 35],
  ] as const)('%s: %s makes the first column %s', (page, _way, _what, edge, by, width) => {
    const editor = open(page);
    send(editor, 'mousemove', edge);
    expect(armed(editor)).toBe('a2');

    send(editor, 'mousedown', edge);
    send(editor, 'mousemove', edge + by);
    const shown = [...editor.prosemirrorView!.dom.querySelectorAll<HTMLElement>('col')].map((col) => col.style.width);
    send(editor, 'mouseup', edge + by);

    expect(shown).toEqual([`${String(width)}px`, '200px', '200px']);
    expect(stored(editor)).toEqual([[width, 200, 200], [width, 200, 200]]);
  });
});

describe('the line drawn on the edge armed', () => {
  /**
   * Where the stylesheets put it, as CSS resolves them: the library's rule
   * (`right: -2px`), then ours. Of two sides both given to a box of a set
   * width, the one its line starts at wins.
   * @param page - Which way the table is laid out.
   * @returns The side of the cell it is placed from and how far in.
   */
  function place(page: Page): { from: string; by: string } {
    const sides: Record<string, string> = { left: 'auto', right: '-2px' };
    const [start, end] = page === 'ltr' ? ['left', 'right'] as const : ['right', 'left'] as const;
    for (const [property, side] of [['left', 'left'], ['right', 'right'], ['inset-inline-start', start], ['inset-inline-end', end]] as const) {
      for (const { selector, value } of declarationsOf('.column-resize-handle', property)) {
        if (page === 'rtl' || !selector.includes('rtl')) sides[side] = value;
      }
    }
    const from = sides[start] === 'auto' ? end : start;
    return { from, by: sides[from]! };
  }

  it.each([['rtl', 'left'], ['ltr', 'right']] as const)('%s: stands on the cell’s %s edge', (page, side) => {
    expect(place(page)).toEqual({ from: side, by: '-1px' });
  });
});
