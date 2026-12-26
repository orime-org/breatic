// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the Alignment menus say which side of the screen the words go
 * to, and store that side whatever the words are: `screen-left`, `center` or
 * `right`. A line that was never aligned stores `left` and stands at the side
 * its words start at, the right where they read right to left. The words of a
 * row, its icon and its tick go by the side the line stands at.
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
import { declarationsOf } from '@web/spaces/document/__tests__/index-css-rules';
import { ARABIC, layOutRightToLeft, textRuns } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(() => {
  cleanup();
  closeShared();
});

/** What pressing the row that names each side stores. */
const STORED = { Left: 'screen-left', Center: 'center', Right: 'right' } as const;

/** A side a row names. */
type Side = keyof typeof STORED;

/**
 * The alignment the line stores.
 * @param editor - The editor, holding that line alone.
 * @returns It.
 */
function storedAlignment(editor: HarnessEditor): unknown {
  let stored: unknown;
  editor.prosemirrorState.doc.descendants((node) => {
    if (node.isTextblock) stored = node.attrs['textAlignment'];
  });
  return stored;
}

/**
 * The side an alignment icon draws its lines at: lucide draws `start` at the
 * left, and `rtl:-scale-x-100` turns it over on a page that runs right to left.
 * @param holder - What holds the icon.
 * @returns It.
 */
function iconSide(holder: Element): Side {
  const icon = holder.querySelector('svg')!;
  if (icon.classList.contains('lucide-text-align-center')) return 'Center';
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
function rowCalled(menu: Menu, side: Side): HTMLElement {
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

    it.each([
      ['Left', 'right'],
      ['Center', 'left'],
      ['Right', 'left'],
    ] as const)('stores the side the row “%s” names, which its icon draws', async (side, before) => {
      const editor = await openOver(before);
      const row = rowCalled(menu, side);

      expect(iconSide(row)).toBe(side);
      await act(async () => {
        fireEvent.click(row);
      });

      expect(storedAlignment(editor)).toBe(STORED[side]);
    });

    it.each([
      ['left', direction === 'rtl' ? 'Right' : 'Left'],
      ['screen-left', 'Left'],
      ['center', 'Center'],
      ['right', 'Right'],
    ] as const)('marks the side the words are at, stored as `%s`', async (stored, side) => {
      await openOver(stored);

      expect((['Left', 'Center', 'Right'] as const).filter((name) => rowCalled(menu, name).hasAttribute(menu.on))).toEqual([side]);
      if (menu.opener !== undefined) expect(iconSide(screen.getByTestId(menu.opener))).toBe(side);
    });

    it('marks no row for a justified line', async () => {
      await openOver('justify');

      expect((['Left', 'Center', 'Right'] as const).filter((name) => rowCalled(menu, name).hasAttribute(menu.on))).toEqual([]);
    });
  });
});

describe('where the stylesheet puts a line', () => {
  /**
   * What `index.css` aligns the last line of a body with.
   * @param editor - The editor.
   * @returns The value of the last rule that reaches the line.
   */
  function painted(editor: HarnessEditor): string | undefined {
    const { dom } = editor.prosemirrorView!;
    dom.parentElement!.classList.add('doc-body');
    const line = [...dom.querySelectorAll('.bn-inline-content')].at(-1)!.closest('.bn-block-content')!;
    return declarationsOf('data-text-alignment', 'text-align').findLast((rule) => line.matches(rule.selector))?.value;
  }

  describe.each([
    ['in the body', (line: unknown) => line],
    ['in a table’s cell', (line: unknown) => tableBlock({ rows: [{ cells: [{ blocks: [line] }] }] })],
  ])('%s', (_where, around) => {
    // BlockNote paints `right` at the side the words end, as important, and knows no `screen-left`.
    it.each([['screen-left', 'left !important'], ['right', 'right !important']])('puts one stored `%s` at that side of the screen whatever its words', (stored, value) => {
      const editor = openSharedBody('');
      mountDocumentEditor(editor);
      act(() => {
        editor.replaceBlocks(editor.document, [around({ type: 'paragraph', content: ARABIC.lead, props: { textAlignment: stored } })] as never);
      });

      expect(painted(editor)).toBe(value);
    });

    it('leaves one never aligned to its words', () => {
      const editor = openSharedBody('');
      mountDocumentEditor(editor);
      act(() => {
        editor.replaceBlocks(editor.document, [around({ type: 'paragraph', content: ARABIC.lead })] as never);
      });

      expect(painted(editor)).toBeUndefined();
    });
  });
});
