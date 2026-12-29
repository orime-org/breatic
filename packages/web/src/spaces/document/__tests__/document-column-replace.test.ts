// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1314 design §5.5: whole columns selected and something put in their
 * place, however it comes in. The column the selection starts in stays and
 * takes it, as a whole cell does; only a delete or a cut takes it away.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { TextSelection } from '@tiptap/pm/state';

import { columnsBlock, para, shapeOf } from '@web/spaces/document/__tests__/column-fixtures';
import { open, OURS, paste, positionOf, settled, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

const press = (editor: Editor, init: KeyboardEventInit): void => {
  editor.prosemirrorView!.dom.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
};

const typed = (editor: Editor): void => {
  const view = editor.prosemirrorView!;
  const { from, to } = view.state.selection;
  const insert = (): ReturnType<typeof view.state.tr.insertText> => view.state.tr.insertText('N');
  if (view.someProp('handleTextInput', (handler) => handler(view, from, to, 'N', insert)) !== true) view.dispatch(insert());
};

/** Every way something comes in, and how what came in reads. */
const WAYS: [string, (editor: Editor) => void, string][] = [
  ['a typed letter', typed, 'N'],
  ['an input method', (editor) => {
    const view = editor.prosemirrorView!;
    view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    view.dispatch(view.state.tr.insertText('N'));
  }, 'N'],
  ['one pasted line', (editor) => { paste(editor, '<p>N</p>', 'N'); }, 'N'],
  ['two pasted lines', (editor) => { paste(editor, '<p>N</p><p>M</p>', 'N\nM'); }, 'N,M'],
  ['a pasted table', (editor) => { paste(editor, '<table><tr><td>c1</td><td>c2</td></tr></table>', 'c'); }, 'docTable,¶'],
  ['a pasted picture', (editor) => { paste(editor, `<img src="${OURS}z.png">`, ''); }, 'image,¶'],
  ['Enter', (editor) => { press(editor, { key: 'Enter' }); }, '¶,¶'],
  ['Shift+Enter', (editor) => { press(editor, { key: 'Enter', shiftKey: true }); }, '\n'],
];

const table = (...cells: unknown[]): unknown => tableBlock({ rows: [{ cells }] } as never);
const formula = { type: 'paragraph', content: [{ type: 'text', text: 'aaaa', styles: {} }, { type: 'math', props: { source: 'x' } }] };

/** What is selected (Shift+Enter over code opens a line under it, `enter-across-blocks.test.ts`), the body, the words it runs from and to, and the body once `X` came in. */
const SELECTIONS: [string, unknown[], string, string, string[]][] = [
  ['all lines of a column', [columnsBlock(['bbbb'], ['aaaa', 'eeee'], ['dddd'])], 'aaaa', 'eeee', ['[bbbb|X|dddd]']],
  ['all lines of the first column', [columnsBlock(['aaaa', 'eeee'], ['dddd'])], 'aaaa', 'eeee', ['[X|dddd]']],
  ['all lines of the last column', [columnsBlock(['dddd'], ['aaaa', 'eeee'])], 'aaaa', 'eeee', ['[dddd|X]']],
  ['two whole columns', [columnsBlock(['bbbb'], ['aaaa'], ['eeee'], ['ffff'])], 'aaaa', 'eeee', ['[bbbb|X|ffff]']],
  ['the first two columns', [columnsBlock(['aaaa'], ['eeee'], ['ffff'])], 'aaaa', 'eeee', ['[X|ffff]']],
  ['the last two columns', [columnsBlock(['ffff'], ['aaaa'], ['eeee'])], 'aaaa', 'eeee', ['[ffff|X]']],
  ['a column that starts with a table', [columnsBlock(['bbbb'], { blocks: [table('aaaa', 'gggg'), para('eeee')] }, ['dddd'])], 'aaaa', 'eeee', ['[bbbb|X|dddd]']],
  ['a column between two tables', [columnsBlock(['bbbb'], { blocks: [table('aaaa', 'gggg'), para('hhhh'), table('iiii', 'eeee')] })], 'aaaa', 'eeee', ['[bbbb|X]']],
  ['a column that starts with a formula', [columnsBlock(['bbbb'], { blocks: [formula, para('eeee')] }, ['dddd'])], 'aaaa', 'eeee', ['[bbbb|X|dddd]']],
  ['a column beside a table', [columnsBlock({ blocks: [table('bbbb', 'gggg')] }, ['aaaa', 'eeee'], ['dddd'])], 'aaaa', 'eeee', ['[docTable|X|dddd]']],
  ['a column that starts with code', [columnsBlock(['bbbb'], { blocks: [{ type: 'codeBlock', content: 'aaaa' }, para('eeee')] }, ['dddd'])], 'aaaa', 'eeee', ['[bbbb|X|dddd]']],
  ['a table under a line to the end of the next column', [columnsBlock({ blocks: [para('bbbb'), table('aaaa', 'gggg')] }, ['eeee'], ['dddd'])], 'aaaa', 'eeee', ['[bbbb,X|dddd]']],
];

describe('something put in place of whole columns', () => {
  it.each(SELECTIONS.flatMap(([what, blocks, first, last, left]) => WAYS.filter(([way]) => !(way === 'Shift+Enter' && what.endsWith('code'))).map(([way, act, reads]) => [what, way, blocks, first, last, act, left.map((block) => block.replace('X', reads))] as const)))('over %s keeps the column for %s, and one undo takes it back', async (_what, _way, blocks, first, last, act, left) => {
    for (const back of [false, true]) {
      const { editor, manager } = open([...blocks]);
      await settled();
      const view = editor.prosemirrorView!;
      const before = shapeOf(editor.document as never);
      manager.clear();
      const ends = [positionOf(editor, first, 0), positionOf(editor, last, last.length)] as const;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, ends[back ? 1 : 0], ends[back ? 0 : 1])));
      view.focus();
      act(editor);
      await settled();
      view.state.doc.check();
      expect(shapeOf(editor.document as never)).toEqual(left);
      manager.undo();
      expect(shapeOf(editor.document as never)).toEqual(before);
      unmountAll();
    }
  });
});

describe('something put in place of the words of a line and of what is in the next column', () => {
  const item = { type: 'bulletListItem', content: 'aaaa' };
  const heading = { type: 'heading', props: { level: 2 }, content: 'aaaa' };
  const rest = [columnsBlock(['eeee', 'ffff'], ['gggg'])];

  it.each([
    ['a list item in a column', [columnsBlock({ blocks: [para('bbbb'), item] }, ['eeee', 'ffff'])], 'bulletListItem'],
    ['a list item above columns', [item, ...rest], 'bulletListItem'],
    ['a list item nested in a column', [columnsBlock({ blocks: [{ type: 'bulletListItem', content: 'bbbb', children: [item] }] }, ['eeee', 'ffff'])], 'bulletListItem'],
    ['a heading in a column', [columnsBlock({ blocks: [para('bbbb'), heading] }, ['eeee', 'ffff'])], 'heading'],
    ['a list item in the body above a line', [para('top'), item, para('eeee'), para('z')], 'bulletListItem'],
    ['a heading in the body above a line', [para('top'), heading, para('eeee'), para('z')], 'heading'],
  ] as const)('leaves %s what it is, as in the body', async (what, blocks, type) => {
    for (const [way, act] of WAYS) {
      // Over lines of the body the browser takes the selection away for an input method.
      if (/table|picture/.test(way) || (way === 'an input method' && what.includes('in the body'))) continue;
      const { editor } = open([...blocks]);
      await settled();
      const view = editor.prosemirrorView!;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, positionOf(editor, 'aaaa', 0), positionOf(editor, 'eeee', 4))));
      view.focus();
      act(editor);
      await settled();
      const lines: string[] = [];
      view.state.doc.descendants((node) => { if (node.isTextblock) lines.push(`${node.type.name}:${node.textBetween(0, node.content.size, '', '\n')}`); });
      const at = lines.findIndex((line) => line.startsWith(`${type}:`) && !line.includes('bbbb'));
      expect([way, lines[at]]).toEqual([way, { Enter: `${type}:`, 'Shift+Enter': `${type}:\n` }[way] ?? `${type}:N`]);
      if (way === 'Enter') expect(lines[at + 1]).toBe(`${type}:`);
      unmountAll();
    }
  });
});
