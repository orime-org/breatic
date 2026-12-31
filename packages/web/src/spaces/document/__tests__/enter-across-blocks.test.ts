// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #904 验收 A10: Enter on a selection that spans blocks does not raise.
 *
 * The selection a writer makes by dragging is not confined to one block, and
 * every one of those shapes reaches the same split. This file walks the shapes
 * and says what each leaves behind.
 *
 * Two of them are answered by `document-enter.ts` rather than by BlockNote,
 * because BlockNote's own handlers raise on them:
 *
 * - A whole-document selection reaches `splitBlock.ts:55`, which hands the
 *   selection straight to `tr.split`; a selection resolved outside every block
 *   makes `prosemirror-transform` read `copy` off an undefined parent.
 * - A node selection reaches `NodeSelectionKeyboard.ts`, which inserts a
 *   bare `paragraph` — not the `blockContainer` a `blockGroup` accepts.
 *
 * Both are shapes a user reaches with the mouse: `Cmd`-A, and the platform's
 * select-node modifier over a block.
 */

import { describe, it, expect, afterEach } from 'vitest';
import type { Node } from '@tiptap/pm/model';
import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { documentFallbackExtension } from '@web/spaces/document/document-unsupported-blocknote';

import { columnsBlock } from './column-fixtures';
import { tableBlock } from './table-fixtures';
import { textblocks } from './textblocks';

const mounted: ReturnType<typeof buildDocumentEditor>[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
});

/**
 * Opens an editor holding the given blocks.
 * @param blocks - What to put in the document.
 * @returns The editor.
 */
function open(
  blocks: readonly Readonly<Record<string, unknown>>[],
  extensions: readonly unknown[] = [],
): ReturnType<typeof buildDocumentEditor> {
  const editor = buildDocumentEditor({
    fragment: documentBodyFragment(new Y.Doc()),
    extensions: extensions as never,
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  editor.mount(root);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, blocks as never);
  return editor;
}

/**
 * Presses Enter through the keymap, the way a keyboard reaches it.
 * @param editor - The editor to press Enter in.
 * @param shiftKey - Whether Shift is held.
 * @returns Whether a handler claimed the key.
 */
function pressEnter(editor: ReturnType<typeof buildDocumentEditor>, shiftKey = false): boolean {
  const view = editor.prosemirrorView!;
  const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true });
  return (
    view.someProp('handleKeyDown', (handler) => handler(view, event)) ?? false
  );
}

/** The type of every top-level block, in order. */
function typesOf(editor: ReturnType<typeof buildDocumentEditor>): string[] {
  return (editor.document as { type: string }[]).map((block) => block.type);
}

/** The text of every block container, in document order. */
function textsOf(editor: ReturnType<typeof buildDocumentEditor>): string[] {
  const out: string[] = [];
  editor.prosemirrorState.doc.descendants((node) => {
    if (node.type.name === 'blockContainer') {
      out.push(node.textContent);
    }
    return true;
  });
  return out;
}

/**
 * Selects from the start of one text node to the end of another.
 * @param editor - The editor to select in.
 * @param first - Index of the text node the selection opens on.
 * @param last - Index of the text node it closes on.
 */
function selectTexts(
  editor: ReturnType<typeof buildDocumentEditor>,
  first: number,
  last: number,
): void {
  const view = editor.prosemirrorView!;
  const spots: { pos: number; size: number }[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.isText) spots.push({ pos, size: node.nodeSize });
    return true;
  });
  const a = spots[first]!;
  const b = spots[last]!;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.between(
        view.state.doc.resolve(a.pos),
        view.state.doc.resolve(b.pos + b.size),
      ),
    ),
  );
}

/**
 * Selects one whole block, the way the select-node modifier does.
 *
 * On the CONTENT node, which is what the gesture produces. ProseMirror's
 * `selectClickedNode` walks out from the clicked position and stops at the
 * first selectable node it meets (`prosemirror-view/src/input.ts`), and a
 * click on a block's text meets the content node first — measured in a real
 * browser, `Cmd`-clicking a paragraph leaves `.ProseMirror-selectednode` on
 * `div.bn-block-content`. The container it sits in also holds any indented
 * blocks, so the two differ by exactly the case below.
 * @param editor - The editor to select in.
 * @param index - Which block, in document order.
 */
function selectBlock(
  editor: ReturnType<typeof buildDocumentEditor>,
  index: number,
): void {
  const view = editor.prosemirrorView!;
  const spots: number[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'blockContainer') spots.push(pos + 1);
    return true;
  });
  view.dispatch(
    view.state.tr.setSelection(
      NodeSelection.create(view.state.doc, spots[index]!),
    ),
  );
}

describe('Enter on a selection that spans blocks', () => {
  it('empties two list items dragged over whole, leaving the list', () => {
    const editor = open([
      { type: 'paragraph', content: 'x' },
      { type: 'bulletListItem', content: 'aa' },
      { type: 'bulletListItem', content: 'bb' },
      { type: 'paragraph', content: 'y' },
    ]);
    selectTexts(editor, 1, 2);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(typesOf(editor)).toEqual([
      'paragraph',
      'bulletListItem',
      'bulletListItem',
      'paragraph',
    ]);
    expect(textsOf(editor)).toEqual(['x', '', '', 'y']);
  });

  it('does the same for an ordered list', () => {
    const editor = open([
      { type: 'paragraph', content: 'x' },
      { type: 'numberedListItem', content: 'aa' },
      { type: 'numberedListItem', content: 'bb' },
      { type: 'paragraph', content: 'y' },
    ]);
    selectTexts(editor, 1, 2);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(typesOf(editor)).toEqual([
      'paragraph',
      'numberedListItem',
      'numberedListItem',
      'paragraph',
    ]);
    expect(textsOf(editor)).toEqual(['x', '', '', 'y']);
  });

  it('joins what is left when half of each of two items is taken', () => {
    const editor = open([
      { type: 'bulletListItem', content: 'abcd' },
      { type: 'bulletListItem', content: 'efgh' },
    ]);
    const view = editor.prosemirrorView!;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.between(
          view.state.doc.resolve(5),
          view.state.doc.resolve(11),
        ),
      ),
    );

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    // Both halves are items, the way they are when the caret does the same
    // split with nothing selected. This used to leave a paragraph below the
    // split: the list's own Enter declined the key over a selection, and what
    // ran in its place opens the block type a schema opens by default.
    expect(typesOf(editor)).toEqual(['bulletListItem', 'bulletListItem']);
    expect(textsOf(editor)).toEqual(['ab', 'efgh']);
  });

  it('leaves two empty blocks when a paragraph and a list item are taken', () => {
    const editor = open([
      { type: 'paragraph', content: 'aa' },
      { type: 'bulletListItem', content: 'bb' },
    ]);
    selectTexts(editor, 0, 1);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(textsOf(editor)).toEqual(['', '']);
  });

  it('leaves two empty blocks when a quoted block and a paragraph are taken', () => {
    const editor = open([
      { type: 'paragraph', content: 'aa', props: { quoted: true } },
      { type: 'paragraph', content: 'bb' },
    ]);
    selectTexts(editor, 0, 1);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(textsOf(editor)).toEqual(['', '']);
  });

  it('splits the only block when all of its text is taken', () => {
    const editor = open([{ type: 'paragraph', content: 'aa' }]);
    selectTexts(editor, 0, 0);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(textsOf(editor)).toEqual(['', '']);
  });

  it('opens a block after the one selected whole, with the caret in it', () => {
    const editor = open([
      { type: 'paragraph', content: 'aa' },
      { type: 'paragraph', content: 'bb' },
    ]);
    selectBlock(editor, 0);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(textsOf(editor)).toEqual(['aa', '', 'bb']);
    const { selection } = editor.prosemirrorState;
    expect(selection.empty).toBe(true);
    expect(selection.$from.parent.textContent).toBe('');
  });

  it('opens one after the only block, when that is what is selected', () => {
    const editor = open([{ type: 'paragraph', content: 'aa' }]);
    selectBlock(editor, 0);

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(textsOf(editor)).toEqual(['aa', '']);
  });

  it('keeps the quote when the block selected whole is inside one', () => {
    // The fourth way to reach a split inside a quote, alongside the three
    // A7b names. The block Enter opens is built from the schema's defaults,
    // and `quoted` defaults to false, so the run came back cut in two.
    const editor = open([
      { type: 'paragraph', props: { quoted: true }, content: 'q one' },
      { type: 'paragraph', props: { quoted: true }, content: 'q two' },
      { type: 'paragraph', props: { quoted: true }, content: 'q three' },
    ]);
    selectBlock(editor, 1);

    pressEnter(editor);

    const quoted = (
      editor.document as unknown as { props: Record<string, unknown> }[]
    ).map((block) => block.props['quoted']);
    expect(quoted).toEqual([true, true, true, true]);
  });

  it('opens an unquoted block after an unquoted one selected whole', () => {
    const editor = open([
      { type: 'paragraph', content: 'plain' },
      { type: 'paragraph', content: 'tail' },
    ]);
    selectBlock(editor, 0);

    pressEnter(editor);

    const quoted = (
      editor.document as unknown as { props: Record<string, unknown> }[]
    ).map((block) => block.props['quoted']);
    expect(quoted).toEqual([false, false, false]);
  });

  it('leaves a code block selected whole standing, and opens one after it', () => {
    // The code block registers an Enter of its own, and that handler asks only
    // what type the caret's block is — a node selection over the block reaches
    // it and `insertText` replaces what is selected.
    const editor = open([
      { type: 'paragraph', content: 'para one' },
      { type: 'codeBlock', content: 'answer = 42' },
    ]);
    selectBlock(editor, 1);

    pressEnter(editor);

    const types = (editor.document as unknown as { type: string }[]).map(
      (block) => block.type,
    );
    expect(types).toEqual(['paragraph', 'codeBlock', 'paragraph']);
    expect(editor.prosemirrorState.doc.textContent).toBe('para oneanswer = 42');
  });

  it('leaves what is indented under the block selected whole where it was', () => {
    // A block's container holds both the block and anything indented under
    // it, so the position after the CONTENT node is inside that container.
    // Opening a block there splits the container: measured in a real browser
    // before this, two top-level blocks became four and the indented block
    // moved out from under its parent onto one of the new empty ones.
    const editor = open([
      { type: 'paragraph', content: 'parent', children: [{ type: 'paragraph', content: 'kid' }] },
      { type: 'paragraph', content: 'tail' },
    ]);
    selectBlock(editor, 0);

    pressEnter(editor);

    const top = editor.document as unknown as {
      children: readonly unknown[];
    }[];
    expect(top).toHaveLength(3);
    // `kid` still under `parent`, and the block Enter opened holds nothing.
    expect(top[0]?.children).toHaveLength(1);
    expect(top[1]?.children).toHaveLength(0);
    expect(top[2]?.children).toHaveLength(0);
    expect(editor.prosemirrorState.doc.textContent).toBe('parentkidtail');
  });

  it('breaks the line where the selection was, from a column into a line below the columns', () => {
    const editor = open([columnsBlock(['Bbbb', 'Cccc'], ['Dddd']), { type: 'paragraph', content: 'zz Eeee' }]);
    const view = editor.prosemirrorView!;
    const at = (words: string): number => {
      let found = -1;
      view.state.doc.descendants((node, pos) => { if (node.text?.includes(words)) found = pos + node.text.indexOf(words); });
      return found;
    };
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at('Bbbb'), at('Eeee'))));

    pressEnter(editor);

    expect(textsOf(editor).slice(-2)).toEqual(['', 'Eeee']);
  });

  const p = (content: string): Record<string, unknown> => ({ type: 'paragraph', content });
  const image = { type: 'image', props: { url: 'https://cdn.example/a.png' } };
  const columns = columnsBlock(['left words'], ['right words']);

  /** How a line reads, a line break in it as `/`. */
  const wordsOf = (line: Node): string => line.textBetween(0, line.content.size, '', (leaf) => (leaf.type.name === 'hardBreak' ? '/' : ''));

  /** Every line: how it reads, with what it is where it is no paragraph. */
  const linesOf = (editor: ReturnType<typeof buildDocumentEditor>): string[] => {
    const lines: string[] = [];
    editor.prosemirrorState.doc.descendants((node) => {
      if (node.type.name === 'docColumn') lines.push('|');
      if (node.type.spec.group === 'blockContent' || node.isTextblock) lines.push(`${node.type.name === 'paragraph' ? '' : `${node.type.name}:`}${wordsOf(node)}`);
    });
    return lines;
  };

  it.each<[string, Record<string, unknown>[], [line: number, at: number], [line: number, at: number], string[]]>([
    ['whole columns under an image', [p('top'), image, columns, p('z')], [1, 0], [2, 11], ['top', 'image:', '', '', 'z']],
    ['whole columns above an image', [p('top'), columns, image, p('z')], [1, 0], [2, 11], ['top', '', '', 'image:', 'z']],
    ['whole columns above a divider', [p('top'), columns, { type: 'divider' }, p('z')], [1, 0], [2, 11], ['top', '', '', 'divider:', 'z']],
    ['part of two columns', [p('top'), columns, p('z')], [1, 4], [2, 5], ['top', '|', 'left', '', '|', ' words', 'z']],
    ['an empty line and part of the next', [p('top'), p(''), p('hello world')], [1, 0], [2, 5], ['top', '', ' world']],
    ['an empty line and part of one further on', [p(''), p('mid'), p('hello world')], [0, 0], [2, 5], ['', ' world']],
    ['part of a paragraph and of code', [p('hello'), { type: 'codeBlock', content: 'x = 1' }], [0, 2], [1, 1], ['he', ' = 1']],
    ['part of two headings', [{ type: 'heading', content: 'abcd' }, { type: 'heading', content: 'efgh' }], [0, 0], [1, 2], ['heading:', 'heading:gh']],
  ])('breaks the line in place of %s, whichever way they were selected', (_what, blocks, first, last, left) => {
    for (const back of [false, true]) {
      const editor = open(blocks);
      const view = editor.prosemirrorView!;
      const starts: number[] = [];
      view.state.doc.descendants((node, pos) => { if (node.isTextblock) starts.push(pos + 1); });
      const [from, to] = [first, last].map(([line, at]) => starts[line]! + at) as [number, number];
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, back ? to : from, back ? from : to)));

      pressEnter(editor);

      expect(linesOf(editor)).toEqual(left);
      expect(() => { editor.prosemirrorState.doc.check(); }).not.toThrow();
    }
  });

  const three = columnsBlock(['Aaa'], ['Bbb'], ['Ccc']);
  const code = { type: 'codeBlock', content: 'let a = 1\nlet b = 2' };
  const divider = { type: 'divider' };
  const pair = columnsBlock(['Aaa'], ['Bbb']);
  const cells = (...row: unknown[]): Record<string, unknown> => tableBlock({ rows: [{ cells: row }] } as never);

  /** Every line as it reads, a line break in it as `/`, once a key was pressed over a selection and N typed. */
  const typedAfter = (blocks: Record<string, unknown>[], first: [string, number], last: [string, number], back: boolean, press: (editor: ReturnType<typeof buildDocumentEditor>) => void): string[] => {
    const editor = open(blocks);
    const view = editor.prosemirrorView!;
    const [from, to] = [first, last].map(([words, by]) => {
      let at = -1;
      view.state.doc.descendants((node, pos) => { if (at < 0 && node.text?.includes(words)) at = pos + node.text.indexOf(words) + by; });
      return at;
    }) as [number, number];
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, back ? to : from, back ? from : to)));
    press(editor);
    expect(view.state.selection.empty).toBe(true);
    view.dispatch(view.state.tr.insertText('N'));
    view.state.doc.check();
    const lines: string[] = [];
    view.state.doc.descendants((node) => {
      if (node.type.name === 'docColumn') lines.push('|');
      if (node.type.name === 'image') lines.push('image');
      if (node.isTextblock) lines.push(wordsOf(node));
    });
    return lines;
  };

  it.each<[string, Record<string, unknown>[], [string, number], [string, number], enter: string[], shiftEnter: string[], backspace: string[]]>([
    ['a whole column and part of the next', [three, p('z')], ['Bbb', 0], ['Ccc', 1], ['|', 'Aaa', '|', '', 'Ncc', 'z'], ['|', 'Aaa', '|', '/Ncc', 'z'], ['|', 'Aaa', '|', 'Ncc', 'z']],
    ['the first column and part of the next, under code', [code, three, p('z')], ['Aaa', 0], ['Bbb', 1], ['let a = 1\nlet b = 2', '|', '', 'Nbb', '|', 'Ccc', 'z'], ['let a = 1\nlet b = 2', '|', '/Nbb', '|', 'Ccc', 'z'], ['let a = 1\nlet b = 2', '|', 'Nbb', '|', 'Ccc', 'z']],
    ['the first column and part of the next, under a list', [{ type: 'bulletListItem', content: 'item' }, three, p('z')], ['Aaa', 0], ['Bbb', 1], ['item', '|', '', 'Nbb', '|', 'Ccc', 'z'], ['item', '|', '/Nbb', '|', 'Ccc', 'z'], ['item', '|', 'Nbb', '|', 'Ccc', 'z']],
    ['the last column and part of the line below', [three, p('zed')], ['Ccc', 0], ['zed', 1], ['|', 'Aaa', '|', 'Bbb', '', 'Ned'], ['|', 'Aaa', '|', 'Bbb', '/Ned'], ['|', 'Aaa', '|', 'Bbb', 'Ned']],
    ['the first columns whole, under code', [code, three, p('z')], ['Aaa', 0], ['Bbb', 3], ['let a = 1\nlet b = 2', '|', '', 'N', '|', 'Ccc', 'z'], ['let a = 1\nlet b = 2', '|', '/N', '|', 'Ccc', 'z'], ['let a = 1\nlet b = 2', 'NCcc', 'z']],
    ['the first columns whole, under a divider', [divider, three, p('z')], ['Aaa', 0], ['Bbb', 3], ['|', '', 'N', '|', 'Ccc', 'z'], ['|', '/N', '|', 'Ccc', 'z'], ['NCcc', 'z']],
    ['the last columns whole', [p('top'), three, p('z')], ['Bbb', 0], ['Ccc', 3], ['top', '|', 'Aaa', '|', '', 'N', 'z'], ['top', '|', 'Aaa', '|', '/N', 'z'], ['top', 'AaaN', 'z']],
    ['the last column whole, beside code', [columnsBlock({ blocks: [code] }, ['Bbb']), p('z')], ['Bbb', 0], ['Bbb', 3], ['|', 'let a = 1\nlet b = 2', '|', '', 'N', 'z'], ['|', 'let a = 1\nlet b = 2', '|', '/N', 'z'], ['|', 'let a = 1\nlet b = 2', '|', 'N', 'z']],
    ['the last columns whole, beside code', [columnsBlock({ blocks: [code] }, ['Bbb'], ['Ccc']), p('z')], ['Bbb', 0], ['Ccc', 3], ['|', 'let a = 1\nlet b = 2', '|', '', 'N', 'z'], ['|', 'let a = 1\nlet b = 2', '|', '/N', 'z'], ['|', 'let a = 1\nlet b = 2', '|', 'N', 'z']],
    ['all columns, under code', [code, three, p('z')], ['Aaa', 0], ['Ccc', 3], ['let a = 1\nlet b = 2', '', 'N', 'z'], ['let a = 1\nlet b = 2', '/N', 'z'], ['let a = 1\nlet b = 2', 'N', 'z']],
    ['all columns, between code and a divider', [code, three, divider, p('z')], ['Aaa', 0], ['Ccc', 3], ['let a = 1\nlet b = 2', '', 'N', 'z'], ['let a = 1\nlet b = 2', '/N', 'z'], ['let a = 1\nlet b = 2', 'N', 'z']],
    ['all words of a list item', [{ type: 'bulletListItem', content: 'item' }, p('z')], ['item', 0], ['item', 4], ['', 'N', 'z'], ['/N', 'z'], ['N', 'z']],
    ['part of two columns', [three, p('z')], ['Aaa', 1], ['Bbb', 1], ['|', 'A', 'N', '|', 'bb', '|', 'Ccc', 'z'], ['|', 'A/N', '|', 'bb', '|', 'Ccc', 'z'], ['|', 'AN', '|', 'bb', '|', 'Ccc', 'z']],
    ['part of a paragraph and of code', [p('hello'), code, p('z')], ['hello', 2], ['let a', 9], ['he', 'N\nlet b = 2', 'z'], ['he/N\nlet b = 2', 'z'], ['heN\nlet b = 2', 'z']],
    ['part of two paragraphs', [p('hello'), p('world')], ['hello', 2], ['world', 2], ['he', 'Nrld'], ['he/Nrld'], ['heNrld']],
    ['words of one paragraph', [p('hello world')], ['hello', 2], ['hello', 7], ['he', 'Norld'], ['he/Norld'], ['heNorld']],
    ['a whole paragraph and part of code', [p('hello'), code, p('z')], ['hello', 0], ['let a', 5], ['', 'N = 1\nlet b = 2', 'z'], ['\nN = 1\nlet b = 2', 'z'], ['N = 1\nlet b = 2', 'z']],
    ['a whole column and part of code', [pair, code, p('z')], ['Bbb', 0], ['let a', 5], ['Aaa', '\nN = 1\nlet b = 2', 'z'], ['Aaa', '\nN = 1\nlet b = 2', 'z'], ['Aaa', 'N = 1\nlet b = 2', 'z']],
    ['all columns and part of code', [pair, code, p('z')], ['Aaa', 0], ['let a', 5], ['\nN = 1\nlet b = 2', 'z'], ['\nN = 1\nlet b = 2', 'z'], ['N = 1\nlet b = 2', 'z']],
    ['a table and part of code', [cells('Tttt', 'Uuuu'), code, p('z')], ['Tttt', 0], ['let a', 5], ['\nN = 1\nlet b = 2', 'z'], ['\nN = 1\nlet b = 2', 'z'], ['N = 1\nlet b = 2', 'z']],
    ['a table that begins with code and part of a line', [cells({ blocks: [code] }, 'Uuuu'), p('hello'), p('z')], ['let a', 1], ['hello', 2], ['', 'Nllo', 'z'], ['/Nllo', 'z'], ['Nllo', 'z']],
    ['a whole column and the line below', [pair, p('zed'), p('z')], ['Bbb', 0], ['zed', 3], ['|', 'Aaa', '|', '', 'N', 'z'], ['|', 'Aaa', '|', '/N', 'z'], ['AaaN', 'z']],
    ['a whole column and a line of the next', [columnsBlock(['Aaa'], ['Bbb', 'qq']), p('z')], ['Aaa', 0], ['Bbb', 3], ['|', '', 'N', '|', 'qq', 'z'], ['|', '/N', '|', 'qq', 'z'], ['Nqq', 'z']],
    ['a whole column and the table below', [pair, cells('Tttt', 'Uuuu'), p('z')], ['Bbb', 0], ['Uuuu', 4], ['|', 'Aaa', '|', '', 'N', 'z'], ['|', 'Aaa', '|', '/N', 'z'], ['AaaN', 'z']],
    ['a whole column and the columns below', [pair, columnsBlock(['Ccc'], ['Ddd']), p('z')], ['Bbb', 0], ['Ddd', 3], ['|', 'Aaa', '|', '', 'N', 'z'], ['|', 'Aaa', '|', '/N', 'z'], ['AaaN', 'z']],
    ['all columns and the line below', [pair, p('zed'), p('z')], ['Aaa', 0], ['zed', 3], ['', 'N', 'z'], ['/N', 'z'], ['N', 'z']],
    ['a table and a whole column, under code', [code, cells('Tttt', 'Uuuu'), pair, p('z')], ['Tttt', 0], ['Aaa', 3], ['let a = 1\nlet b = 2', '', 'N', 'Bbb', 'z'], ['let a = 1\nlet b = 2', '/N', 'Bbb', 'z'], ['let a = 1\nlet b = 2', 'N', 'Bbb', 'z']],
    ['a table and part of a column, under code', [code, cells('Tttt', 'Uuuu'), pair, p('z')], ['Tttt', 0], ['Aaa', 1], ['let a = 1\nlet b = 2', '', 'N', '|', 'aa', '|', 'Bbb', 'z'], ['let a = 1\nlet b = 2', '/N', '|', 'aa', '|', 'Bbb', 'z'], ['let a = 1\nlet b = 2', 'N', '|', 'aa', '|', 'Bbb', 'z']],
    ['a table and a whole column, ahead of an image', [cells('Tttt', 'Uuuu'), columnsBlock(['Aaa'], { blocks: [image] }, ['Ccc']), p('z')], ['Tttt', 0], ['Aaa', 3], ['', 'N', '|', 'image', '|', 'Ccc', 'z'], ['/N', '|', 'image', '|', 'Ccc', 'z'], ['N', '|', 'image', '|', 'Ccc', 'z']],
    ['a table and a line, under a line', [p('top'), cells('Tttt', 'Uuuu'), p('hello'), p('z')], ['Tttt', 0], ['hello', 5], ['top', '', 'N', 'z'], ['top', '/N', 'z'], ['top', 'N', 'z']],
    ['a table and a whole column, under a line', [p('top'), cells('Tttt', 'Uuuu'), pair, p('z')], ['Tttt', 0], ['Aaa', 3], ['top', '', 'N', 'Bbb', 'z'], ['top', '/N', 'Bbb', 'z'], ['topN', 'Bbb', 'z']],
    ['all lines of a column, between images', [columnsBlock({ blocks: [image] }, ['Aaa', 'Bbb'], { blocks: [image] }), p('z')], ['Aaa', 0], ['Bbb', 3], ['|', 'image', '|', '', 'N', '|', 'image', 'z'], ['|', 'image', '|', '/N', '|', 'image', 'z'], ['|', 'image', '|', 'N', '|', 'image', 'z']],
    ['all lines of a column, between code', [columnsBlock({ blocks: [code] }, ['Aaa', 'Bbb'], { blocks: [code] }), p('z')], ['Aaa', 0], ['Bbb', 3], ['|', 'let a = 1\nlet b = 2', '|', '', 'N', '|', 'let a = 1\nlet b = 2', 'z'], ['|', 'let a = 1\nlet b = 2', '|', '/N', '|', 'let a = 1\nlet b = 2', 'z'], ['|', 'let a = 1\nlet b = 2', '|', 'N', '|', 'let a = 1\nlet b = 2', 'z']],
    ['all lines of a column, between words', [columnsBlock(['Xxx'], ['Aaa', 'Bbb'], ['Yyy']), p('z')], ['Aaa', 0], ['Bbb', 3], ['|', 'Xxx', '|', '', 'N', '|', 'Yyy', 'z'], ['|', 'Xxx', '|', '/N', '|', 'Yyy', 'z'], ['|', 'XxxN', '|', 'Yyy', 'z']],
    ['all lines of a column in a cell, beside an image', [cells({ blocks: [columnsBlock({ blocks: [image] }, ['Aaa', 'Bbb'])] }), p('z')], ['Aaa', 0], ['Bbb', 3], ['|', 'image', '|', '', 'N', 'z'], ['|', 'image', '|', '/N', 'z'], ['|', 'image', '|', 'N', 'z']],
  ])('puts the caret for Enter, Shift+Enter and Backspace over %s', (_what, blocks, first, last, enter, shiftEnter, backspace) => {
    for (const back of [false, true]) {
      expect(typedAfter(blocks, first, last, back, (editor) => { pressEnter(editor); })).toEqual(enter);
      expect(typedAfter(blocks, first, last, back, (editor) => { pressEnter(editor, true); })).toEqual(shiftEnter);
      expect(typedAfter(blocks, first, last, back, (editor) => {
        const view = editor.prosemirrorView!;
        const event = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true });
        if (view.someProp('handleKeyDown', (handler) => handler(view, event)) !== true) view.dispatch(view.state.tr.deleteSelection());
      })).toEqual(backspace);
    }
  });

  it.each<[string, Record<string, unknown>[], string[]]>([
    ['a line', [code, p('world')], ['let a = 1\nlet b = 2', 'N', 'world']],
    ['the next column', [columnsBlock({ blocks: [code] }, ['world']), p('z')], ['|', 'let a = 1\nlet b = 2', 'N', '|', 'world', 'z']],
    ['columns', [code, columnsBlock(['world'], ['Bbb']), p('z')], ['let a = 1\nlet b = 2', 'N', '|', 'world', '|', 'Bbb', 'z']],
    ['a table', [code, tableBlock({ rows: [{ cells: ['world', 'cell'] }] }), p('z')], ['let a = 1\nlet b = 2', 'N', 'world', 'cell', 'z']],
  ])('opens a line under code for Shift+Enter over words from the code into %s, taking none away', (_what, blocks, left) => {
    for (const back of [false, true]) {
      expect(typedAfter(blocks, ['let a', 5], ['world', 2], back, (editor) => { pressEnter(editor, true); })).toEqual(left);
    }
  });

  it.each<[string, Record<string, unknown>[], string, string[]]>([
    ['a list item', [{ type: 'numberedListItem', content: 'item' }, p('z')], 'item', ['numberedListItem:/', 'z']],
    ['a paragraph under another', [{ ...p('top'), children: [p('item'), p('next')] }, p('z')], 'item', ['top', '/', 'next', 'z']],
  ])('breaks the line where all words of %s were for Shift+Enter, which stays what it was', (_what, blocks, words, left) => {
    const editor = open(blocks);
    const view = editor.prosemirrorView!;
    const depths = (): number[] => { const found: number[] = []; view.state.doc.descendants((node, pos) => { if (node.isTextblock) found.push(view.state.doc.resolve(pos).depth); }); return found; };
    const before = depths();
    let at = 0;
    view.state.doc.descendants((node, pos) => { if (node.text === words) at = pos; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at, at + words.length)));
    pressEnter(editor, true);
    expect(linesOf(editor)).toEqual(left);
    expect(depths()).toEqual(before);
  });

  it('opens a block at the end when the whole document is selected', () => {
    const editor = open([
      { type: 'paragraph', content: 'aa' },
      { type: 'paragraph', content: 'bb' },
    ]);
    const view = editor.prosemirrorView!;
    view.dispatch(
      view.state.tr.setSelection(new AllSelection(view.state.doc)),
    );

    expect(() => {
      pressEnter(editor);
    }).not.toThrow();
    expect(textsOf(editor)).toEqual(['aa', 'bb', '']);
  });
});

describe('Enter on a selection the caret did not make', () => {
  // Round 2 of the implementation adversary, reported by five reviewers
  // independently. Dropping the `!selectionEmpty` guard let the list's Enter
  // claim the key on selection kinds `document-enter.ts` answers for: a
  // whole-document selection and a node selection each have their own handler
  // there, and neither is reached once the block under the anchor is a list
  // item.

  it('appends a block on a whole-document selection, leaving the text', () => {
    const editor = open([
      { type: 'bulletListItem', content: 'shopping list' },
      { type: 'bulletListItem', content: 'milk' },
      { type: 'paragraph', content: 'note' },
    ]);
    const view = editor.prosemirrorView!;
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));

    expect(() => { pressEnter(editor); }).not.toThrow();
    expect(textsOf(editor)).toEqual(['shopping list', 'milk', 'note', '']);
  });

  it('opens a block after a node-selected list item, leaving that item whole', () => {
    const editor = open([
      { type: 'bulletListItem', content: 'aa' },
      { type: 'paragraph', content: 'bb' },
    ]);
    const view = editor.prosemirrorView!;
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (at === -1 && node.type.name === 'blockContainer') at = pos;
      return at === -1;
    });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));

    expect(() => { pressEnter(editor); }).not.toThrow();
    expect(typesOf(editor)).toEqual(['bulletListItem', 'paragraph', 'paragraph']);
    expect(textsOf(editor)).toEqual(['aa', '', 'bb']);
  });

  it('replaces what is selected when the selection opens in an empty item', () => {
    const editor = open([
      { type: 'bulletListItem', content: '' },
      { type: 'paragraph', content: 'keep me' },
    ]);
    const view = editor.prosemirrorView!;
    // From inside the empty item to the middle of the paragraph, the way a
    // drag downwards makes it.
    let from = -1;
    let to = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'bulletListItem') from = pos + 1;
      if (node.type.name === 'paragraph' && node.textContent === 'keep me') to = pos + 5;
      return true;
    });
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.between(view.state.doc.resolve(from), view.state.doc.resolve(to)),
      ),
    );

    expect(() => { pressEnter(editor); }).not.toThrow();
    // The run that was highlighted is gone, which is what Enter over a
    // selection does everywhere else.
    expect(textsOf(editor).join('|')).not.toContain('keep');
  });
});

describe('Enter over a selected inline stand-in', () => {
  it('leaves the line as it was and opens nothing after it', () => {
    // Content another build wrote renders as a stand-in the user can click,
    // and a click on an inline atom selects it. That is a selection inside a
    // line, so Enter means what it means inside a line — the branch that
    // opens a block after the whole container answers a selected BLOCK.
    const editor = open([{ type: 'paragraph', content: 'one two' }], [
      documentFallbackExtension(),
    ]);
    const view = editor.prosemirrorView!;
    const inline = view.state.schema.nodes['unsupportedInline']!;
    const at = textblocks(view.state.doc)[0]!.start + 3;
    view.dispatch(
      view.state.tr.insert(at, inline.create({ originalName: 'newerInline' })),
    );
    view.dispatch(
      view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)),
    );

    pressEnter(editor);

    // Measured: nothing moves. The line keeps its text and its stand-in, and
    // no block is opened after it — which is what the branch below was doing
    // for every node selection, stray block and all.
    const blocks = editor.document as unknown as { type: string }[];
    expect(blocks).toHaveLength(1);
    expect(editor.prosemirrorState.doc.textContent).toBe('one two');
    let standIns = 0;
    editor.prosemirrorState.doc.descendants((node) => {
      if (node.type.name === 'unsupportedInline') standIns += 1;
      return true;
    });
    expect(standIns, 'the stand-in is still there').toBe(1);
  });
});
