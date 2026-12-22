// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a column menu's "left" and "right" are sides of the screen. In
 * a table laid out right to left the column on the left is the next one in the
 * data and the one on the right the one before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { copyCommand, open as openBody, positionOf, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { layOutRightToLeft } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

/** What the library's hooks hand the handle: the editor and the cell under the pointer. */
const hovered = vi.hoisted(() => ({ editor: undefined as unknown, state: undefined as unknown }));

vi.mock('@blocknote/react', () => ({
  useBlockNoteEditor: () => hovered.editor,
  useExtension: () => ({ freezeHandles: () => undefined, unfreezeHandles: () => undefined }),
  useExtensionState: () => hovered.state,
}));

const { DocumentTableHandle } = await import('@web/spaces/document/DocumentTableHandle');

/** What the last copy wrote, by type. */
let copied: Record<string, string> = {};

beforeEach(() => {
  copied = copyCommand();
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: {
      read: async () => [
        { types: ['text/html', 'text/plain'], getType: async (type: string) => new Blob([copied[type] ?? ''], { type }) },
      ],
      write: async () => undefined,
    },
  });
});

afterEach(() => {
  cleanup();
  unmountAll();
  vi.unstubAllGlobals();
});

/**
 * Opens a 2 × 3 table with the pointer over a cell of its first row.
 * @param colIndex - The cell's column.
 * @returns The editor.
 */
function openOver(colIndex: number): Editor {
  const words = ['a1', 'b1', 'c1'];
  const { editor } = openBody([tableBlock({ rows: [{ cells: words }, { cells: ['a2', 'b2', 'c2'] }] })]);
  hovered.editor = editor;
  pointAt(editor, words[colIndex]!, colIndex);
  return editor;
}

/**
 * Puts the pointer over a cell of the first row.
 * @param editor - The editor.
 * @param words - The cell's words.
 * @param colIndex - Its column.
 */
function pointAt(editor: Editor, words: string, colIndex: number): void {
  // A cell holds a block container, that a paragraph, and that the words.
  const cellPos = positionOf(editor, words, 0) - 3;
  expect(editor.prosemirrorView!.state.doc.nodeAt(cellPos)?.type.name).toBe('docTableCell');
  hovered.state = { show: true, block: editor.document[0], rowIndex: 0, colIndex, cellPos };
}

/**
 * The table's words.
 * @param editor - The editor.
 * @returns One array per row, in the order the data holds them.
 */
function grid(editor: Editor): string[][] {
  const rows: string[][] = [];
  editor.prosemirrorView!.state.doc.descendants((node) => {
    if (node.type.name !== 'docTableRow') return true;
    const cells: string[] = [];
    node.forEach((cell) => cells.push(cell.textContent));
    rows.push(cells);
    return false;
  });
  return rows;
}

/** The column handle, over the hovered cell. */
const HANDLE = <DocumentTableHandle orientation='column' hideOtherElements={() => undefined} />;

/**
 * Opens the column menu and presses one of its rows.
 * @param row - The row.
 */
async function choose(row: string): Promise<void> {
  fireEvent.click(screen.getByTestId('doc-table-col-handle'));
  await act(async () => {
    fireEvent.click(screen.getByTestId(`doc-table-col-${row}`));
  });
}

describe.each([
  ['right to left', 'insertLeft', ['a1', 'b1', '', 'c1']],
  ['right to left', 'insertRight', ['a1', '', 'b1', 'c1']],
  ['left to right', 'insertLeft', ['a1', '', 'b1', 'c1']],
  ['left to right', 'insertRight', ['a1', 'b1', '', 'c1']],
] as const)('in a table laid out %s, %s', (direction, row, expected) => {
  it('opens an empty column on that side of the screen', async () => {
    if (direction === 'right to left') layOutRightToLeft();
    const editor = openOver(1);
    render(HANDLE);

    await choose(row);

    expect(grid(editor)[0]).toEqual(expected);
    expect(grid(editor)[1]).toEqual(expected.map((words) => words.replace('1', '2')));
  });
});

describe.each([
  ['right to left', 'pasteLeft', ['a1', 'b1', 'c1', 'c1']],
  ['right to left', 'pasteRight', ['a1', 'c1', 'b1', 'c1']],
  ['left to right', 'pasteLeft', ['a1', 'c1', 'b1', 'c1']],
  ['left to right', 'pasteRight', ['a1', 'b1', 'c1', 'c1']],
] as const)('in a table laid out %s, %s', (direction, row, expected) => {
  it('puts the copied column on that side of the screen', async () => {
    if (direction === 'right to left') layOutRightToLeft();
    const editor = openOver(2);
    const { rerender } = render(HANDLE);
    await choose('copy');
    await expect.poll(() => copied['text/html'] ?? '').toContain('c1');
    pointAt(editor, 'b1', 1);
    rerender(<DocumentTableHandle orientation='column' hideOtherElements={() => undefined} />);

    await choose(row);

    await expect.poll(() => grid(editor)[0]).toEqual(expected);
  });
});
