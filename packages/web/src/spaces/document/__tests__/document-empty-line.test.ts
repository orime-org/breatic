// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the mark that has a line with nothing to read in it follow the
 * page (`document-empty-line.ts`): which lines wear it, that it follows every
 * kind of edit, and that a typed letter does not have a long document marked
 * all over again. What the stylesheet does with it is
 * `document-empty-line-direction-in-css.test.ts`.
 */

import { TextSelection } from '@tiptap/pm/state';
import type { DecorationSet } from '@tiptap/pm/view';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { ySyncPluginKey } from 'y-prosemirror';
import * as Y from 'yjs';

import { open as openBody, paste, select, settled, type as typeWords, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { ARABIC } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

/** One line of the body: where its words start, what it holds and whether it wears the mark. */
interface Line {
  readonly start: number;
  readonly holds: string;
  readonly marked: boolean;
  /** Whether there is nothing to read in it. */
  readonly empty: boolean;
}

/**
 * Every line of a body as it is drawn now.
 * @param editor - The editor.
 * @returns They, in document order.
 */
function linesOf(editor: Editor): Line[] {
  const view = editor.prosemirrorView;
  const found: Line[] = [];
  view.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let empty = true;
    node.forEach((child) => {
      if (child.type.name !== 'hardBreak' && !(child.isText && /^\s*$/.test(child.text!))) empty = false;
    });
    found.push({ start: pos + 1, holds: node.toString(), marked: (view.nodeDOM(pos) as Element).hasAttribute('data-line-empty'), empty });
    return false;
  });
  return found;
}

/**
 * Holds that the lines with nothing to read in them wear the mark, and no other line does.
 * @param editor - The editor.
 * @returns What each line holds, `true` where it wears the mark.
 */
function rightlyMarked(editor: Editor): boolean[] {
  const lines = linesOf(editor);
  expect(lines.filter((line) => line.marked).map((line) => line.holds)).toEqual(lines.filter((line) => line.empty).map((line) => line.holds));
  expect(lines.map((line) => line.marked)).toEqual(lines.map((line) => line.empty));
  return lines.map((line) => line.marked);
}

/**
 * Puts the caret in a line.
 * @param editor - The editor.
 * @param line - Which one.
 * @param offset - How far into it.
 */
function caretAt(editor: Editor, line: number, offset = 0): void {
  select(editor, linesOf(editor)[line]!.start + offset);
}

/**
 * Presses a key in the body.
 * @param editor - The editor.
 * @param key - The key.
 */
function press(editor: Editor, key: string): void {
  const view = editor.prosemirrorView;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  view.someProp('handleKeyDown', (handler) => handler(view, event));
}

const words = (content: string): Record<string, unknown> => ({ type: 'paragraph', content });
const EMPTY = { type: 'paragraph' };

describe('a line with nothing to read in it', () => {
  it.each([
    ['nothing', undefined],
    ['one line break, as a pasted blank line has', '\n'],
    ['several line breaks', '\n\n'],
    ['a space', ' '],
    ['a no-break space, as Word’s blank lines have', '\u00A0'],
    ['a tab', '\t'],
    ['spaces around line breaks', ' \u00A0\n\t \n '],
  ])('wears the mark while it holds %s', (_what, content) => {
    for (const type of ['paragraph', 'heading', 'bulletListItem']) {
      const { editor } = openBody([{ type, content }, words('words')]);

      expect(linesOf(editor).map((line) => line.marked), type).toEqual([true, false]);
    }
  });

  it.each([
    ['a letter', 'a'],
    ['an Arabic word', ARABIC.lead],
    ['a digit', '7'],
    ['a dash', '-'],
    ['a letter after a line break', '\na'],
    ['a formula', [{ type: 'math', props: { source: 'x^2' } }]],
    ['a formula between spaces', [' ', { type: 'math', props: { source: 'x^2' } }, ' ']],
    ['something this build cannot show', [{ type: 'unsupportedInline', props: { originalName: 'futureInline' } }]],
  ])('does not wear it once it holds %s', (_what, content) => {
    const { editor } = openBody([{ type: 'paragraph', content }, EMPTY]);

    expect(linesOf(editor).map((line) => line.marked)).toEqual([false, true]);
  });

  it('wears it in a table’s cell and under another block', () => {
    const { editor } = openBody([
      { ...words('over'), children: [{ type: 'paragraph', content: '\n' }, words('nested')] },
      tableBlock({ rows: [{ cells: [{ blocks: [{ type: 'paragraph', content: ' ' }] }, 'cell'] }] }),
      words('end'),
    ]);

    expect(linesOf(editor).map((line) => line.marked)).toEqual([false, true, false, true, false, false]);
  });
});

describe('the marks after an edit', () => {
  it('leave a line typed into, and come back to one emptied', () => {
    const { editor } = openBody([words('one'), EMPTY, words('three')]);
    caretAt(editor, 1);

    typeWords(editor, 'a');
    expect(rightlyMarked(editor)).toEqual([false, false, false]);

    const { start } = linesOf(editor)[1]!;
    editor.prosemirrorView.dispatch(editor.prosemirrorState.tr.delete(start, start + 1));
    expect(rightlyMarked(editor)).toEqual([false, true, false]);
  });

  it('stay on a line that is given only a space or a line break', () => {
    const { editor } = openBody([EMPTY, words('two')]);
    caretAt(editor, 0);

    typeWords(editor, ' ');
    expect(linesOf(editor).map((line) => line.marked)).toEqual([true, false]);
    const { tr, schema } = editor.prosemirrorState;
    editor.prosemirrorView.dispatch(tr.replaceSelectionWith(schema.nodes['hardBreak']!.create()));
    expect(linesOf(editor).map((line) => line.marked)).toEqual([true, false]);
  });

  it.each([
    ['at its start', 0, [false, true, false, true, false]],
    ['in its middle', 2, [false, false, false, true, false]],
    ['at its end', 3, [false, false, true, true, false]],
  ])('are right after a line is split %s', (_where, offset, marked) => {
    const { editor } = openBody([words('one'), words('two'), EMPTY, words('four')]);
    caretAt(editor, 1, offset);

    press(editor, 'Enter');

    expect(rightlyMarked(editor)).toEqual(marked);
  });

  it('are right after blocks go, and after undo brings them back', () => {
    const { editor } = openBody([words('one'), EMPTY, words('three'), EMPTY, words('five')]);
    const blocks = editor.document;

    editor.removeBlocks([blocks[1]!, blocks[2]!]);
    expect(rightlyMarked(editor)).toEqual([false, true, false]);

    editor.undo();
    expect(rightlyMarked(editor)).toEqual([false, true, false, true, false]);

    editor.redo();
    expect(rightlyMarked(editor)).toEqual([false, true, false]);
  });

  it('are right after a selection over empty lines is replaced by a word', () => {
    const { editor } = openBody([words('one'), EMPTY, EMPTY, words('four'), EMPTY]);
    const lines = linesOf(editor);
    select(editor, lines[0]!.start + 1, lines[3]!.start + 2);

    typeWords(editor, 'x');

    expect(rightlyMarked(editor)).toEqual([false, true]);
  });

  it('go with a block that has an empty line under it when it moves', () => {
    const { editor } = openBody([{ ...words('one'), children: [EMPTY] }, words('two'), EMPTY, words('four')]);
    caretAt(editor, 0);

    editor.moveBlocksDown();
    expect(rightlyMarked(editor)).toEqual([false, false, true, true, false]);

    editor.moveBlocksDown();
    expect(rightlyMarked(editor)).toEqual([false, true, false, true, false]);
  });

  it('are right after several blocks are pasted', async () => {
    const { editor } = openBody([words('one'), EMPTY, words('three'), EMPTY]);
    caretAt(editor, 1);

    paste(editor, '<p>first</p><p><br></p><p>&nbsp;</p><p>last</p>', '');
    await settled();

    const marked = rightlyMarked(editor);
    expect(marked.slice(0, 2)).toEqual([false, false]);
    expect(marked.at(-1)).toBe(true);
    expect(linesOf(editor).filter((line) => line.empty).length).toBeGreaterThan(1);
  });

  it('stay on the empty lines after a change in a block before them', () => {
    const { editor } = openBody([words('one'), EMPTY, words('three'), EMPTY]);
    caretAt(editor, 0, 1);

    typeWords(editor, ' much longer than it was ');
    expect(rightlyMarked(editor)).toEqual([false, true, false, true]);

    editor.updateBlock(editor.document[0]!, { type: 'heading' } as never);
    expect(rightlyMarked(editor)).toEqual([false, true, false, true]);

    editor.insertBlocks([words('new'), EMPTY] as never, editor.document[0]!, 'before');
    expect(rightlyMarked(editor)).toEqual([false, true, false, true, false, true]);
  });

  it('go with a line that turns into another kind', () => {
    const { editor } = openBody([EMPTY, words('two')]);

    editor.updateBlock(editor.document[0]!, { type: 'bulletListItem' } as never);

    expect(rightlyMarked(editor)).toEqual([true, false]);
  });

  it('are right after a collaborator writes into one empty line and empties another', () => {
    const { editor } = openBody([words('one'), EMPTY, words('three'), EMPTY]);
    const { type: body } = ySyncPluginKey.getState(editor.prosemirrorState) as { type: Y.XmlFragment };
    const lines = [...body.createTreeWalker((node) => node instanceof Y.XmlElement && node.nodeName === 'paragraph')] as Y.XmlElement[];

    body.doc!.transact(() => {
      lines[1]!.insert(0, [new Y.XmlText('theirs')]);
      lines[2]!.delete(0, lines[2]!.length);
    }, 'collaborator');

    expect(rightlyMarked(editor)).toEqual([false, false, true, true]);
  });

  // Tab moves the lines a level deeper, and what is put in one of them next has to count there too.
  it.each([
    ['pasted into', (editor: Editor) => { paste(editor, '', 'Hello, world.'); }],
    ['typed into', (editor: Editor) => { typeWords(editor, 'Hello, world.'); }],
  ])('leave an empty line that several lines were indented with, once it is %s', async (_how, write) => {
    const { editor } = openBody([words('one'), EMPTY, EMPTY, words('end')]);
    const lines = linesOf(editor);
    select(editor, lines[1]!.start, lines[3]!.start + 3);

    editor.nestBlock();
    expect(rightlyMarked(editor)).toEqual([false, true, true, false]);

    caretAt(editor, 2);
    write(editor);
    await settled();
    expect(rightlyMarked(editor)).toEqual([false, true, false, false]);

    // An edit elsewhere neither brings it back nor takes another line's.
    caretAt(editor, 0);
    typeWords(editor, 'a');
    expect(rightlyMarked(editor)).toEqual([false, true, false, false]);

    editor.undo();
    rightlyMarked(editor);
  });

  it('are right after words are dragged to another place', () => {
    const at = fc.nat({ max: 999 });
    fc.assert(
      fc.property(at, at, at, (one, other, target) => {
        const { editor } = openBody([tableBlock({ rows: [{ cells: ['aaaa', 'b'] }] }), words('c'), { type: 'heading' }, EMPTY, words('d')]);
        const places = linesOf(editor).flatMap((line) => {
          const { parent } = editor.prosemirrorState.doc.resolve(line.start);
          return Array.from({ length: parent.content.size + 1 }, (_, offset) => line.start + offset);
        });
        const [from, to] = [places[one % places.length]!, places[other % places.length]!].sort((a, b) => a - b) as [number, number];
        const point = places[target % places.length]!;
        if (from < to && (point < from || point > to)) {
          select(editor, from, to);
          const view = editor.prosemirrorView;
          // As ProseMirror's drop handler moves a selection: taken out and put in by one transaction.
          const tr = view.state.tr;
          const slice = view.state.selection.content();
          tr.deleteSelection();
          view.dispatch(tr.replaceRange(tr.mapping.map(point), tr.mapping.map(point), slice));
          rightlyMarked(editor);
        }
        unmountAll();
      }),
      { numRuns: 200 },
    );
  });

  it('are right after any run of edits', () => {
    const at = fc.nat({ max: 999 });
    const edit = fc.oneof(
      fc.record({ kind: fc.constant('type' as const), at, text: fc.constantFrom('a', ' ', '\u00A0', ARABIC.a1) }),
      fc.record({ kind: fc.constant('erase' as const), at, to: at }),
      fc.record({ kind: fc.constant('insert' as const), at, text: fc.constantFrom('', 'b', '\n') }),
      fc.record({ kind: fc.constant('remove' as const), at }),
      fc.record({ kind: fc.constant('enter' as const), at }),
      fc.record({ kind: fc.constant('undo' as const) }),
      fc.record({ kind: fc.constantFrom('tab' as const, 'untab' as const), at, to: at }),
    );
    fc.assert(
      fc.property(fc.array(edit, { minLength: 4, maxLength: 14 }), (edits) => {
        const { editor } = openBody([words('one'), EMPTY, { ...words('three'), children: [EMPTY, words('c')] }, EMPTY]);
        /** A place in the words, or in an empty line. */
        const place = (n: number): number => {
          const places = linesOf(editor).flatMap((line) => {
            const { parent } = editor.prosemirrorState.doc.resolve(line.start);
            return Array.from({ length: parent.content.size + 1 }, (_, offset) => line.start + offset);
          });
          return places[n % places.length]!;
        };
        for (const one of edits) {
          const view = editor.prosemirrorView;
          if (one.kind === 'type') view.dispatch(view.state.tr.insertText(one.text, place(one.at)));
          if (one.kind === 'erase') {
            const ends = [place(one.at), place(one.to)].sort((a, b) => a - b);
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, ends[0]!, ends[1])).deleteSelection());
          }
          if (one.kind === 'insert') editor.insertBlocks([words(one.text)] as never, editor.document[one.at % editor.document.length]!, 'after');
          if (one.kind === 'remove' && editor.document.length > 1) editor.removeBlocks([editor.document[one.at % editor.document.length]!]);
          if (one.kind === 'enter') {
            select(editor, place(one.at));
            press(editor, 'Enter');
          }
          if (one.kind === 'undo') editor.undo();
          if (one.kind === 'tab' || one.kind === 'untab') {
            const [from, to] = [place(one.at), place(one.to)].sort((a, b) => a - b);
            select(editor, from!, to);
            if (one.kind === 'tab') editor.nestBlock();
            else editor.unnestBlock();
          }
          rightlyMarked(editor);
        }
        unmountAll();
      }),
      {
        numRuns: 40,
        // One the random runs reach only now and then: the word comes after an empty line was indented among others.
        examples: [[[{ kind: 'tab', at: 784, to: 359 }, { kind: 'erase', at: 0, to: 0 }, { kind: 'type', at: 5, text: 'a' }, { kind: 'insert', at: 0, text: '' }]]],
      },
    );
  });
});

describe('typing in a long document', () => {
  /**
   * What draws each mark now. A mark built again is drawn by something new; one that is kept or moved along is not.
   * @param editor - The editor.
   * @returns One for each marked line.
   */
  function drawnBy(editor: Editor): unknown[] {
    const plugin = editor.prosemirrorState.plugins.find((one) => (one as unknown as { key: string }).key.startsWith('documentEmptyLine'))!;
    const marks = plugin.props.decorations!.call(plugin, editor.prosemirrorState) as DecorationSet;
    return marks.find().map((mark) => (mark as unknown as { type: unknown }).type);
  }

  it.each([
    ['a letter in a line before the empty ones', 0, 0],
    ['a letter in a line among them', 200, 0],
    ['the first letter of an empty line', 1, 1],
  ])('keeps the marks of the lines it does not touch: %s', (_what, line, gone) => {
    const { editor } = openBody(Array.from({ length: 400 }, (_, index) => (index % 2 === 0 ? words(`line ${String(index)}`) : EMPTY)));
    const before = new Set(drawnBy(editor));
    expect(before.size).toBe(200);
    caretAt(editor, line);

    typeWords(editor, 'a');

    const after = drawnBy(editor);
    expect(after).toHaveLength(200 - gone);
    expect(after.filter((mark) => before.has(mark))).toHaveLength(200 - gone);
    rightlyMarked(editor);
  });
});
