// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: each line of the body reads the way its own words do, whatever
 * the page's direction, except code, which reads left to right. The direction
 * is worked out where the body is drawn and is no part of the document.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { documentBodyFragment, encodeInitialSpaceContent } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { columnsBlock } from '@web/spaces/document/__tests__/column-fixtures';
import { ARABIC, layOutRightToLeft } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
  document.body.innerHTML = '';
});

/** A body with every kind of line in it, each line's words naming it. */
const BLOCKS = [
  { type: 'paragraph', content: ARABIC.lead },
  { type: 'paragraph', content: 'paragraph' },
  { type: 'paragraph', content: 'quoted', props: { quoted: true } },
  { type: 'heading', content: 'heading', props: { level: 1 } },
  { type: 'bulletListItem', content: 'bullet', children: [{ type: 'paragraph', content: 'nested' }] },
  { type: 'numberedListItem', content: 'numbered' },
  { type: 'checkListItem', content: 'check' },
  { type: 'codeBlock', content: 'code' },
  tableBlock({ rows: [{ cells: ['header'] }, { cells: ['cell'] }], headerRows: 1 }),
  columnsBlock(['one'], ['two']),
];

/**
 * Opens a body.
 * @param blocks - Its blocks.
 * @returns The editor and the document it writes.
 */
function open(blocks: unknown[]): { editor: Editor; doc: Y.Doc } {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, encodeInitialSpaceContent('document'));
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc) });
  const host = document.createElement('div');
  document.body.append(host);
  editor.mount(host);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, blocks as never);
  return { editor, doc };
}

/**
 * The direction written on each line's own element.
 * @param editor - The editor.
 * @returns It, by the line's words.
 */
function directions(editor: Editor): Record<string, string | null> {
  const lines = [...editor.prosemirrorView!.dom.querySelectorAll('.bn-inline-content')];
  return Object.fromEntries(lines.map((line) => [line.textContent, line.getAttribute('dir')]));
}

describe('the direction of the body’s lines', () => {
  it('is worked out from each line’s own words', () => {
    const { editor } = open(BLOCKS);
    const { code: _code, ...prose } = directions(editor);

    expect(prose).toEqual(
      Object.fromEntries(
        [ARABIC.lead, 'paragraph', 'quoted', 'heading', 'bullet', 'nested', 'numbered', 'check', 'header', 'cell', 'one', 'two'].map((words) => [words, 'auto']),
      ),
    );
  });

  it('stays worked out from them when a line turns into another kind', () => {
    const { editor } = open([{ type: 'paragraph', content: ARABIC.lead }]);

    editor.updateBlock(editor.document[0]!, { type: 'heading', props: { level: 2 } } as never);

    expect(editor.prosemirrorView!.dom.querySelector('h2')).not.toBeNull();
    expect(directions(editor)).toEqual({ [ARABIC.lead]: 'auto' });
  });

  it.each(['ltr', 'rtl'])('is left to right in code, on a page that runs %s', (page) => {
    if (page === 'rtl') layOutRightToLeft();
    const { editor } = open([{ type: 'codeBlock', content: `// ${ARABIC.lead}` }]);
    const code = editor.prosemirrorView!.dom.querySelector('[data-content-type="codeBlock"] .bn-inline-content')!;

    expect(code.closest('[dir]')?.getAttribute('dir')).toBe('ltr');
  });

  it('is written nowhere in the document', () => {
    layOutRightToLeft();
    const { editor, doc } = open(BLOCKS);

    expect(JSON.stringify(editor.document)).not.toMatch(/"dir"/);
    expect(JSON.stringify(editor.prosemirrorView!.state.doc.toJSON())).not.toMatch(/"dir"/);
    expect(documentBodyFragment(doc).toString()).toContain(ARABIC.lead);
    expect(documentBodyFragment(doc).toString()).not.toMatch(/\sdir=/);
  });
});
