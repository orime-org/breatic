// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the plain text a copy or a drag out of the body carries is for
 * people, so it holds the words as they were typed. BlockNote's Markdown
 * writer puts a backslash before a word's own punctuation; that is kept in the
 * Markdown the Agent and an export read, and nowhere else.
 */

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { selectedFragmentToHTML } from '@blocknote/core';
import { CellSelection } from '@tiptap/pm/tables';

import { blocksMarkdown, blocksPlainText, type BlockLike } from '@web/spaces/document/document-table-markdown';
import { open as openBody, positionOf, select, unmountAll, written, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

afterEach(unmountAll);

/** Words as a user types them, each with punctuation Markdown would read. */
const TYPED: readonly string[] = [
  'config_file_name.txt [draft]',
  '1. first ~ 3 * 4',
  '1) first',
  '- dash',
  '+ plus',
  '* star',
  '# not a heading',
  '> not a quote',
  '---',
  '***',
  '`code` and **bold**',
  '<tag> and <!-- note -->',
  'https://example.com/a_b_c?x=[1]',
  'www.a_b.com',
  // Backslashes the user typed, before punctuation and before letters.
  'a\\_b',
  '\\# kept',
  'C:\\\\share',
  'C:\\.git',
];

/**
 * Opens a body.
 * @param blocks - Its blocks.
 * @returns The editor.
 */
function open(blocks: unknown[]): Editor {
  return openBody(blocks).editor;
}

/**
 * Selects from the start of the first line to the end of the last.
 * @param editor - The editor.
 */
function selectAllLines(editor: Editor): void {
  const ends: number[] = [];
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (node.isTextblock) ends.push(pos + 1, pos + 1 + node.content.size);
  });
  select(editor, ends[0]!, ends.at(-1));
}

/**
 * The plain text a copy of every line writes.
 * @param blocks - The body.
 * @returns It.
 */
function copied(blocks: unknown[]): string | undefined {
  const editor = open(blocks);
  selectAllLines(editor);
  return written(editor.prosemirrorView.dom, 'copy')['text/plain'];
}

/**
 * The plain text a drag of one block by its handle carries.
 * @param editor - The editor.
 * @param index - Which block.
 * @returns It.
 */
function draggedByHandle(editor: Editor, index: number): string | undefined {
  const data: Record<string, string> = {};
  const transfer = {
    clearData: (): void => undefined,
    setData: (format: string, value: string): void => {
      data[format] = value;
    },
    setDragImage: (): void => undefined,
    effectAllowed: '',
  };
  const sideMenu = (
    editor as unknown as { getExtension: (name: string) => { blockDragStart: (event: unknown, block: unknown) => void; blockDragEnd: () => void } }
  ).getExtension('sideMenu');
  sideMenu.blockDragStart({ dataTransfer: transfer }, editor.document[index]);
  sideMenu.blockDragEnd();
  return data['text/plain'];
}

describe('the plain text of a copy over several blocks', () => {
  it.each(TYPED)('holds the words as typed: %s', (words) => {
    expect(copied([{ type: 'paragraph', content: words }, { type: 'paragraph', content: 'end' }])).toBe(`${words}\n\nend\n`);
  });

  it.each(['config_file_name.txt [draft]', '1. first ~ 3 * 4', 'ends in #', 'www.a_b.com'])(
    'holds them as typed after a heading’s and a list’s own marks, and in a quote: %s',
    (words) => {
      expect(
        copied([
          { type: 'heading', props: { level: 2 }, content: words },
          { type: 'bulletListItem', content: words },
          { type: 'paragraph', content: words, props: { quoted: true } },
        ]),
      ).toBe(`## ${words}\n\n* ${words}\n\n${words}\n`);
    },
  );

  it('holds a line broken with Shift+Enter as typed', () => {
    expect(copied([{ type: 'paragraph', content: 'file_one\n# file_two' }, { type: 'paragraph', content: 'end' }])).toBe('file_one\n# file_two\n\nend\n');
  });

  it('keeps the marks of bold, inline code and a link round words as typed', () => {
    expect(
      copied([
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'big_one', styles: { bold: true } },
            { type: 'text', text: ' ', styles: {} },
            { type: 'text', text: 'c\\_d', styles: { code: true } },
            { type: 'text', text: ' ', styles: {} },
            { type: 'link', href: 'https://example.com/', content: 'my_link' },
          ],
        },
        { type: 'paragraph', content: 'end' },
      ]),
    ).toBe('**big_one** `c\\_d` [my_link](https://example.com/)\n\nend\n');
  });

  it('leaves a code block’s own backslashes', () => {
    const code = 'a\\_b \\[x\\]\n1\\. x \\\\share';

    expect(copied([{ type: 'codeBlock', content: code }, { type: 'paragraph', content: 'end' }])).toContain(`\n${code}\n`);
  });

  it('parts two formulas with a space', () => {
    expect(
      copied([
        { type: 'paragraph', content: ['x_1 ', { type: 'math', props: { source: 'a_1' } }, { type: 'math', props: { source: 'b' } }, ' y'] },
        { type: 'paragraph', content: 'end' },
      ]),
    ).toBe('x_1 $$a_1$$ $$b$$ y\n\nend\n');
  });

  it('holds any run of punctuation as typed', () => {
    const letter = fc.constantFrom(...'\\\\`*_~[]<>#+-.)(!/|&$a1 ');
    const words = fc.array(letter, { minLength: 1, maxLength: 12 }).map((letters) => letters.join('')).filter((text) => text.trim() === text && !text.includes('  '));

    fc.assert(
      fc.property(words, (text) => {
        expect(copied([{ type: 'paragraph', content: text }, { type: 'paragraph', content: 'end' }])).toBe(`${text}\n\nend\n`);
        unmountAll();
      }),
      { numRuns: 60 },
    );
  });
});

describe('the plain text of a copy inside one block', () => {
  it('holds the words as typed', () => {
    const editor = open([{ type: 'paragraph', content: 'open config_file_name.txt [draft] now' }]);
    select(editor, positionOf(editor, 'config', 0), positionOf(editor, ' now', 0));

    expect(written(editor.prosemirrorView.dom, 'copy')['text/plain']).toBe('config_file_name.txt [draft]\n');
  });
});

describe('the plain text of a drag', () => {
  it('holds the words as typed when a block is dragged by its handle', () => {
    const editor = open([{ type: 'paragraph', content: '1. first [draft]' }, { type: 'paragraph', content: 'a\\_b and C:\\\\share' }]);

    expect(draggedByHandle(editor, 0)).toBe('1. first [draft]\n');
    expect(draggedByHandle(editor, 1)).toBe('a\\_b and C:\\\\share\n');
  });

  it('holds the words as typed when a selection is dragged', () => {
    const editor = open([{ type: 'paragraph', content: 'config_file_name.txt' }, { type: 'paragraph', content: '- dash' }]);
    selectAllLines(editor);

    expect(written(editor.prosemirrorView.dom, 'dragstart')['text/plain']?.trimEnd()).toBe('config_file_name.txt\n\n- dash');
  });
});

describe('the plain text of a table', () => {
  const TABLE = tableBlock({ rows: [{ cells: ['file_name', '[state]'] }, { cells: ['a\\_b', '1. first ~ x'] }], headerRows: 1 });
  const PIPES = '| file_name | [state] |\n| --- | --- |\n| a\\_b | 1. first ~ x |';

  it('holds the cells’ words as typed between its pipes, in a copy of a range over it', () => {
    expect(copied([{ type: 'paragraph', content: 'over_it' }, TABLE, { type: 'paragraph', content: 'under_it' }])?.trimEnd()).toBe(
      `over_it\n\n${PIPES}\n\nunder_it`,
    );
  });

  it('holds them as typed in a copy of its selected cells', () => {
    const editor = open([TABLE]);
    const view = editor.prosemirrorView;
    const cells: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (/^docTable(?:Cell|Header)$/.test(node.type.name)) cells.push(pos);
    });
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cells[0]!, cells.at(-1))));
    // A copy in the body lands while it holds the focus.
    view.focus();

    expect(written(view.dom, 'copy')['text/plain']?.trimEnd()).toBe(PIPES);
  });

  it('puts a table under words that start like a list where it stands under any words', () => {
    const editor = open([{ type: 'paragraph', content: '1. first', children: [TABLE] }]);

    expect(blocksPlainText(editor as never, editor.document as unknown as BlockLike[])).toBe(`1. first\n\n${PIPES}`);
  });
});

describe('a line broken in a table’s cell', () => {
  /**
   * The body of a table whose one cell under its header holds some words.
   * @param editor - The editor holding it.
   * @param write - What writes it.
   * @returns Its row.
   */
  const row = (words: string, write: (editor: never, blocks: BlockLike[]) => string): string | undefined => {
    const editor = open([tableBlock({ rows: [{ cells: ['h'] }, { cells: [words] }], headerRows: 1 })]);
    return write(editor as never, editor.document as unknown as BlockLike[]).split('\n')[2];
  };

  it.each([
    ['a\nb', '| a<br>b |'],
    ['C:\\Projects\\\nfinal', '| C:\\Projects\\<br>final |'],
    ['a\\\\\nb', '| a\\\\<br>b |'],
    ['a\\\nb\\\nc', '| a\\<br>b\\<br>c |'],
  ])('is a <br> after the words as typed: %j', (words, line) => {
    expect(row(words, blocksPlainText)).toBe(line);
  });

  it.each([
    ['a\nb', '| a<br>b |'],
    ['a\\\nb', '| a\\\\<br>b |'],
  ])('is a <br> after the escaped words in Markdown: %j', (words, line) => {
    expect(row(words, blocksMarkdown)).toBe(line);
  });
});

describe('the Markdown the Agent and an export read', () => {
  const BLOCKS = [
    { type: 'paragraph', content: 'config_file_name.txt [draft]' },
    { type: 'paragraph', content: '1. first ~ 3 * 4' },
    { type: 'paragraph', content: 'a\\_b' },
    { type: 'bulletListItem', content: '- dash' },
  ];
  const MARKDOWN = 'config\\_file\\_name.txt \\[draft\\]\n\n1\\. first \\~ 3 \\* 4\n\na\\\\\\_b\n\n* \\- dash';

  it('keeps its escapes', () => {
    const editor = open(BLOCKS);
    selectAllLines(editor);

    expect(blocksMarkdown(editor as never, editor.document as unknown as BlockLike[])).toBe(MARKDOWN);
    expect(editor.blocksToMarkdownLossy(editor.document).trimEnd()).toBe(MARKDOWN);
    expect(selectedFragmentToHTML(editor.prosemirrorView, editor as never).markdown.trimEnd()).toBe(MARKDOWN);
  });

  it('keeps them in a table', () => {
    const editor = open([tableBlock({ rows: [{ cells: ['file_name', '[state]'] }], headerRows: 1 })]);

    expect(blocksMarkdown(editor as never, editor.document as unknown as BlockLike[])).toBe('| file\\_name | \\[state\\] |\n| --- | --- |');
  });
});
