// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the left and right arrows on a selection that reaches past an
 * end of the body follow the direction of the line its text end is in.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { EditorView } from '@tiptap/pm/view';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';

import { BodyEdgeSelection, bodyEdgePos } from '@web/spaces/document/document-body-edge-selection';
import { open as openBody, positionOf, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { ARABIC, layOutRightToLeft, textRuns } from '@web/spaces/document/__tests__/rtl-fixtures';

afterEach(unmountAll);

/** What the lines read, and the page they are on. */
type Place = 'Arabic words on an English page' | 'Arabic words on an Arabic page' | 'English words on an Arabic page';

/** A case in each place, with the key that points that way there. */
const BACK: readonly (readonly [Place, string])[] = [
  ['Arabic words on an English page', 'ArrowRight'],
  ['Arabic words on an Arabic page', 'ArrowRight'],
  ['English words on an Arabic page', 'ArrowLeft'],
];

/** The same for the other way. */
const ON: readonly (readonly [Place, string])[] = BACK.map(([place, key]) => [place, key === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft']);

/** An editor holding two lines, then a divider, and the lines' words. */
interface Opened {
  readonly editor: Editor;
  readonly view: EditorView;
  readonly first: string;
  readonly second: string;
}

/**
 * Opens two lines with a divider under them, or between them.
 * @param place - What the lines read, and the page they are on.
 * @param between - Whether the divider stands between them.
 * @returns The editor and the words.
 */
function open(place: Place, between = false): Opened {
  const arabic = place.startsWith('Arabic');
  if (place.endsWith('an Arabic page')) layOutRightToLeft();
  textRuns(arabic ? 'rtl' : 'ltr');
  const [first, second] = arabic ? [ARABIC.lead, ARABIC.below] : ['Above', 'Middle'];
  const [one, two, divider] = [{ type: 'paragraph', content: first }, { type: 'paragraph', content: second }, { type: 'divider' }];
  const { editor } = openBody(between ? [one, divider, two] : [one, two, divider]);
  return { editor, view: editor.prosemirrorView!, first, second };
}

/**
 * Presses an arrow through the body's key handlers.
 * @param view - The view.
 * @param key - The key.
 * @param shift - Whether Shift is held.
 * @returns Whether a handler took it.
 */
function press(view: EditorView, key: string, shift: boolean): boolean {
  const event = new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true });
  return view.someProp('handleKeyDown', (handler) => handler(view, event)) ?? false;
}

describe('Shift with a sideways arrow on a selection held past the end of the body', () => {
  it.each(BACK)('%s: %s takes the text end back over a character', (place, key) => {
    const { editor, view, second } = open(place);
    const head = positionOf(editor, second, 3);
    view.dispatch(view.state.tr.setSelection(BodyEdgeSelection.fromEdge(view.state.doc, 'end', head)));

    expect(press(view, key, true)).toBe(true);

    expect(view.state.selection).toBeInstanceOf(BodyEdgeSelection);
    expect([view.state.selection.anchor, view.state.selection.head]).toEqual([bodyEdgePos(view.state.doc, 'end'), head - 1]);
  });

  it.each(ON)('%s: %s takes the text end on into the next line', (place, key) => {
    const { editor, view, first, second } = open(place);
    view.dispatch(view.state.tr.setSelection(BodyEdgeSelection.fromEdge(view.state.doc, 'end', positionOf(editor, first, first.length))));

    expect(press(view, key, true)).toBe(true);

    expect(view.state.selection).toBeInstanceOf(BodyEdgeSelection);
    expect(view.state.selection.head).toBe(positionOf(editor, second, 0));
  });
});

describe('a sideways arrow alone on a selection held past the end of the body', () => {
  it.each([...BACK.map((one) => [...one, 'start'] as const), ...ON.map((one) => [...one, 'end'] as const)])(
    '%s: %s leaves a caret at the %s of what it holds',
    (place, key, side) => {
      const { editor, view, second } = open(place);
      const from = positionOf(editor, second, 2);
      view.dispatch(view.state.tr.setSelection(BodyEdgeSelection.create(view.state.doc, from, 'end')));

      expect(press(view, key, false)).toBe(true);

      const caret = side === 'start' ? from : positionOf(editor, second, second.length);
      expect(view.state.selection).toBeInstanceOf(TextSelection);
      expect([view.state.selection.anchor, view.state.selection.head]).toEqual([caret, caret]);
    },
  );
});

describe('Shift with a sideways arrow on a selected divider, which has no words of its own', () => {
  // The page's direction and its lines' are the same here: which of the two a
  // block without words follows is not told apart.
  it.each([['ArrowLeft', 'on into the line below'], ['ArrowRight', 'back into the line above']] as const)('on an Arabic page %s goes %s', (key, way) => {
    const { editor, view, first, second } = open('Arabic words on an Arabic page', true);
    let divider = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'divider') divider = pos;
    });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, divider)));

    expect(press(view, key, true)).toBe(true);

    const [above, below] = [positionOf(editor, first, first.length), positionOf(editor, second, 0)];
    expect([view.state.selection.anchor, view.state.selection.head]).toEqual(way.startsWith('on') ? [above, below] : [below, above]);
  });
});
