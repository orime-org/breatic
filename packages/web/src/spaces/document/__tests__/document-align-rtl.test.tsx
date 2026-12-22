// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the Alignment menus say which side of the screen the words go
 * to. BlockNote stores `left` for the side a line starts at and paints it
 * there (`text-align: start`), so in a line that reads right to left the
 * stored `left` is painted at the right. The words of a row, its icon and its
 * tick go by what is painted.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { t } from '@breatic/shared';

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { DocumentBlockMenu } from '@web/spaces/document/DocumentBlockMenu';
import type { HandleEditor, PressedBlock } from '@web/spaces/document/document-handle-commands';
import { CellAttributeMenus } from '@web/spaces/document/document-table-menu-parts';
import { setTableTarget } from '@web/spaces/document/document-table-target';
import {
  closeShared,
  focusBody,
  hoverOpenSlot,
  mountDocumentEditor,
  openSharedBody,
  selectBlockText,
  waitForBar,
  type HarnessEditor,
} from '@web/spaces/document/__tests__/bubble-bar-harness';
import { ARABIC, layOutRightToLeft, textRuns } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(() => {
  cleanup();
  closeShared();
});

/** The side of a line a stored alignment is painted at (`@blocknote/core` `Block.css`, `[data-text-alignment]`). */
const PAINTED: Readonly<Record<string, 'start' | 'end'>> = { left: 'start', right: 'end' };

/**
 * The side of the screen the line's words are painted at.
 * @param editor - The editor, holding that line alone.
 * @param direction - Which way they read.
 * @returns It.
 */
function paintedSide(editor: HarnessEditor, direction: 'ltr' | 'rtl'): 'Left' | 'Right' {
  let stored = '';
  editor.prosemirrorState.doc.descendants((node) => {
    if (node.isTextblock) stored = node.attrs['textAlignment'] as string;
  });
  return (PAINTED[stored] === 'start') === (direction === 'ltr') ? 'Left' : 'Right';
}

/**
 * The side an alignment icon draws its lines at: lucide draws `start` at the
 * left, and `rtl:-scale-x-100` turns it over on a page that runs right to left.
 * @param holder - What holds the icon.
 * @returns It.
 */
function iconSide(holder: Element): 'Left' | 'Right' {
  const icon = holder.querySelector('svg')!;
  const atLeft = icon.classList.contains('lucide-text-align-start');
  expect(atLeft || icon.classList.contains('lucide-text-align-end')).toBe(true);
  const turned = icon.classList.contains('rtl:-scale-x-100') && icon.closest('[dir]')?.getAttribute('dir') === 'rtl';
  return atLeft === turned ? 'Right' : 'Left';
}

/** One menu: where the line it is opened over stands, how it is opened, and how its rows and its opener are found. */
interface Menu {
  readonly open: (editor: HarnessEditor) => Promise<void>;
  readonly around?: (line: unknown) => unknown;
  readonly rows: string;
  /** Left out where it draws one icon whatever the alignment. */
  readonly opener?: string;
  readonly on: string;
}

const BUBBLE: Menu = {
  open: async (editor) => {
    mountDocumentEditor(editor);
    focusBody(editor);
    selectBlockText(editor, (editor.document[0] as unknown as { content: { text: string }[] }).content[0]!.text);
    await waitForBar();
    await hoverOpenSlot('doc-bubble-align');
  },
  rows: 'doc-bubble-align-item-',
  opener: 'doc-bubble-align',
  on: 'data-active',
};

const HANDLE: Menu = {
  open: async (editor) => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger />
        <DropdownMenuContent>
          <DocumentBlockMenu editor={editor as unknown as HandleEditor} block={editor.document[0] as unknown as PressedBlock} close={() => undefined} />
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    fireEvent.click(screen.getByTestId('doc-block-row-align'));
  },
  rows: 'doc-block-align-',
  opener: 'doc-block-row-align',
  on: 'data-ticked',
};

const CELL: Menu = {
  around: (line) => tableBlock({ rows: [{ cells: [{ blocks: [line] }] }] }),
  open: async (editor) => {
    const view = editor.prosemirrorView!;
    let cell = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'docTableCell') cell = pos;
    });
    setTableTarget(view, cell);
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger />
        <DropdownMenuContent>
          <CellAttributeMenus editor={editor as unknown as HandleEditor} scope='cell' stem='doc-table-cell-' />
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    fireEvent.click(screen.getByTestId('doc-table-cell-align'));
  },
  rows: 'doc-table-cell-align-',
  on: 'data-ticked',
};

/**
 * The open menu's row whose words name a side of the screen.
 * @param menu - The menu.
 * @param side - The side.
 * @returns It.
 */
function rowCalled(menu: Menu, side: 'Left' | 'Right'): HTMLElement {
  const words = t(`spaces.document.commands.align${side}`);
  return screen.getAllByTestId(new RegExp(`^${menu.rows}(left|center|right)$`)).find((row) => row.textContent === words)!;
}

describe.each([['the bubble bar’s', BUBBLE], ['the block handle’s', HANDLE], ['a table cell’s', CELL]] as const)('%s alignment menu', (_whose, menu) => {
  describe.each([
    ['an Arabic line on an Arabic page', 'rtl', 'rtl', ARABIC.lead],
    ['an Arabic line on an English page', 'ltr', 'rtl', ARABIC.lead],
    ['an English line on an Arabic page', 'rtl', 'ltr', 'words'],
    ['an English line on an English page', 'ltr', 'ltr', 'words'],
  ] as const)('over %s', (_line, page, direction, words) => {
    /**
     * Opens the menu over the line, stored at one alignment.
     * @param stored - The alignment.
     * @returns The editor.
     */
    async function openOver(stored: string): Promise<HarnessEditor> {
      if (page === 'rtl') layOutRightToLeft();
      textRuns(direction);
      const editor = openSharedBody('');
      const line = { type: 'paragraph', content: words, props: { textAlignment: stored } };
      // A table's frame is drawn by React.
      act(() => {
        editor.replaceBlocks(editor.document, [menu.around?.(line) ?? line] as never);
      });
      await menu.open(editor);
      return editor;
    }

    it.each(['Left', 'Right'] as const)('puts the words at the side the row “%s” names, and draws them there', async (side) => {
      const editor = await openOver('center');
      const row = rowCalled(menu, side);

      expect(iconSide(row)).toBe(side);
      await act(async () => {
        fireEvent.click(row);
      });

      expect(paintedSide(editor, direction)).toBe(side);
    });

    it.each(['left', 'right'] as const)('marks the side the words are at, stored as `%s`', async (stored) => {
      const editor = await openOver(stored);
      const side = paintedSide(editor, direction);

      expect(rowCalled(menu, side).hasAttribute(menu.on)).toBe(true);
      expect(rowCalled(menu, side === 'Left' ? 'Right' : 'Left').hasAttribute(menu.on)).toBe(false);
      if (menu.opener !== undefined) expect(iconSide(screen.getByTestId(menu.opener))).toBe(side);
    });
  });
});
