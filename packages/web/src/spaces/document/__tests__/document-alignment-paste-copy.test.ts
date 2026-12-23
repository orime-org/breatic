// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: HTML's `text-align: left` and `right` name sides of the screen,
 * while the document stores `left` for the side a line starts at, the right
 * one for Arabic. Web content is turned over on the way in and our copy's HTML
 * on the way out, so a line stands on the same side in both programs.
 */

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
    expect(read(html)).toEqual({ [WORDS]: 'left' });
  });

  it.each([
    ['at the left', `<p dir="rtl" style="text-align: left">${WORDS}</p>`, 'right'],
    ['in the middle', `<p dir="rtl" style="text-align: center">${WORDS}</p>`, 'center'],
    ['justified', `<p dir="rtl" style="text-align: justify">${WORDS}</p>`, 'justify'],
    ['where it starts, with no alignment', `<p dir="rtl">${WORDS}</p>`, 'left'],
  ])('keeps it %s', (_where, html, stored) => {
    expect(read(html)).toEqual({ [WORDS]: stored });
  });

  it('reads it by its first letter, past a number and a mark', () => {
    expect(read(`<p style="text-align: right">12 — «${WORDS}» in 4K</p>`)).toEqual({ [`12 — «${WORDS}» in 4K`]: 'left' });
  });

  it('keeps a heading and list items at the right, each by its own words', () => {
    expect(
      read(
        `<h2 dir="rtl" style="text-align: right">${WORDS}</h2>` +
          `<ul><li style="text-align: right">${MORE}<ul><li style="text-align: right">nested</li></ul></li>` +
          `<li style="text-align: right">item<ul><li style="text-align: right">${ARABIC.a1}</li></ul></li></ul>`,
      ),
    ).toEqual({ [WORDS]: 'left', [MORE]: 'left', nested: 'right', item: 'right', [ARABIC.a1]: 'left' });
  });

  it('keeps the lines of a table’s cells at the right', () => {
    expect(
      read(
        `<table dir="rtl"><tr><td><p style="text-align: right">${ARABIC.a1}</p></td><td><p style="text-align: right">words</p></td></tr>` +
          `<tr><td><p style="text-align: left">${ARABIC.a2}</p></td><td><p style="text-align: center">${ARABIC.b2}</p></td></tr></table>`,
      ),
    ).toEqual({ [ARABIC.a1]: 'left', words: 'right', [ARABIC.a2]: 'right', [ARABIC.b2]: 'center' });
  });

  it('keeps it at the right beside a picture', () => {
    expect(read(`<p dir="rtl" style="text-align: right">${WORDS}</p><p><img src="https://e.example/a.png"></p>`)).toEqual({ [WORDS]: 'left' });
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
  { type: 'paragraph', content: ARABIC.a1, props: { textAlignment: 'center' } },
  { type: 'paragraph', content: ARABIC.b1, props: { textAlignment: 'justify' } },
  { type: 'paragraph', content: 'at the right', props: { textAlignment: 'right' } },
  { type: 'paragraph', content: 'at the left' },
  { type: 'paragraph', content: 'end' },
];

describe('the HTML our copy writes for other programs', () => {
  it('names the side of the screen each line stands on', () => {
    const html = copied(ALIGNED)['text/html']!;

    expect(side(html, WORDS)).toBe('left');
    expect(side(html, MORE)).toBe('right');
    expect(side(html, ARABIC.a1)).toBe('center');
    expect(side(html, ARABIC.b1)).toBe('justify');
    expect(side(html, 'at the right')).toBe('right');
    expect(side(html, 'at the left')).toBe('');
  });

  it.each(['heading', 'bulletListItem'])('names it for a %s', (type) => {
    const html = copied([{ type, content: WORDS, props: { textAlignment: 'right' } }, { type, content: MORE }, { type, content: 'words', props: { textAlignment: 'right' } }])['text/html']!;

    expect([side(html, WORDS), side(html, MORE), side(html, 'words')]).toEqual(['left', 'right', 'right']);
  });

  it('names it for a line that starts with a formula, by its first word', () => {
    const line = { type: 'paragraph', content: [{ type: 'math', props: { source: 'x^2' } }, ` ${WORDS}`], props: { textAlignment: 'right' } };

    expect(side(copied([line, { type: 'paragraph', content: 'end' }])['text/html']!, WORDS)).toBe('left');
  });

  it('names it for the lines of a table’s cells', () => {
    const cell = (content: string, textAlignment: string): { blocks: unknown[] } => ({ blocks: [{ type: 'paragraph', content, props: { textAlignment } }] });
    const html = copied([
      { type: 'paragraph', content: 'over' },
      tableBlock({ rows: [{ cells: [cell(ARABIC.a1, 'right'), cell(ARABIC.b1, 'left'), cell('words', 'right')] }] }),
      { type: 'paragraph', content: 'under' },
    ])['text/html']!;

    expect([side(html, ARABIC.a1), side(html, ARABIC.b1), side(html, 'words')]).toEqual(['left', 'right', 'right']);
  });

  it('is read back into the alignments it was copied from', () => {
    expect(read(copied(ALIGNED)['text/html']!)).toEqual({
      [WORDS]: 'right',
      [MORE]: 'left',
      [ARABIC.a1]: 'center',
      [ARABIC.b1]: 'justify',
      'at the right': 'right',
      'at the left': 'left',
      end: 'left',
    });
  });
});

describe('our own copy pasted into a body', () => {
  it('keeps every stored alignment', () => {
    const formats = copied(ALIGNED);
    const editor: Editor = openBody([{ type: 'paragraph' }]).editor;
    select(editor, 3);

    pasteFormats(editor, formats);

    expect(alignments(editor.document as unknown as ReadBlock[])).toMatchObject({ [MORE]: 'left', [ARABIC.a1]: 'center', [ARABIC.b1]: 'justify', 'at the right': 'right', 'at the left': 'left' });
    expect(alignments(editor.document as unknown as ReadBlock[])[WORDS]).toBe('right');
  });
});
