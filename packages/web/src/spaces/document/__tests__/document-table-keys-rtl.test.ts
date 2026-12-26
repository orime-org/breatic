// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the left and right arrows in and around a table follow the
 * direction of the line the caret is in, not the page's: right goes back in a
 * line that reads right to left, and left goes on.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { CellSelection } from '@tiptap/pm/tables';

import { open as openBody, positionOf, select, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { ARABIC, answerLineEnds, layOutRightToLeft, textRuns } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

/** The words of each cell and line, in English. */
const ENGLISH = { lead: 'lead', below: 'below', a1: 'a1', b1: 'b1', a2: 'a2', b2: 'b2' } as const;

/** A cell or a line these cases name. */
type Name = keyof typeof ENGLISH;

/** What the lines read, and the page they are on. */
type Place = 'Arabic words on an English page' | 'Arabic words on an Arabic page' | 'English words on an Arabic page';

/** The two places whose lines read right to left. */
const RIGHT_TO_LEFT: readonly Place[] = ['Arabic words on an English page', 'Arabic words on an Arabic page'];

/** An editor and the words its cells and lines hold. */
interface Opened {
  readonly editor: Editor;
  readonly words: Readonly<Record<Name, string>>;
}

/**
 * Opens a 2 × 2 table.
 * @param place - What its lines read, and the page they are on.
 * @param lines - Whether a line stands above and below it; none of them when left out.
 * @returns The editor and its words.
 */
function open(place: Place, lines = false): Opened {
  const arabic = place.startsWith('Arabic');
  if (place.endsWith('an Arabic page')) layOutRightToLeft();
  textRuns(arabic ? 'rtl' : 'ltr');
  const words = arabic ? ARABIC : ENGLISH;
  const table = tableBlock({ rows: [{ cells: [words.a1, words.b1] }, { cells: [words.a2, words.b2] }] });
  const { editor } = openBody(
    lines ? [{ type: 'paragraph', content: words.lead }, table, { type: 'paragraph', content: words.below }] : [table],
  );
  answerLineEnds(editor.prosemirrorView!, arabic ? 'rtl' : 'ltr');
  return { editor, words };
}

/**
 * Where a cell's or a line's words start or end.
 * @param opened - The editor and its words.
 * @param name - The cell or line.
 * @param end - Which end.
 * @returns The position.
 */
function at({ editor, words }: Opened, name: Name, end: 'start' | 'end'): number {
  return positionOf(editor, words[name], end === 'start' ? 0 : words[name].length);
}

/**
 * Presses a key through the body's key handlers.
 * @param editor - The editor.
 * @param key - The key.
 * @param held - The modifiers held.
 * @returns Whether a handler took it.
 */
function press(editor: Editor, key: string, held: KeyboardEventInit = {}): boolean {
  const view = editor.prosemirrorView!;
  const event = new KeyboardEvent('keydown', { key, ...held, bubbles: true, cancelable: true });
  return view.someProp('handleKeyDown', (handler) => handler(view, event)) ?? false;
}

/**
 * Both ends of the selection.
 * @param editor - The editor.
 * @returns Its anchor and its head.
 */
function ends(editor: Editor): [number, number] {
  const { anchor, head } = editor.prosemirrorView!.state.selection;
  return [anchor, head];
}

/**
 * The types of the top-level blocks.
 * @param editor - The editor.
 * @returns Them, in order.
 */
function blockTypes(editor: Editor): string[] {
  return (editor.document as unknown as { type: string }[]).map((block) => block.type);
}

describe('an arrow over words selected in a cell', () => {
  it.each([
    ...RIGHT_TO_LEFT.flatMap((place) => [[place, 'ArrowRight', 'start'], [place, 'ArrowLeft', 'end']] as const),
    ['English words on an Arabic page', 'ArrowLeft', 'start'],
    ['English words on an Arabic page', 'ArrowRight', 'end'],
  ] as const)('%s: %s leaves a caret at the %s of them', (place, key, end) => {
    const opened = open(place);
    const { editor } = opened;
    select(editor, at(opened, 'b1', 'start'), at(opened, 'b1', 'end'));

    expect(press(editor, key)).toBe(true);

    const caret = at(opened, 'b1', end);
    expect(ends(editor)).toEqual([caret, caret]);
  });
});

describe('an arrow out of a table the body starts and ends with', () => {
  it.each([
    ...RIGHT_TO_LEFT.flatMap((place) => [
      [place, 'ArrowRight', 'a1', 'start', ['paragraph', 'docTable']],
      [place, 'ArrowLeft', 'b2', 'end', ['docTable', 'paragraph']],
    ] as const),
    ['English words on an Arabic page', 'ArrowLeft', 'a1', 'start', ['paragraph', 'docTable']],
    ['English words on an Arabic page', 'ArrowRight', 'b2', 'end', ['docTable', 'paragraph']],
  ] as const)('%s: %s in %s, at its %s, opens a line past it', (place, key, cell, end, types) => {
    const opened = open(place);
    const { editor } = opened;
    select(editor, at(opened, cell, end));

    expect(press(editor, key)).toBe(true);

    expect(blockTypes(editor)).toEqual(types);
    expect(editor.prosemirrorView!.state.selection.$head.parent.type.name).toBe('paragraph');
    expect(editor.prosemirrorView!.state.selection.$head.parent.textContent).toBe('');
  });

  it.each(RIGHT_TO_LEFT.flatMap((place) => [
    [place, 'ArrowLeft', 'a1', 'start'],
    [place, 'ArrowRight', 'b2', 'end'],
  ] as const))('%s: %s in %s, at its %s, points into the words and opens nothing', (place, key, cell, end) => {
    const opened = open(place);
    const { editor } = opened;
    select(editor, at(opened, cell, end));

    press(editor, key);

    expect(blockTypes(editor)).toEqual(['docTable']);
  });
});

describe('an arrow from one cell to the next', () => {
  // The table plugin's own arrow (`prosemirror-tables` `arrow`) takes left for back.
  it.each([
    ...RIGHT_TO_LEFT.flatMap((place) => [
      [place, 'ArrowLeft', 'a1', 'end', 'b1', 'start'],
      [place, 'ArrowRight', 'b1', 'start', 'a1', 'end'],
    ] as const),
    ['English words on an Arabic page', 'ArrowRight', 'a1', 'end', 'b1', 'start'],
    ['English words on an Arabic page', 'ArrowLeft', 'b1', 'start', 'a1', 'end'],
  ] as const)('%s: %s in %s, at its %s, goes to %s, at its %s', (place, key, from, fromEnd, to, toEnd) => {
    const opened = open(place);
    const { editor } = opened;
    select(editor, at(opened, from, fromEnd));

    expect(press(editor, key)).toBe(true);

    const caret = at(opened, to, toEnd);
    expect(ends(editor)).toEqual([caret, caret]);
  });

  it.each([
    ...RIGHT_TO_LEFT.flatMap((place) => [[place, 'ArrowLeft', 'a1', 'end'], [place, 'ArrowRight', 'b1', 'start']] as const),
    ['English words on an Arabic page', 'ArrowRight', 'a1', 'end'],
    ['English words on an Arabic page', 'ArrowLeft', 'b1', 'start'],
  ] as const)('%s: Shift with %s in %s, at its %s, selects both cells', (place, key, from, end) => {
    const opened = open(place);
    const { editor, words } = opened;
    select(editor, at(opened, from, end));

    expect(press(editor, key, { shiftKey: true })).toBe(true);

    const { selection } = editor.prosemirrorView!.state;
    expect(selection).toBeInstanceOf(CellSelection);
    const cells: string[] = [];
    (selection as CellSelection).forEachCell((cell) => cells.push(cell.textContent));
    expect(cells).toEqual([words.a1, words.b1]);
  });
});

/** The keys that extend a selection sideways, by what is held with the arrow. */
const HELD = {
  Shift: { shiftKey: true },
  'Shift and Alt': { shiftKey: true, altKey: true },
  'Shift and Ctrl': { shiftKey: true, ctrlKey: true },
  'Shift and Meta': { shiftKey: true, metaKey: true },
} as const;

describe('an arrow that extends a selection past a table', () => {
  const modifiers = Object.keys(HELD) as (keyof typeof HELD)[];

  it.each(modifiers.flatMap((held) => [
    ...RIGHT_TO_LEFT.flatMap((place) => [[place, held, 'ArrowLeft', 'below', 'start'], [place, held, 'ArrowRight', 'lead', 'end']] as const),
    ['English words on an Arabic page', held, 'ArrowRight', 'below', 'start'],
    ['English words on an Arabic page', held, 'ArrowLeft', 'lead', 'end'],
  ] as const))('%s: %s with %s takes an end in a table held whole to the line %s, at its %s', (place, held, key, line, end) => {
    const opened = open(place, true);
    const { editor } = opened;
    const anchor = at(opened, 'lead', 'start') + 1;
    select(editor, anchor, at(opened, 'a2', 'start') + 1);

    expect(press(editor, key, HELD[held])).toBe(true);

    expect(ends(editor)).toEqual([anchor, at(opened, line, end)]);
  });

  it.each(modifiers.filter((held) => held !== 'Shift and Meta').flatMap((held) => [
    ...RIGHT_TO_LEFT.flatMap((place) => [
      [place, held, 'ArrowLeft', 'lead', 'end', 'b2', 'end'],
      [place, held, 'ArrowRight', 'below', 'start', 'a1', 'start'],
    ] as const),
    ['English words on an Arabic page', held, 'ArrowRight', 'lead', 'end', 'b2', 'end'],
    ['English words on an Arabic page', held, 'ArrowLeft', 'below', 'start', 'a1', 'start'],
  ] as const))('%s: %s with %s from the line %s, at its %s, takes the table in whole', (place, held, key, line, end, cell, cellEnd) => {
    const opened = open(place, true);
    const { editor } = opened;
    const anchor = at(opened, line, end);
    select(editor, anchor);

    expect(press(editor, key, HELD[held])).toBe(true);

    expect(ends(editor)).toEqual([anchor, at(opened, cell, cellEnd)]);
  });

  it.each(RIGHT_TO_LEFT.flatMap((place) => [[place, 'ArrowRight', 'lead', 'end'], [place, 'ArrowLeft', 'below', 'start']] as const))(
    '%s: Shift with %s from the line %s, at its %s, points away from the table and is the browser’s',
    (place, key, line, end) => {
      const opened = open(place, true);
      const { editor } = opened;
      const caret = at(opened, line, end);
      select(editor, caret);

      expect(press(editor, key, HELD.Shift)).toBe(false);

      expect(ends(editor)).toEqual([caret, caret]);
    },
  );
});
