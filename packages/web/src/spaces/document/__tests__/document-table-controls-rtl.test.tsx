// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the controls round a table on a page laid out right to left. The
 * row handle is centred on the table's right line and the table's own strip
 * stands out in the gutter right of the body; the cell button sits in the
 * top corner where its cell's own first line ends, clear of the words, and the
 * column handle steps aside from it.
 *
 * The real controllers are drawn over a table given boxes, and what is read is
 * where each control ends up on the page.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { BlockNoteContext } from '@blocknote/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { STRIP_SIZE, TABLE_STRIP_OUTSET } from '@web/spaces/document/document-strip-alignment';
import { COLUMN_HANDLE_WIDTH, HANDLE_THICKNESS } from '@web/spaces/document/document-table-control-place';
import { DocumentTableCellButton } from '@web/spaces/document/DocumentTableCellButton';
import { DocumentTableHandlesController } from '@web/spaces/document/DocumentTableHandlesController';
import { ARABIC, layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock, type CellInput } from '@web/spaces/document/__tests__/table-fixtures';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

beforeEach(() => {
  // How wide each control is drawn, which floating-ui places it by.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.querySelector('[data-testid="doc-table-row-handle"]') !== null) return HANDLE_THICKNESS;
    if (this.querySelector('[data-testid="doc-table-col-handle"]') !== null) return COLUMN_HANDLE_WIDTH;
    return this.querySelector('[data-testid="doc-block-table-handle"]') === null ? 0 : STRIP_SIZE;
  });
  // No box that clips has a border or a scrollbar taking from its width.
  for (const [inner, side] of [['clientWidth', 'width'], ['clientHeight', 'height']] as const) {
    vi.spyOn(Element.prototype, inner, 'get').mockImplementation(function (this: Element): number {
      return this === document.documentElement ? 1000 : this.getBoundingClientRect()[side];
    });
  }
});

afterEach(() => {
  cleanup();
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/** Where a one-row table of two cells is drawn, each as its left and right edge. */
interface Drawn {
  readonly a1: readonly [left: number, right: number];
  readonly b1: readonly [left: number, right: number];
}

/**
 * Opens a body from 200 to 800 holding a table, with the table's controls.
 * @param drawn - Where its cells are drawn.
 * @param second - What its second cell holds.
 * @returns The editor.
 */
function open(drawn: Drawn, second: CellInput = 'b1'): Editor {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  const viewport = document.createElement('div');
  const host = document.createElement('div');
  viewport.append(host);
  document.body.append(viewport);
  // A table's frame is drawn by React.
  act(() => {
    editor.mount(host);
    mounted.push(editor);
    editor.replaceBlocks(editor.document, [tableBlock({ rows: [{ cells: ['a1', second] }] })] as never);
  });
  const body = editor.prosemirrorView!.dom;
  const cells = [drawn.a1, drawn.b1];
  const left = Math.min(...cells.map(([edge]) => edge));
  const right = Math.max(...cells.map(([, edge]) => edge));
  standAt(viewport, [0, 0, 1000, 1000]);
  standAt(body.firstElementChild!, [200, 100, 600, 80]);
  standAt(body.querySelector('[data-node-type="docTable"]')!, [200, 100, 600, 80]);
  standAt(body.querySelector('[data-radix-scroll-area-viewport]')!, [200, 100, 600, 80]);
  for (const part of ['table', 'tbody', 'tr']) standAt(body.querySelector(part)!, [left, 100, right - left, 60]);
  body.querySelectorAll('td').forEach((cell, index) => {
    standAt(cell, [cells[index]![0], 100, cells[index]![1] - cells[index]![0], 60]);
  });
  render(
    <BlockNoteContext.Provider value={{ editor, setContentEditableProps: () => undefined } as never}>
      <DocumentTableHandlesController editor={editor as never} />
      <DocumentTableCellButton editor={editor as never} viewport={viewport} />
    </BlockNoteContext.Provider>,
  );
  return editor;
}

/**
 * Moves the pointer over a cell, or over the body beside the table.
 * @param editor - The editor.
 * @param over - The cell's words, or the pointer's x.
 */
async function point(editor: Editor, over: string | number): Promise<void> {
  const body = editor.prosemirrorView!.dom;
  const target = typeof over === 'number' ? body : [...body.querySelectorAll('td')].find((cell) => cell.textContent === over)!;
  await act(async () => {
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: typeof over === 'number' ? over : 0, clientY: 120 }));
  });
}

/**
 * Where a control's left edge is drawn: every sideways move on the way to it.
 * @param testId - The control.
 * @returns Its x.
 */
function leftOf(testId: string): number {
  let x = 0;
  for (let el: HTMLElement | null = screen.getByTestId(testId); el !== null; el = el.parentElement) {
    x += Number(/translate(?:X|3d)?\((-?[\d.]+)px/.exec(el.style.transform)?.[1] ?? 0);
  }
  return x;
}

/** A table as wide as its columns, at the start of the body: right on a page that runs right to left. */
const AT_THE_RIGHT: Drawn = { a1: [680, 800], b1: [560, 680] };
/** The same at the left, on a page that runs left to right. */
const AT_THE_LEFT: Drawn = { a1: [200, 320], b1: [320, 440] };

describe('the row handle', () => {
  it.each([
    ['at the start of the body', AT_THE_RIGHT],
    ['wider than its frame and scrolled, its first column partly out behind the frame’s right line', { a1: [700, 900], b1: [100, 700] }],
  ] as const)('is centred on the right line of a table %s', async (_where, drawn) => {
    layOutRightToLeft();
    await point(open(drawn), 'b1');

    expect(leftOf('doc-table-row-handle') + HANDLE_THICKNESS / 2).toBe(800);
  });

  it('is centred on its left line on a page that runs left to right', async () => {
    await point(open(AT_THE_LEFT), 'b1');

    expect(leftOf('doc-table-row-handle') + HANDLE_THICKNESS / 2).toBe(200);
  });
});

describe('the table’s own strip', () => {
  it('stands out in the gutter right of the body', async () => {
    layOutRightToLeft();
    await point(open(AT_THE_RIGHT), 'b1');

    expect(leftOf('doc-block-table-handle')).toBe(800 + TABLE_STRIP_OUTSET);
  });

  it('stands out in the gutter left of it on a page that runs left to right', async () => {
    await point(open(AT_THE_LEFT), 'b1');

    expect(leftOf('doc-block-table-handle') + STRIP_SIZE).toBe(200 - TABLE_STRIP_OUTSET);
  });

  it.each([
    ['in the gutter right of the body, on the way to it', 830, true],
    ['past where it stands', 870, false],
    ['in the room left of the table', 300, true],
    ['left of the body, where nothing of the table stands', 190, false],
  ] as const)('is up or not with the pointer %s', async (_where, x, up) => {
    layOutRightToLeft();
    await point(open(AT_THE_RIGHT), x);

    expect(screen.queryByTestId('doc-block-table-handle') !== null).toBe(up);
    expect(screen.queryByTestId('doc-table-row-handle')).toBeNull();
  });
});

describe('the cell button', () => {
  /** A cell holding a line for each of these words. */
  const lines = (...words: string[]): CellInput => ({ blocks: words.map((content) => ({ type: 'paragraph', content })) });
  const PICTURE: CellInput = { blocks: [{ type: 'image', props: { url: 'https://assets.example.invalid/a.png' } }] };

  it.each([
    ['Arabic words', ARABIC.b1, ARABIC.b1],
    ['nothing', '', ''],
    ['a picture and no line', PICTURE, ''],
    ['Arabic words over English ones', lines(ARABIC.b1, 'below'), `${ARABIC.b1}below`],
  ] as const)('sits in the left top corner of a cell holding %s in an Arabic table, clear of the line its column is widened by', async (_what, cell, words) => {
    layOutRightToLeft();
    await point(open(AT_THE_RIGHT, cell), words);

    expect(leftOf('doc-table-cell-button')).toBe(560 + 6);
  });

  it.each([
    ['a number', '12', '12'],
    ['English words', '35mm', '35mm'],
    ['English words over Arabic ones', lines('4K', ARABIC.b1), `4K${ARABIC.b1}`],
  ] as const)('sits in the right top corner of a cell holding %s in an Arabic table, clear of the words', async (_what, cell, words) => {
    layOutRightToLeft();
    await point(open(AT_THE_RIGHT, cell), words);

    expect(leftOf('doc-table-cell-button') + 20).toBe(680 - 6);
  });

  it.each([
    ['English words', 'b1', 'b1'],
    ['nothing', '', ''],
  ] as const)('sits in the right top corner of a cell holding %s on a page that runs left to right', async (_what, cell, words) => {
    await point(open(AT_THE_LEFT, cell), words);

    expect(leftOf('doc-table-cell-button') + 20).toBe(440 - 6);
  });

  it('sits in the left top corner of a cell holding Arabic words there', async () => {
    await point(open(AT_THE_LEFT, ARABIC.b1), ARABIC.b1);

    expect(leftOf('doc-table-cell-button')).toBe(320 + 6);
  });
});

describe('the column handle over a cell too narrow for it to stay in the middle', () => {
  it('steps aside from the button to the right', async () => {
    layOutRightToLeft();
    await point(open({ a1: [680, 800], b1: [620, 680] }, ARABIC.b1), ARABIC.b1);

    expect(leftOf('doc-table-col-handle') + COLUMN_HANDLE_WIDTH / 2).toBe(650 + 9);
  });

  it('steps aside to the left from the button at the right of a number in an Arabic table', async () => {
    layOutRightToLeft();
    await point(open({ a1: [680, 800], b1: [620, 680] }, '12'), '12');

    expect(leftOf('doc-table-col-handle') + COLUMN_HANDLE_WIDTH / 2).toBe(650 - 9);
  });

  it('steps aside to the right from the button at the left of Arabic words in an English table', async () => {
    await point(open({ a1: [200, 320], b1: [320, 380] }, ARABIC.b1), ARABIC.b1);

    expect(leftOf('doc-table-col-handle') + COLUMN_HANDLE_WIDTH / 2).toBe(350 + 9);
  });

  it('steps aside to the left on a page that runs left to right', async () => {
    await point(open({ a1: [200, 320], b1: [320, 380] }), 'b1');

    expect(leftOf('doc-table-col-handle') + COLUMN_HANDLE_WIDTH / 2).toBe(350 - 9);
  });
});
