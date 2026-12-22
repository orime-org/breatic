// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a column dragged in a table laid out right to left, where the
 * first column stands at the right: it lands at the gap under the pointer, and
 * the drop line is painted in that gap.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';

import { startTableDrag } from '@web/spaces/document/document-table-drag';
import { declarationsOf } from '@web/spaces/document/__tests__/index-css-rules';
import { open as openBody, positionOf, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

/** A table of three columns, 100 wide each from 0 to 300, and the gutter beside it. */
interface Opened {
  readonly editor: Editor;
  readonly gutter: HTMLElement;
}

/**
 * Opens it in a body scroller, painted by the body's own drop line rules.
 * @param from - The side the first column stands at.
 * @param frame - The part of the table its frame shows.
 * @returns The editor and the gutter.
 */
function open(from: 'left' | 'right', frame: readonly [left: number, right: number] = [0, 300]): Opened {
  if (from === 'right') layOutRightToLeft();
  // The table's frame is drawn by React.
  let editor!: Editor;
  act(() => {
    ({ editor } = openBody([tableBlock({ rows: [{ cells: ['a1', 'b1', 'c1'] }, { cells: ['a2', 'b2', 'c2'] }] })]));
  });
  const { dom } = editor.prosemirrorView!;
  dom.querySelectorAll('tr').forEach((row, down) => {
    [...row.children].forEach((cell, index) => {
      standAt(cell, [(from === 'left' ? index : 2 - index) * 100, down * 30, 100, 30]);
    });
  });
  standAt(dom.querySelector('table')!.closest('[data-radix-scroll-area-viewport]')!, [frame[0], 0, frame[1] - frame[0], 60]);
  const scroller = document.createElement('div');
  scroller.setAttribute('data-radix-scroll-area-viewport', '');
  const gutter = document.createElement('div');
  const paint = document.createElement('style');
  paint.textContent = declarationsOf('doc-table-drop-column', 'box-shadow')
    .map(({ selector, value }) => `${selector} { box-shadow: ${value.replace(/var\([^)]*\)/, 'red')}; }`)
    .join('\n');
  const host = [...document.body.children].find((child) => child.contains(dom))!;
  document.body.append(paint, scroller);
  scroller.append(host, gutter);
  return { editor, gutter };
}

/**
 * Drags the column of a cell over a point in the gutter below the table.
 * @param opened - The editor and the gutter.
 * @param cell - The words of a cell in the column.
 * @param x - The pointer's x.
 * @returns The drop.
 */
function dragTo({ editor, gutter }: Opened, cell: string, x: number): () => void {
  const view = editor.prosemirrorView!;
  const $words = view.state.doc.resolve(positionOf(editor, cell, 0));
  const depth = Array.from({ length: $words.depth }, (_, at) => $words.depth - at).find((at) => $words.node(at).type.name === 'docTableCell')!;
  expect(startTableDrag(view, 'column', $words.before(depth))).toBe(true);
  const fire = (type: string): void => {
    gutter.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10 }));
  };
  fire('dragover');
  return () => fire('drop');
}

/**
 * Where the drop line is painted across the table.
 * @param editor - The editor.
 * @returns The x of each edge it is painted on.
 */
function lineAt(editor: Editor): number[] {
  const painted = [...editor.prosemirrorView!.dom.querySelectorAll('td')].flatMap((cell) => {
    const shadow = getComputedStyle(cell).boxShadow;
    if (!shadow.includes('inset')) return [];
    const box = cell.getBoundingClientRect();
    return [/-2px/.test(shadow) ? box.right : box.left];
  });
  return [...new Set(painted)];
}

/**
 * The first row's words.
 * @param editor - The editor.
 * @returns Them, in the order the data holds them.
 */
function firstRow(editor: Editor): string[] {
  const words: string[] = [];
  editor.prosemirrorView!.state.doc.descendants((node) => {
    if (node.type.name !== 'docTableRow') return true;
    if (words.length === 0) node.forEach((cell) => words.push(cell.textContent));
    return false;
  });
  return words;
}

describe('a column dragged in a table laid out right to left', () => {
  it.each([
    ['the first past the last, at the left end', 'a1', 4, 0, ['b1', 'c1', 'a1']],
    ['the last before the first, at the right end', 'c1', 296, 300, ['c1', 'a1', 'b1']],
    ['the first between the other two', 'a1', 104, 100, ['b1', 'a1', 'c1']],
    ['the last between the other two', 'c1', 196, 200, ['a1', 'c1', 'b1']],
    ['the first, to a pointer out in the left gutter', 'a1', -200, 0, ['b1', 'c1', 'a1']],
  ] as const)('%s', (_where, cell, x, line, expected) => {
    const opened = open('right');

    const drop = dragTo(opened, cell, x);

    expect(lineAt(opened.editor)).toEqual([line]);
    drop();
    expect(firstRow(opened.editor)).toEqual(expected);
  });

  it('lands at the nearest edge its frame shows, the last column scrolled out at the left', () => {
    const opened = open('right', [40, 300]);

    const drop = dragTo(opened, 'a1', 0);

    expect(lineAt(opened.editor)).toEqual([100]);
    drop();
    expect(firstRow(opened.editor)).toEqual(['b1', 'a1', 'c1']);
  });
});

describe('a column dragged in a table laid out left to right', () => {
  it.each([
    ['the first past the last, at the right end', 'a1', 296, 300, ['b1', 'c1', 'a1']],
    ['the last before the first, at the left end', 'c1', 4, 0, ['c1', 'a1', 'b1']],
  ] as const)('%s', (_where, cell, x, line, expected) => {
    const opened = open('left');

    const drop = dragTo(opened, cell, x);

    expect(lineAt(opened.editor)).toEqual([line]);
    drop();
    expect(firstRow(opened.editor)).toEqual(expected);
  });
});
