// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2351 — writing what an opened file holds into the body: at the end or
 * over the whole body, each as one undo step, refused while the Space is full,
 * with its pictures judged the way a paste judges them only once it is written.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { docName } from '@web/data/yjs/manager';
import { enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { transferOf } from '@web/spaces/document/document-paste-read';
import { readOpened, writeOpenedAtEnd, writeOpenedOverBody, type OpenedRead } from '@web/spaces/document/document-open-write';

import { caretIn, open, settled, shape, type, unmountAll, type Editor } from './paste-harness';

/** A Space document name the size state can refuse. */
const SPACE = docName.documentSpace('p1', 'd1');
/** A picture a Word file carries inside itself. */
const DATA = 'data:image/png;base64,iVBORw0KGgo=';

afterEach(() => {
  unmountAll();
  clearAllDocSizes();
});

/**
 * HTML an opened file hands over, read by the body.
 * @param editor - The body's editor.
 * @param html - The HTML.
 * @returns What it reads into.
 */
function html(editor: Editor, html: string): OpenedRead {
  return readOpened(editor, transferOf('text/html', html));
}

describe('writeOpenedAtEnd', () => {
  it('appends after the last block wherever the caret is, keeping headings and lists', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }, { type: 'paragraph', content: 'last' }]);
    caretIn(editor, 0);

    const result = writeOpenedAtEnd({ editor, undoManager: manager }, html(editor, '<h1>Title</h1><ul><li>one</li></ul>'), null);

    expect(result).toMatchObject({ outcome: 'written' });
    expect(shape(editor)).toEqual(['paragraph:first', 'paragraph:last', 'heading:Title', 'bulletListItem:one']);
  });

  it('takes the place of an empty last paragraph', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }, { type: 'paragraph', content: '' }]);

    writeOpenedAtEnd({ editor, undoManager: manager }, html(editor, '<p>one</p>'), null);

    expect(shape(editor)).toEqual(['paragraph:first', 'paragraph:one']);
  });

  it('names the first block it wrote', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);

    const result = writeOpenedAtEnd({ editor, undoManager: manager }, html(editor, '<p>one</p><p>two</p>'), null);

    const written = (editor.document as { id: string }[])[1];
    expect(result).toEqual({ outcome: 'written', firstBlockId: written?.id });
  });

  it('is taken away whole by one undo, leaving the typing before it', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);
    caretIn(editor, 0);
    type(editor, ' typed');

    writeOpenedAtEnd({ editor, undoManager: manager }, html(editor, '<p>one</p><p>two</p>'), null);
    editor.undo();

    expect(shape(editor)).toEqual(['paragraph:first typed']);
  });

});

describe('writeOpenedOverBody', () => {
  it('replaces the whole body', () => {
    const { editor, manager } = open([{ type: 'heading', content: 'Old' }, { type: 'paragraph', content: 'old text' }]);

    const result = writeOpenedOverBody({ editor, undoManager: manager }, html(editor, '<p>new</p>'), null);

    expect(result).toMatchObject({ outcome: 'written' });
    expect(shape(editor)).toEqual(['paragraph:new']);
  });

  it('is undone in one step, bringing the old body back', () => {
    const { editor, manager } = open([{ type: 'heading', content: 'Old' }, { type: 'paragraph', content: 'old text' }]);

    writeOpenedOverBody({ editor, undoManager: manager }, html(editor, '<p>new</p><p>more</p>'), null);
    editor.undo();

    expect(shape(editor)).toEqual(['heading:Old', 'paragraph:old text']);
  });
});

describe.each([
  ['writeOpenedAtEnd', writeOpenedAtEnd],
  ['writeOpenedOverBody', writeOpenedOverBody],
] as const)('%s', (_name, write) => {
  it.each([
    ['F', 'full'],
    ['O', 'over_ceiling'],
    ['Z', 'resyncing'],
  ] as const)('writes nothing and tells nothing about pictures while the size state %s refuses an add', async (code, reason) => {
    const { editor, manager, sink } = open([{ type: 'paragraph', content: 'live' }]);
    enterSize(SPACE, code);

    const result = write({ editor, undoManager: manager }, html(editor, `<p>one</p><p><img src="${DATA}"></p><p><img src="img/a.png"></p>`), SPACE);
    await settled();

    expect(result).toEqual({ outcome: 'refused', refusal: { ok: false, reason } });
    expect(shape(editor)).toEqual(['paragraph:live']);
    expect(manager.undoStack.length).toBe(0);
    expect(sink.start).not.toHaveBeenCalled();
    expect(sink.onLeftOut).not.toHaveBeenCalled();
  });

  it('writes while the Space only warns that it is nearly full', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    enterSize(SPACE, 'W');

    expect(write({ editor, undoManager: manager }, html(editor, '<p>one</p>'), SPACE)).toMatchObject({ outcome: 'written' });
  });

  it('writes a picture the file carries inside itself as a pending block and starts its upload once written', async () => {
    const { editor, manager, sink } = open([{ type: 'paragraph', content: 'live' }]);

    write({ editor, undoManager: manager }, html(editor, `<p>words</p><p><img src="${DATA}"></p>`), null);
    await settled();

    expect(shape(editor).some((label) => label.startsWith('image[pending'))).toBe(true);
    expect(sink.start).toHaveBeenCalledTimes(1);
    expect(sink.start).toHaveBeenCalledWith(expect.any(String), { kind: 'address', url: DATA });
  });

  it('leaves out a picture at an address relative to the file, and says so once written', async () => {
    const { editor, manager, sink } = open([{ type: 'paragraph', content: 'live' }]);

    write({ editor, undoManager: manager }, html(editor, '<p>words</p><p><img src="img/a.png"></p>'), null);
    await settled();

    expect(shape(editor).some((label) => label.startsWith('image'))).toBe(false);
    expect(sink.onLeftOut).toHaveBeenCalledWith(1);
    expect(sink.start).not.toHaveBeenCalled();
  });
});

describe('readOpened', () => {
  it.each([
    ['nothing at all', '<p></p>', 0],
    ['only a picture at an address relative to the file', '<p><img src="img/a.png"></p>', 1],
    ['only a title and a script', '<title>App</title><div id="root"></div><script>var x = 1</script>', 0],
  ])('says a file holding %s is blank, counting the pictures left out', (_label, markup, lost) => {
    const { editor } = open([{ type: 'paragraph', content: 'live' }]);

    expect(readOpened(editor, transferOf('text/html', markup))).toMatchObject({ blank: true, lost });
  });

  it('says a file holding words or a picture it can bring in is not blank', () => {
    const { editor } = open([{ type: 'paragraph', content: 'live' }]);

    expect(readOpened(editor, transferOf('text/html', `<p><img src="${DATA}"></p>`))).toMatchObject({ blank: false });
    expect(readOpened(editor, transferOf('text/html', '<p>words</p>'))).toMatchObject({ blank: false });
  });
});
