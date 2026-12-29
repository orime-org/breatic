// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1314 design §5.5: whole columns selected and something put in their
 * place, however it comes in. The column the selection starts in stays and
 * takes it, as a whole cell does; only a delete or a cut takes it away.
 */

import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state';

import { BodyEdgeSelection, bodyEdgeNeedsTakeover, type BodyEdge } from '@web/spaces/document/document-body-edge-selection';
import { columnsBlock, para, shapeOf } from '@web/spaces/document/__tests__/column-fixtures';
import { open, OURS, paste, pasteFormats, positionOf, settled, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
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

/**
 * Text the browser inserts with no key, as an emoji picker does.
 * @param editor - The editor.
 * @returns Whether the editor took it, leaving the browser nothing to insert.
 */
const picked = (editor: Editor): boolean => {
  const input = new InputEvent('beforeinput', { inputType: 'insertText', data: 'N', bubbles: true, cancelable: true });
  editor.prosemirrorView!.dom.dispatchEvent(input);
  return input.defaultPrevented;
};

/** Every way something comes in, and how what came in reads. */
const WAYS: [string, (editor: Editor) => void, string][] = [
  ['a typed letter', typed, 'N'],
  ['an input method', (editor) => {
    const view = editor.prosemirrorView!;
    view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    view.dispatch(view.state.tr.insertText('N'));
  }, 'N'],
  ['text with no key', picked, 'N'],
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
      // However long the change takes between making way and putting in.
      manager.captureTimeout = 0;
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

const picture = { type: 'image', props: { url: `${OURS}p.png` } };
const code = (content: string): unknown => ({ type: 'codeBlock', content });

/**
 * Every line of the body with its type, quote and words, the caret as `|`.
 * @param editor - The editor.
 * @returns The lines.
 */
const linesOf = (editor: Editor): string[] => {
  const { doc, selection } = editor.prosemirrorView!.state;
  const lines: string[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const words = node.textBetween(0, node.content.size, '', '\n');
    const at = selection.empty && selection.$from.parent === node ? selection.from - pos - 1 : -1;
    lines.push(`${node.type.name === 'paragraph' ? '' : `${node.type.name}:`}${node.attrs['quoted'] === true ? '>' : ''}${at < 0 ? words : `${words.slice(0, at)}|${words.slice(at)}`}`);
    return false;
  });
  return lines;
};

/**
 * Opens a body, selects in it, puts something in and takes it back with one undo.
 * @param blocks - The body.
 * @param select - The selection.
 * @param act - What comes in.
 * @returns The lines once it came in.
 */
const after = async (blocks: readonly unknown[], select: (editor: Editor) => Selection, act: (editor: Editor) => void): Promise<string[]> => {
  const { editor, manager } = open([...blocks]);
  await settled();
  const view = editor.prosemirrorView!;
  const before = view.state.doc;
  manager.clear();
  view.dispatch(view.state.tr.setSelection(select(editor)));
  view.focus();
  act(editor);
  await settled();
  const lines = linesOf(editor);
  view.state.doc.check();
  manager.undo();
  expect(view.state.doc.toString()).toBe(before.toString());
  unmountAll();
  return lines;
};

/**
 * A selection from words to words.
 * @param first - The words it starts in.
 * @param at - How far into them.
 * @param last - The words it ends in.
 * @param to - How far into them.
 * @returns What builds it.
 */
const between = (first: string, at: number, last: string, to: number) => (editor: Editor): Selection =>
  TextSelection.create(editor.prosemirrorView!.state.doc, positionOf(editor, first, at), positionOf(editor, last, to));

describe('text the browser inserts with no key, over a selection across lines', () => {
  it.each([
    ['the words of two columns', [columnsBlock(['LLaaaa'], ['eeeeRR'])], between('LLaaaa', 2, 'eeeeRR', 4), ['LLN|', 'RR']],
    ['a column and part of the code in the next', [columnsBlock(['bbbb'], ['aaaa'], { blocks: [code('eeeeRR')] })], between('aaaa', 0, 'eeeeRR', 4), ['bbbb', 'codeBlock:N|RR']],
    ['a table and part of a column', [table('aaaa', 'gggg'), columnsBlock(['cccc'], ['eeeeRR'])], between('aaaa', 0, 'eeeeRR', 4), ['N|', 'RR']],
    ['two lines of the body', [para('LLaaaa'), para('eeeeRR')], between('LLaaaa', 2, 'eeeeRR', 4), ['LLN|RR']],
    ['a picture at the start and a line', [picture, para('eeee'), para('zzzz')], (editor: Editor): Selection => BodyEdgeSelection.create(editor.prosemirrorView!.state.doc, positionOf(editor, 'eeee', 4), 'start'), ['N|', 'zzzz']],
    ['a line and a picture at the end', [para('tttt'), para('aaaa'), picture], (editor: Editor): Selection => BodyEdgeSelection.create(editor.prosemirrorView!.state.doc, positionOf(editor, 'aaaa', 0), 'end'), ['tttt', 'N|']],
  ] as const)('goes over %s as a typed letter does', async (_what, blocks, select, left) => {
    expect(await after(blocks, select, typed)).toEqual(left);
    expect(await after(blocks, select, (editor) => { expect(picked(editor)).toBe(true); })).toEqual(left);
  });

  it('is left to the browser in one line', () => {
    const { editor } = open([para('LLaaaa')]);
    const view = editor.prosemirrorView!;
    view.dispatch(view.state.tr.setSelection(between('LLaaaa', 2, 'LLaaaa', 6)(editor)));
    view.focus();
    expect(picked(editor)).toBe(false);
  });

  it('writes nothing over a selected picture, as a typed letter does not', async () => {
    const { editor } = open([para('tttt'), picture, para('aaaa')]);
    await settled();
    const view = editor.prosemirrorView!;
    const before = view.state.doc;
    let at = -1;
    before.descendants((node, pos) => { if (node.type.name === 'image') at = pos; });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(before, at)));
    view.focus();
    expect(picked(editor)).toBe(true);
    expect(view.state.doc.eq(before)).toBe(true);
  });
});

describe('something put in place of a selection from the start of the body', () => {
  it.each([
    ['a picture and a line', [picture, para('eeee'), para('zzzz')]],
    ['a divider and a line', [{ type: 'divider' }, para('eeee'), para('zzzz')]],
    ['an empty line and a line', [para(''), para('eeee'), para('zzzz')]],
    ['a picture and columns', [picture, columnsBlock(['bbbb'], ['eeee']), para('zzzz')]],
  ])('over %s stays ahead of the line behind', async (_what, blocks) => {
    const reads: Record<string, string[]> = { 'two pasted lines': ['N', 'M|'], Enter: ['', '|'] };
    for (const [way, act] of WAYS) {
      // A pasted block leaves the caret by its own kind; Shift+Enter has no line to break here.
      if (/table|picture|Shift/.test(way)) continue;
      const lines = await after(blocks, (editor) => BodyEdgeSelection.create(editor.prosemirrorView!.state.doc, positionOf(editor, 'eeee', 4), 'start'), act);
      expect([way, lines]).toEqual([way, [...(reads[way] ?? ['N|']), 'zzzz']]);
    }
  });
});

/** Every way something comes in that a line of words can take, and how what came in reads. */
const LINE_WAYS: [string, (editor: Editor) => void, string[]][] = [
  ...WAYS.filter(([way]) => !/table|picture|Shift|two|Enter/.test(way)).map(([way, act]): [string, (editor: Editor) => void, string[]] => [way, act, ['N']]),
  ['one line of plain text', (editor) => { pasteFormats(editor, { 'text/plain': 'N' }); }, ['N']],
  ['two pasted lines', (editor) => { paste(editor, '<p>N</p><p>M</p>', 'N\nM'); }, ['N', 'M']],
  ['Enter', (editor) => { press(editor, { key: 'Enter' }); }, ['', '']],
];

/**
 * A body as nested text, its columns, tables and nesting shown.
 * @param editor - The editor.
 * @returns The text.
 */
const structureOf = (editor: Editor): string => editor.prosemirrorView!.state.doc.toString();

describe('something put in place of a selection reaching an edge of the body', () => {
  const heading = { type: 'heading', props: { level: 2 }, content: 'next' };
  it.each<[string, unknown[], BodyEdge, string, number, string[], string[]]>([
    ['a table above a heading', [table('aaaa', 'gggg'), heading], 'start', 'gggg', 4, [], ['heading:next']],
    ['a table above code', [table('aaaa', 'gggg'), code('next')], 'start', 'gggg', 4, [], ['codeBlock:next']],
    ['columns above a line', [columnsBlock(['aaaa'], ['bbbb']), para('next')], 'start', 'bbbb', 4, [], ['next']],
    ['the first of two columns', [columnsBlock(['aaaa'], ['bbbb']), para('next')], 'start', 'aaaa', 4, [], ['bbbb', 'next']],
    ['a table under a line', [para('top'), table('aaaa', 'gggg')], 'end', 'aaaa', 0, ['top'], []],
    ['a table under code', [code('top'), table('aaaa', 'gggg')], 'end', 'aaaa', 0, ['codeBlock:top'], []],
    ['columns under code', [code('top'), columnsBlock(['aaaa'], ['bbbb'])], 'end', 'aaaa', 0, ['codeBlock:top'], []],
    ['a table and an empty line, all a column holds', [para('top'), columnsBlock(['bbbb'], { blocks: [table('aaaa', 'gggg'), para('')] } as never)], 'end', 'aaaa', 0, ['top', 'bbbb'], []],
    ['the last column and a picture', [para('top'), columnsBlock(['bbbb'], ['aaaa']), picture], 'end', 'aaaa', 0, ['top', 'bbbb'], []],
  ])('over %s stands in a line of its own', async (_what, blocks, edge, word, at, ahead, behind) => {
    for (const [way, act, reads] of LINE_WAYS) {
      const lines = await after(blocks, (editor) => BodyEdgeSelection.create(editor.prosemirrorView!.state.doc, positionOf(editor, word, at), edge), act);
      expect([way, lines.map((line) => line.replace('|', ''))]).toEqual([way, [...ahead, ...reads, ...behind]]);
    }
  });

  const word = fc.constantFrom('a', 'bb', 'ccc');
  const plainBlock = fc.oneof(word.map(para), fc.constant(para('')), fc.constant(picture), fc.constant({ type: 'divider' }), word.map(code),
    word.map((content) => ({ type: 'heading', props: { level: 2 }, content })), fc.tuple(word, word).map(([a, b]) => table(a, b)));
  const anyBlock = fc.oneof(plainBlock, fc.tuple(plainBlock, plainBlock, plainBlock).map(([a, b, c]) => columnsBlock({ blocks: [a] } as never, { blocks: [b, c] } as never)),
    fc.tuple(word, plainBlock).map(([content, child]) => ({ type: 'bulletListItem', content, children: [child] })), word.map((content) => ({ ...picture, children: [para(content)] })));

  it('lands where a typed letter does, however it comes in', { timeout: 120_000 }, async () => {
    await fc.assert(fc.asyncProperty(fc.array(anyBlock, { minLength: 1, maxLength: 4 }), fc.constantFrom<BodyEdge>('start', 'end'), fc.nat(), fc.constantFrom(0, 0.5, 1), async (blocks, edge, line, share) => {
      /**
       * Puts something in over the selection of a freshly opened body.
       * @param act - What comes in.
       * @returns The body then, or null where no selection reaches this edge.
       */
      const read = async (act: (editor: Editor) => void): Promise<string | null> => {
        const { editor, manager } = open([...blocks]);
        await settled();
        const view = editor.prosemirrorView!;
        const lines: [number, number][] = [];
        view.state.doc.descendants((node, pos) => { if (node.isTextblock) lines.push([pos + 1, node.content.size]); });
        if (lines.length === 0 || !bodyEdgeNeedsTakeover(view.state.doc, edge)) return null;
        const [from, size] = lines[line % lines.length]!;
        view.dispatch(view.state.tr.setSelection(BodyEdgeSelection.create(view.state.doc, from + Math.floor(size * share), edge)));
        view.focus();
        const before = structureOf(editor);
        manager.clear();
        act(editor);
        await settled();
        const now = structureOf(editor);
        view.state.doc.check();
        manager.undo();
        expect(structureOf(editor)).toBe(before);
        unmountAll();
        return now;
      };
      const letter = await read(typed);
      if (letter === null) return;
      // The line the letter went into, up to it.
      const ahead = letter.slice(0, letter.indexOf('N'));
      for (const [way, act, reads] of LINE_WAYS) {
        const now = await read(act);
        if (reads.length === 1) expect([way, now]).toEqual([way, letter]);
        else if (reads[0] === 'N') expect([way, now!.startsWith(`${ahead}N`)]).toEqual([way, true]);
      }
      const split = await read((editor) => { press(editor, { key: 'Enter' }); typed(editor); });
      expect(split!.startsWith(ahead.replace(/\("$/, ''))).toBe(true);
      expect(split!.length).toBeGreaterThan(letter.length);
    }), { numRuns: 60 });
  });
});

describe('plain lines pasted over a selection that ends in code', () => {
  it.each([
    ['a whole column', [columnsBlock(['bbbb'], ['aaaa'], { blocks: [code('eeeeRR')] })], ['bbbb', 'codeBlock:N\nM|RR']],
    ['the first of two columns', [columnsBlock(['aaaa'], { blocks: [code('eeeeRR')] })], ['codeBlock:N\nM|RR']],
    ['a line of the body', [para('top'), para('aaaa'), code('eeeeRR')], ['top', 'codeBlock:N\nM|RR']],
  ])('from %s go into the code left', async (_what, blocks, left) => {
    expect(await after(blocks, between('aaaa', 0, 'eeeeRR', 4), (editor) => { pasteFormats(editor, { 'text/plain': 'N\nM' }); })).toEqual(left);
  });
});

describe('Enter over the words of a quoted line and of what is in the next column', () => {
  it.each([
    ['a heading', { type: 'heading', props: { level: 2, quoted: true }, content: 'aaaa' }],
    ['a coloured, centred line', { type: 'paragraph', props: { quoted: true, backgroundColor: 'red', textAlignment: 'center' }, content: 'aaaa' }],
  ])('opens another of %s, as in the body', async (_what, line) => {
    for (const blocks of [[columnsBlock({ blocks: [para('bbbb'), line] }, ['eeee', 'ffff'])], [para('bbbb'), line, para('eeee'), para('ffff')]]) {
      const { editor } = open(blocks);
      await settled();
      const view = editor.prosemirrorView!;
      view.dispatch(view.state.tr.setSelection(between('aaaa', 0, 'eeee', 4)(editor)));
      view.focus();
      press(editor, { key: 'Enter' });
      const empty: unknown[] = [];
      view.state.doc.descendants((node) => { if (node.isTextblock && node.content.size === 0) empty.push({ type: node.type.name, ...node.attrs }); });
      expect(empty).toHaveLength(2);
      expect(empty[1]).toEqual(empty[0]);
      expect(empty[0]).toMatchObject({ type: line.type, ...line.props });
    }
  });
});

describe('something pasted over a selected picture', () => {
  const shapeAfter = async (behind: unknown, act: (editor: Editor) => void): Promise<string[]> => {
    const { editor } = open([para('top'), picture, behind]);
    await settled();
    const view = editor.prosemirrorView!;
    let at = -1;
    view.state.doc.descendants((node, pos) => { if (at < 0 && node.type.name === 'image') at = pos; });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
    view.focus();
    act(editor);
    await settled();
    return shapeOf(editor.document as never);
  };

  it('takes the picture\'s place as plain lines, above code', async () => {
    expect(await shapeAfter(code('eeee'), (editor) => { pasteFormats(editor, { 'text/plain': 'N\n\nM' }); })).toEqual(['top', 'N', 'M', 'codeBlock']);
  });

  it.each([
    ['a table, above a table', table('aaaa', 'gggg'), '<table><tr><td>c1</td><td>c2</td></tr></table>', ['top', 'docTable', '¶', 'docTable']],
    ['lines and a table, above a table', table('aaaa', 'gggg'), '<p>N</p><table><tr><td>c1</td></tr></table>', ['top', 'N', 'docTable', '¶', 'docTable']],
  ])('takes the picture\'s place as %s', async (_what, behind, html, left) => {
    expect(await shapeAfter(behind, (editor) => { paste(editor, html, 'c'); })).toEqual(left);
  });

  it('takes the picture\'s place as columns, above columns', async () => {
    const source = open([columnsBlock(['cccc'], ['dddd'])]).editor;
    const html = source.blocksToFullHTML(source.document as never);
    unmountAll();
    expect(await shapeAfter(columnsBlock(['aaaa'], ['eeee']), (editor) => { pasteFormats(editor, { 'blocknote/html': html, 'text/html': html, 'text/plain': 'c' }); })).toEqual(['top', '[cccc|dddd]', '¶', '[aaaa|eeee]']);
  });
});
