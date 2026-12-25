// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: what a drag carries of a table scrolled sideways on a page laid
 * out right to left. The columns before the ones in view are out behind the
 * frame's right line, and those are left out of the preview; the ones past its
 * left line run on, as they do in the body.
 */

import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { blockPreviewContent, tableLinePreviewContent } from '@web/spaces/document/document-drag-preview';
import { open as openBody, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

/**
 * Opens a table in a frame from 100 to 400, wider than it, more to scroll on
 * both sides.
 * @param scrollLeft - How far the frame is scrolled.
 * @param edges - Each cell's left and right edge, by its words.
 * @returns The editor.
 */
function open(scrollLeft: number, edges: Record<string, readonly [left: number, right: number]>): Editor {
  layOutRightToLeft();
  let editor!: Editor;
  // A table's frame is drawn by React.
  act(() => {
    ({ editor } = openBody([
      tableBlock({
        rows: [
          { cells: ['a1', 'b1', 'c1', 'd1'] },
          { cells: [{ type: 'docTableCell', content: 'ab', props: { colspan: 2 } }, 'c2', 'd2'] },
        ],
      }),
    ]));
  });
  const body = editor.prosemirrorView!.dom;
  const viewport = body.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  viewport.scrollLeft = scrollLeft;
  standAt(viewport, [100, 0, 300, 60]);
  body.querySelectorAll('td').forEach((cell) => {
    const [left, right] = edges[cell.textContent!]!;
    standAt(cell, [left, 0, right - left, 30]);
  });
  body.querySelectorAll('[data-overflow-edge]').forEach((edge) => {
    edge.setAttribute('data-on', '');
  });
  return editor;
}

/** Scrolled 150 to the left: `a1` is out whole, `b1` cut by the frame's right line, `d1` out past its left one. */
const SCROLLED = {
  a1: [430, 550], b1: [290, 430], c1: [140, 290], d1: [-20, 100],
  ab: [290, 550], c2: [140, 290], d2: [-20, 100],
} as const;

/** Not scrolled: the first column at the frame's right line. */
const AT_REST = {
  a1: [280, 400], b1: [140, 280], c1: [-10, 140], d1: [-170, -10],
  ab: [140, 400], c2: [-10, 140], d2: [-170, -10],
} as const;

/**
 * The words of a preview's cells, row by row.
 * @param content - The preview.
 * @returns Them.
 */
function cellTexts(content: Element): string[][] {
  return [...content.querySelectorAll('tr')].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent!));
}

/**
 * The sides of a preview's frame shaded as having more.
 * @param content - The preview.
 * @returns Them.
 */
function shaded(content: Element): (string | null)[] {
  return [...content.querySelectorAll('[data-overflow-edge][data-on]')].map((edge) => edge.getAttribute('data-overflow-edge'));
}

/**
 * What a drag of the whole table shows.
 * @param editor - The editor.
 * @returns The preview.
 */
function wholeTable(editor: Editor): Element {
  const view = editor.prosemirrorView!;
  return blockPreviewContent(view, [view.dom.querySelector('[data-node-type="docTable"]')!.cloneNode(true) as Element]).content;
}

describe('the preview of a table scrolled sideways on a page laid out right to left', () => {
  it('leaves out the columns scrolled wholly out at the right, and keeps the ones past the left', () => {
    const preview = wholeTable(open(-150, SCROLLED));

    expect(cellTexts(preview)).toEqual([['b1', 'c1', 'd1'], ['ab', 'c2', 'd2']]);
    expect(preview.querySelectorAll('col')).toHaveLength(3);
    expect(preview.querySelector('tr:last-child td')!.getAttribute('colspan')).toBe('1');
  });

  it('leaves the same columns out of a dragged row', () => {
    const editor = open(-150, SCROLLED);
    const view = editor.prosemirrorView!;
    const cell = [...view.dom.querySelectorAll('td')].find((td) => td.textContent === 'c1')!;
    const at = view.state.doc.resolve(view.posAtDOM(cell, 0));
    let depth = at.depth;
    while (at.node(depth).type.name !== 'docTableCell') depth -= 1;

    expect(cellTexts(tableLinePreviewContent(view, at.before(depth), 'row')!.content)).toEqual([['b1', 'c1', 'd1']]);
  });

  it('keeps every column of one not scrolled, and says more only at the left', () => {
    const preview = wholeTable(open(0, AT_REST));

    expect(cellTexts(preview)).toEqual([['a1', 'b1', 'c1', 'd1'], ['ab', 'c2', 'd2']]);
    expect(shaded(preview)).toEqual(['left']);
  });
});
