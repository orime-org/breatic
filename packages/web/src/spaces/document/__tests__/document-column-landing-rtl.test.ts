// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: on a page laid out right to left the first column stands at the
 * right, so a block dropped on the right side of another goes before it and on
 * the left side after it. The drop line stands on the side pointed at.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { dropRowBeside } from '@web/spaces/document/document-column-drop';
import { columnDropHook, forgetSideDrop, takeSideDrop } from '@web/spaces/document/document-column-landing';
import { columnsBlock, para, shapeOf } from '@web/spaces/document/__tests__/column-fixtures';
import { open, positionOf, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';

afterEach(() => {
  forgetSideDrop();
  unmountAll();
});

/** What the next hook answers: a line between rows, not beside one. */
const BETWEEN = { pos: 0, orientation: 'block-horizontal' };

/**
 * The block holding some words.
 * @param editor - The editor.
 * @param words - The words.
 * @returns Its id and its own content element.
 */
function rowOf(editor: Editor, words: string): { id: string; content: HTMLElement } {
  const content = [...editor.prosemirrorView!.dom.querySelectorAll<HTMLElement>('.bn-block-content')].find((el) => el.textContent === words)!;
  return { id: content.closest('.bn-block-outer')!.getAttribute('data-id')!, content };
}

/**
 * Drags a block over a point beside another, lets go there, and moves it the
 * way the body's drop does.
 * @param editor - The editor.
 * @param dragged - The dragged block's words.
 * @param target - The words of the block level with the pointer.
 * @param x - The pointer's x.
 * @param fromMargin - Whether the pointer is out in the page's margin, its event re-sent held to the body's box.
 * @returns Where the line stood.
 */
function dropAt(editor: Editor, dragged: string, target: string, x: number, fromMargin = false): string {
  const view = editor.prosemirrorView!;
  const id = rowOf(editor, dragged).id;
  view.posAtCoords = () => ({ pos: positionOf(editor, target, 0), inside: -1 });
  Object.defineProperty(view.dom, 'clientWidth', { configurable: true, value: 768 });
  standAt(view.dom, [0, 0, 768, 400]);
  const hook = columnDropHook(() => BETWEEN as never, () => id);
  const event = Object.assign(new MouseEvent('dragover', { clientX: x, clientY: 100 }), fromMargin ? { synthetic: true } : {});
  const line = hook({ view, event } as never) as unknown as { orientation: string };
  const beside = takeSideDrop(id);
  if (beside !== undefined) dropRowBeside(editor as never, id, beside.targetId, beside.side);
  return line.orientation;
}

/**
 * Two lines in a body that runs from 100 to 700, the first drawn only from
 * 400 on, against the right edge its line starts at.
 * @returns The editor.
 */
function twoLines(): Editor {
  layOutRightToLeft();
  const { editor } = open([para('a'), para('b')]);
  standAt(editor.prosemirrorView!.dom.querySelector('.bn-block-group')!, [100, 0, 600, 400]);
  standAt(rowOf(editor, 'a').content, [400, 90, 300, 20]);
  return editor;
}

/**
 * Two columns side by side, the first at the right, and a line under them.
 * @returns The editor.
 */
function twoColumns(): Editor {
  layOutRightToLeft();
  const { editor } = open([columnsBlock(['a'], ['b']), para('c')]);
  const { dom } = editor.prosemirrorView!;
  standAt(dom.querySelector('.bn-block-group')!, [0, 0, 672, 400]);
  dom.querySelectorAll('.doc-column').forEach((column, index) => {
    standAt(column, [index === 0 ? 372 : 0, 80, 300, 40]);
  });
  standAt(rowOf(editor, 'a').content, [372, 90, 300, 20]);
  standAt(rowOf(editor, 'b').content, [0, 90, 300, 20]);
  return editor;
}

describe('a block dropped beside a line on a page laid out right to left', () => {
  it.each([
    ['on its right side', 690, 'block-vertical-right', ['[b|a]']],
    ['on its left side', 410, 'block-vertical-left', ['[a|b]']],
    ['in the room left of it, across to the body’s far edge', 150, 'block-vertical-left', ['[a|b]']],
  ] as const)('%s', (_where, x, line, shape) => {
    const editor = twoLines();

    expect(dropAt(editor, 'b', 'a', x)).toBe(line);
    expect(shapeOf(editor.document as never)).toEqual(shape);
  });

  it('goes beside nothing right of the body, where the block handle stands', () => {
    const editor = twoLines();

    expect(dropAt(editor, 'b', 'a', 720)).toBe('block-horizontal');
    expect(shapeOf(editor.document as never)).toEqual(['a', 'b']);
  });

  it('goes beside nothing from the right margin, and after the line from the left one', () => {
    const fromRight = twoLines();
    expect(dropAt(fromRight, 'b', 'a', 700, true)).toBe('block-horizontal');
    expect(shapeOf(fromRight.document as never)).toEqual(['a', 'b']);

    const fromLeft = twoLines();
    expect(dropAt(fromLeft, 'b', 'a', 100, true)).toBe('block-vertical-left');
    expect(shapeOf(fromLeft.document as never)).toEqual(['[a|b]']);
  });
});

describe('a block dropped beside a column on a page laid out right to left', () => {
  it.each([
    ['right of the first column', 'a', 665, 'block-vertical-right', ['[c|a|b]']],
    ['left of the first column', 'a', 380, 'block-vertical-left', ['[a|c|b]']],
    ['right of the second column', 'b', 290, 'block-vertical-right', ['[a|c|b]']],
    ['left of the second column', 'b', 5, 'block-vertical-left', ['[a|b|c]']],
  ] as const)('%s', (_where, target, x, line, shape) => {
    const editor = twoColumns();

    expect(dropAt(editor, 'c', target, x)).toBe(line);
    expect(shapeOf(editor.document as never)).toEqual(shape);
  });

  it('changes places with the column beyond, and shows no line where it already stands', () => {
    const staying = twoColumns();
    expect(dropAt(staying, 'a', 'b', 290)).toBe('block-horizontal');
    expect(shapeOf(staying.document as never)).toEqual(['[a|b]', 'c']);

    const moving = twoColumns();
    expect(dropAt(moving, 'a', 'b', 5)).toBe('block-vertical-left');
    expect(shapeOf(moving.document as never)).toEqual(['[b|a]', 'c']);
  });
});

describe('the same drop on a page laid out left to right', () => {
  it.each([
    [690, 'block-vertical-right', ['[a|b]']],
    [410, 'block-vertical-left', ['[b|a]']],
  ] as const)('at %i', (x, line, shape) => {
    const { editor } = open([para('a'), para('b')]);
    standAt(editor.prosemirrorView!.dom.querySelector('.bn-block-group')!, [400, 0, 300, 400]);
    standAt(rowOf(editor, 'a').content, [400, 90, 300, 20]);

    expect(dropAt(editor, 'b', 'a', x)).toBe(line);
    expect(shapeOf(editor.document as never)).toEqual(shape);
  });
});
