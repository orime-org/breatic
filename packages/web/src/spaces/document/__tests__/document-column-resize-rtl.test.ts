// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: on a page laid out right to left the earlier of two columns is
 * the right-hand one, so the divider between them stands in the gap left of
 * it, and moving it left makes that column wider.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';

import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import {
  adoptDocumentEditor,
  getDocumentEditor,
  _resetDocumentEditorCacheForTests,
} from '@web/spaces/document/document-editor-cache';
import { columnsBlock, para } from '@web/spaces/document/__tests__/column-fixtures';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  muteToasts: vi.fn(),
  _unmuteToastsForTests: vi.fn(),
}));

afterEach(() => {
  clearAllDocSizes();
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  document.body.innerHTML = '';
});

/** How wide each of the three columns is, and the group's own left edge. */
const WIDTHS = [100, 300, 200];
const LEFT = 50;

/** Columns side by side, their divider and what the document says of them. */
interface Columns {
  readonly group: HTMLElement;
  readonly divider: HTMLElement;
  readonly widths: () => number[];
}

/**
 * Three columns of different widths, 72px apart, in an editable body.
 * @param from - The side the first stands at.
 * @returns Them.
 */
function open(from: 'left' | 'right'): Columns {
  if (from === 'right') layOutRightToLeft();
  const name = docName.documentSpace('p1', 'rtl');
  const doc = getDoc(name);
  const handle = getDocumentEditor(doc, name, {
    caretProvider: { awareness: new Awareness(doc) },
    readWho: () => ({ role: 'editor', viewerId: 'user-1' }),
    editable: true,
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  adoptDocumentEditor(handle, root);
  const { editor } = handle;
  editor.replaceBlocks(editor.document, [
    columnsBlock(...['a', 'b', 'c'].map((words, index) => ({ blocks: [para(words)], width: WIDTHS[index]! / 100 }))),
  ] as never);
  const group = root.querySelector<HTMLElement>('.doc-columns')!;
  const total = 100 + 300 + 200 + 2 * 72;
  standAt(group, [LEFT, 0, total, 20]);
  let along = 0;
  group.querySelectorAll('.doc-column').forEach((column, index) => {
    const width = WIDTHS[index]!;
    standAt(column, [LEFT + (from === 'left' ? along : total - along - width), 0, width, 20]);
    along += width + 72;
  });
  const widths = (): number[] =>
    (editor.document[0] as unknown as { children: { props: { width: number } }[] }).children.map((column) => column.props.width);
  return { group, divider: group.querySelector<HTMLElement>('.doc-column-divider')!, widths };
}

/**
 * Sends a pointer event.
 * @param to - Where it goes.
 * @param type - Which one.
 * @param clientX - The pointer's x.
 */
function send(to: HTMLElement, type: string, clientX: number): void {
  to.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true }));
}

/** The middle of each gap, from the group's left edge: the first gap, then the second. */
const MIDDLES = { left: [136, 508], right: [608, 236] } as const;

describe.each([['right', 'laid out right to left'], ['left', 'laid out left to right']] as const)('columns from the %s, %s', (from, _page) => {
  it.each([0, 1])('show the divider in the middle of gap %i when the pointer is there', (gap) => {
    const { group, divider } = open(from);
    const middle = MIDDLES[from][gap]!;

    send(group, 'pointermove', LEFT + middle + 12);

    expect(divider.dataset['shown']).toBe('');
    expect(divider.style.left).toBe(`${String(middle)}px`);
  });

  it('leave a point outside every gap to the blocks there', () => {
    const { group, divider } = open(from);

    // The middle of the widest column.
    send(group, 'pointermove', LEFT + (from === 'left' ? 322 : 422));

    expect(divider.dataset['shown']).toBeUndefined();
  });
});

describe('a divider dragged sideways', () => {
  it.each([
    ['right', 'left', 'wider', -40, [1.4, 2.6, 2]],
    ['right', 'right', 'thinner', 4, [0.96, 3.04, 2]],
    ['left', 'right', 'wider', 40, [1.4, 2.6, 2]],
    ['left', 'left', 'thinner', -4, [0.96, 3.04, 2]],
  ] as const)('with the first column at the %s: moved %s it makes that column %s', (from, _way, _what, dx, expected) => {
    const { group, divider, widths } = open(from);
    const middle = LEFT + MIDDLES[from][0];
    send(group, 'pointermove', middle);

    send(divider, 'pointerdown', middle);
    send(divider, 'pointermove', middle + dx);
    const shown = [...group.querySelectorAll<HTMLElement>('.doc-column')].map((column) => Number(column.style.flexGrow));
    send(divider, 'pointerup', middle + dx);

    expect(shown).toEqual(expected);
    expect(widths()).toEqual(expected);
  });
});
