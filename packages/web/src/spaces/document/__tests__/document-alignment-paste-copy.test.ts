// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: HTML's `text-align: left` and `right` name sides of the screen.
 * The document stores `right` for the right one and `screen-left` for the left
 * one, and `left` for a line never aligned, which stands at the side its words
 * start at. A line stands on the same side in both programs, both ways.
 */

import { CellSelection } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it } from 'vitest';

import { readTransfer, transferOf, type ReadBlock } from '@web/spaces/document/document-paste-read';
import { open as openBody, pasteFormats, select, unmountAll, written, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { ARABIC } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

const WORDS = ARABIC.lead;
const MORE = ARABIC.below;

/**
 * Each line's stored alignment, by its words.
 * @param blocks - Blocks as the block API hands them.
 * @returns The alignments, tables and nested blocks included.
 */
function alignments(blocks: readonly ReadBlock[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const block of blocks) {
    const words = Array.isArray(block.content) ? (block.content as { text?: string }[]).map((piece) => piece.text ?? '').join('').trim() : '';
    if (words !== '') out[words] = block.props?.['textAlignment'];
    Object.assign(out, alignments(block.children ?? []));
  }
  return out;
}

/**
 * The alignments web content is read with.
 * @param html - The HTML on the clipboard.
 * @returns They, by each line's words.
 */
function read(html: string): Record<string, unknown> {
  const { editor } = openBody([{ type: 'paragraph' }]);
  const { source } = readTransfer(editor as never, transferOf('text/html', html), () => true);
  if (source.kind !== 'blocks') throw new Error('read as our own copy');
  return alignments(source.blocks);
}

describe('pasting a line whose words read right to left', () => {
  it.each([
    ['Word', `<html xmlns:w="urn:schemas-microsoft-com:office:word"><body><!--StartFragment--><p class=MsoNormal dir=RTL style='text-align:right;direction:rtl;unicode-bidi:embed'><span lang=AR-SA>${WORDS}</span></p><!--EndFragment--></body></html>`],
    ['Google Docs', `<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="rtl" style="line-height:1.38;text-align: right;margin-top:0pt;"><span style="font-size:11pt;">${WORDS}</span></p></b>`],
    ['a page that writes no direction', `<p style="text-align: right">${WORDS}</p>`],
  ])('keeps it at the right as %s writes it', (_program, html) => {
    expect(read(html)).toEqual({ [WORDS]: 'right' });
  });

  it.each([
    ['at the left', `<p dir="rtl" style="text-align: left">${WORDS}</p>`, 'screen-left'],
    ['in the middle', `<p dir="rtl" style="text-align: center">${WORDS}</p>`, 'center'],
    ['justified', `<p dir="rtl" style="text-align: justify">${WORDS}</p>`, 'justify'],
    ['where it starts, with no alignment', `<p dir="rtl">${WORDS}</p>`, 'left'],
  ])('keeps it %s', (_where, html, stored) => {
    expect(read(html)).toEqual({ [WORDS]: stored });
  });

  it('reads it by its first letter, past a number and a mark', () => {
    expect(read(`<p style="text-align: left">12 — «${WORDS}» in 4K</p>`)).toEqual({ [`12 — «${WORDS}» in 4K`]: 'screen-left' });
  });

  it('keeps a heading and list items at the right, each by its own words', () => {
    expect(
      read(
        `<h2 dir="rtl" style="text-align: right">${WORDS}</h2>` +
          `<ul><li style="text-align: right">${MORE}<ul><li style="text-align: right">nested</li></ul></li>` +
          `<li style="text-align: right">item<ul><li style="text-align: right">${ARABIC.a1}</li></ul></li></ul>`,
      ),
    ).toEqual({ [WORDS]: 'right', [MORE]: 'right', nested: 'right', item: 'right', [ARABIC.a1]: 'right' });
  });

  it('keeps a heading and list items at the left, each by its own words', () => {
    expect(
      read(
        `<h2 dir="rtl" style="text-align: left">${WORDS}</h2>` +
          `<ul><li style="text-align: left">${MORE}<ul><li style="text-align: left">nested</li></ul></li>` +
          `<li style="text-align: left">item<ul><li style="text-align: left">${ARABIC.a1}</li></ul></li></ul>`,
      ),
    ).toEqual({ [WORDS]: 'screen-left', [MORE]: 'screen-left', nested: 'left', item: 'left', [ARABIC.a1]: 'screen-left' });
  });

  it('keeps the lines of a table’s cells on their sides', () => {
    expect(
      read(
        `<table dir="rtl"><tr><td><p style="text-align: right">${ARABIC.a1}</p></td><td><p style="text-align: right">words</p></td></tr>` +
          `<tr><td><p style="text-align: left">${ARABIC.a2}</p></td><td><p style="text-align: center">${ARABIC.b2}</p></td></tr></table>`,
      ),
    ).toEqual({ [ARABIC.a1]: 'right', words: 'right', [ARABIC.a2]: 'screen-left', [ARABIC.b2]: 'center' });
  });

  it('keeps it at the right beside a picture', () => {
    expect(read(`<p dir="rtl" style="text-align: right">${WORDS}</p><p><img src="https://e.example/a.png"></p>`)).toEqual({ [WORDS]: 'right' });
  });
});

describe('pasting a line whose words read left to right', () => {
  it.each([
    ['', 'right'],
    ['', 'left'],
    ['', 'center'],
    ['', 'justify'],
    // Written inside an Arabic document: its own words decide, as they do in the body.
    [' dir="rtl"', 'right'],
  ])('stores its alignment as written (<p%s>, %s)', (dir, side) => {
    expect(read(`<p${dir} style="text-align: ${side}">words</p>`)).toEqual({ words: side });
  });
});

/**
 * Copies a whole body.
 * @param blocks - Its blocks.
 * @returns What the copy wrote.
 */
function copied(blocks: unknown[]): Record<string, string> {
  const { editor } = openBody(blocks);
  const ends: number[] = [];
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (node.isTextblock) ends.push(pos + 1, pos + 1 + node.content.size);
  });
  select(editor, ends[0]!, ends.at(-1));
  return written(editor.prosemirrorView.dom, 'copy');
}

/**
 * The `text-align` a line is written with, on its own element or on its list item's.
 * @param html - The HTML.
 * @param words - The line's words.
 * @returns It, or an empty string.
 */
function side(html: string, words: string): string {
  const line = [...new DOMParser().parseFromString(html, 'text/html').body.querySelectorAll<HTMLElement>('p, h1, h2, h3')].find((el) =>
    el.textContent!.includes(words),
  )!;
  return line.style.textAlign || (line.closest('li')?.style.textAlign ?? '');
}

/** A line of each alignment in each direction, then lines of other kinds and one in a table. */
const ALIGNED = [
  { type: 'paragraph', content: WORDS, props: { textAlignment: 'right' } },
  { type: 'paragraph', content: MORE },
  { type: 'paragraph', content: ARABIC.a2, props: { textAlignment: 'screen-left' } },
  { type: 'paragraph', content: ARABIC.a1, props: { textAlignment: 'center' } },
  { type: 'paragraph', content: ARABIC.b1, props: { textAlignment: 'justify' } },
  { type: 'paragraph', content: 'at the right', props: { textAlignment: 'right' } },
  { type: 'paragraph', content: 'at the left', props: { textAlignment: 'screen-left' } },
  { type: 'paragraph', content: 'never aligned' },
  { type: 'paragraph', content: 'end' },
];

describe('the HTML our copy writes for other programs', () => {
  it('names the side of the screen each line stands on', () => {
    const html = copied(ALIGNED)['text/html']!;

    expect(side(html, WORDS)).toBe('right');
    expect(side(html, MORE)).toBe('right');
    expect(side(html, ARABIC.a2)).toBe('left');
    expect(side(html, ARABIC.a1)).toBe('center');
    expect(side(html, ARABIC.b1)).toBe('justify');
    expect(side(html, 'at the right')).toBe('right');
    expect(side(html, 'at the left')).toBe('left');
    expect(side(html, 'never aligned')).toBe('');
    expect(html).not.toContain('screen-left');
  });

  it.each(['heading', 'bulletListItem'])('names it for a %s', (type) => {
    const html = copied([
      { type, content: WORDS, props: { textAlignment: 'right' } },
      { type, content: MORE },
      { type, content: ARABIC.a2, props: { textAlignment: 'screen-left' } },
      { type, content: 'words', props: { textAlignment: 'right' } },
      { type, content: 'more', props: { textAlignment: 'screen-left' } },
    ])['text/html']!;

    expect([WORDS, MORE, ARABIC.a2, 'words', 'more'].map((line) => side(html, line))).toEqual(['right', 'right', 'left', 'right', 'left']);
    expect(html).not.toContain('screen-left');
  });

  it('names it for a line that starts with a formula, by its first word', () => {
    const line = { type: 'paragraph', content: [{ type: 'math', props: { source: 'x^2' } }, ` ${WORDS}`] };

    expect(side(copied([line, { type: 'paragraph', content: 'end' }])['text/html']!, WORDS)).toBe('right');
  });

  it('names it for the lines of a table’s cells', () => {
    const cell = (content: string, textAlignment: string): { blocks: unknown[] } => ({ blocks: [{ type: 'paragraph', content, props: { textAlignment } }] });
    const html = copied([
      { type: 'paragraph', content: 'over' },
      tableBlock({ rows: [{ cells: [cell(ARABIC.a1, 'right'), cell(ARABIC.b1, 'left'), cell(ARABIC.a2, 'screen-left'), cell('words', 'right'), cell('more', 'screen-left')] }] }),
      { type: 'paragraph', content: 'under' },
    ])['text/html']!;

    expect([ARABIC.a1, ARABIC.b1, ARABIC.a2, 'words', 'more'].map((line) => side(html, line))).toEqual(['right', 'right', 'left', 'right', 'left']);
    expect(html).not.toContain('screen-left');
  });

  it('is read back with every line on the side it stood on', () => {
    expect(read(copied(ALIGNED)['text/html']!)).toEqual({
      [WORDS]: 'right',
      // Never aligned, so its words put it at the right, which the HTML has to name.
      [MORE]: 'right',
      [ARABIC.a2]: 'screen-left',
      [ARABIC.a1]: 'center',
      [ARABIC.b1]: 'justify',
      'at the right': 'right',
      // The left is where its words start.
      'at the left': 'left',
      'never aligned': 'left',
      end: 'left',
    });
  });
});

describe('our own copy pasted into a body', () => {
  /** The stored alignment of each line of {@link ALIGNED}. */
  const STORED = Object.fromEntries(ALIGNED.map(({ content, props }) => [content, props?.textAlignment ?? 'left']));

  it('keeps every stored alignment', () => {
    const formats = copied(ALIGNED);
    const editor: Editor = openBody([{ type: 'paragraph' }]).editor;
    select(editor, 3);

    pasteFormats(editor, formats);

    expect(alignments(editor.document as unknown as ReadBlock[])).toEqual(STORED);
  });

  it('keeps that of every line in a table’s cells', () => {
    const cells = ALIGNED.map((line) => ({ blocks: [line] }));
    const formats = copied([{ type: 'paragraph', content: 'over' }, tableBlock({ rows: [{ cells }] }), { type: 'paragraph', content: 'under' }]);
    const editor: Editor = openBody([{ type: 'paragraph' }]).editor;
    select(editor, 3);

    pasteFormats(editor, formats);

    expect(alignments(editor.document as unknown as ReadBlock[])).toEqual({ over: 'left', ...STORED, under: 'left' });
  });
});

describe('our own copy that comes back as its HTML and plain text alone', () => {
  /** A block as it was read: its kind, its words, its alignment and what is under it. */
  interface Shape {
    readonly type: string;
    readonly words?: string;
    readonly at?: unknown;
    readonly under?: readonly Shape[];
  }

  /**
   * What the user sees of some blocks.
   * @param blocks - The blocks.
   * @returns It.
   */
  function shapes(blocks: readonly ReadBlock[]): Shape[] {
    return blocks.map(({ type, content, props, children = [] }) => ({
      type,
      ...(Array.isArray(content) && { words: (content as { text?: string }[]).map((piece) => piece.text ?? '').join(''), at: props?.['textAlignment'] }),
      ...(children.length > 0 && { under: shapes(children) }),
    }));
  }

  /**
   * Reads a clipboard another browser or program kept the HTML and the plain text of.
   * @param formats - What was copied.
   * @returns The blocks it is read as.
   */
  function readKept(formats: Readonly<Record<string, string>>): Shape[] {
    const kept: Record<string, string> = { 'text/html': formats['text/html']!, 'text/plain': formats['text/plain']! };
    const { editor } = openBody([{ type: 'paragraph' }]);
    const { source } = readTransfer(editor as never, { types: Object.keys(kept), getData: (format: string) => kept[format] ?? '' }, () => true);
    if (source.kind !== 'blocks') throw new Error('read as our own copy');
    return shapes(source.blocks);
  }

  const line = (content: string, textAlignment = 'left', type = 'paragraph'): Record<string, unknown> => ({ type, content, props: { textAlignment } });

  it('keeps words that look like Markdown as they were typed', () => {
    const typed = ['1. first', '# not a heading', 'use *stars* and __init__ and [x](y)'];

    expect(readKept(copied(typed.map((words) => line(words))))).toEqual(typed.map((words) => ({ type: 'paragraph', words, at: 'left' })));
  });

  it('keeps the alignments of lines copied with a list', () => {
    expect(
      readKept(copied([line('title', 'center', 'heading'), line(WORDS, 'right'), line(MORE, 'screen-left'), line('one', 'left', 'bulletListItem'), line('two', 'left', 'bulletListItem'), line('end', 'right')])),
    ).toEqual([
      { type: 'heading', words: 'title', at: 'center' },
      { type: 'paragraph', words: WORDS, at: 'right' },
      { type: 'paragraph', words: MORE, at: 'screen-left' },
      { type: 'bulletListItem', words: 'one', at: 'left' },
      { type: 'bulletListItem', words: 'two', at: 'left' },
      { type: 'paragraph', words: 'end', at: 'right' },
    ]);
  });

  it('keeps those of the lines in a table, and the blocks of its cells', () => {
    const table = tableBlock({
      rows: [
        { cells: [{ blocks: [line('h', 'center')] }, { blocks: [line(WORDS, 'right')] }] },
        { cells: [{ blocks: [line('a', 'right')] }, { blocks: [line(MORE, 'screen-left')] }] },
      ],
      headerRows: 1,
    });
    const read = readKept(copied([line('over'), table, line('under', 'right')]));

    expect(read.map(({ type }) => type)).toEqual(['paragraph', 'docTable', 'paragraph']);
    expect(read.at(-1)).toMatchObject({ words: 'under', at: 'right' });
    const lines = (blocks: readonly Shape[]): Shape[] => blocks.flatMap((block) => (block.under === undefined ? [block] : lines(block.under)));
    expect(lines([read[1]!])).toEqual([
      { type: 'paragraph', words: 'h', at: 'center' },
      { type: 'paragraph', words: WORDS, at: 'right' },
      { type: 'paragraph', words: 'a', at: 'right' },
      { type: 'paragraph', words: MORE, at: 'screen-left' },
    ]);
  });

  it('keeps those of selected cells', () => {
    const { editor } = openBody([tableBlock({ rows: [{ cells: ['h1', 'h2'] }, { cells: [{ blocks: [line('a', 'right')] }, { blocks: [line('1. b', 'center')] }] }], headerRows: 1 })]);
    const view = editor.prosemirrorView;
    const cells: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (/^docTable(?:Cell|Header)$/.test(node.type.name)) cells.push(pos);
    });
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cells[0]!, cells.at(-1))));
    view.focus();

    const [table, ...rest] = readKept(written(view.dom, 'copy'));

    expect(rest).toEqual([]);
    expect(JSON.stringify(table)).toContain('{"type":"paragraph","words":"a","at":"right"}');
    expect(JSON.stringify(table)).toContain('{"type":"paragraph","words":"1. b","at":"center"}');
  });

  it('reads another program’s Markdown as Markdown, whatever its HTML says', () => {
    const plain = '# Title\n\n1. first\n2. second';

    expect(readKept({ 'text/html': `<pre style="text-align: right">${plain}</pre>`, 'text/plain': plain })).toMatchObject([
      { type: 'heading', words: 'Title' },
      { type: 'numberedListItem', words: 'first' },
      { type: 'numberedListItem', words: 'second' },
    ]);
  });
});
