// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1314 design §5.2 "两段事务": a move into or out of columns is two
 * transactions, a put-down and a take-away. The size state is asked before
 * the first one goes: a Space that cannot take an add, or is resyncing,
 * refuses the whole move with the add's toast, and nothing is written.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import { TextSelection } from '@tiptap/pm/state';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  muteToasts: vi.fn(),
  _unmuteToastsForTests: vi.fn(),
}));

import { toast } from '@web/lib/toast';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { BodyEdgeSelection } from '@web/spaces/document/document-body-edge-selection';
import { dropRowBeside } from '@web/spaces/document/document-column-drop';
import {
  _resetDocumentEditorCacheForTests,
  adoptDocumentEditor,
  getDocumentEditor,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import { pasteTableLines } from '@web/spaces/document/document-table-line-clipboard';
import { snapshotOf } from '@web/spaces/document/document-version-restore';
import { canvasClipboardOf } from '@web/spaces/document/__tests__/canvas-clipboard-fixture';
import { columnsBlock, para, shapeOf } from '@web/spaces/document/__tests__/column-fixtures';
import { pasteFormats } from '@web/spaces/document/__tests__/paste-harness';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';
import { enterSize, outcomeOf, type SizeCode } from '@web/data/yjs/__tests__/helpers/size-v2-harness';

const NAME = docName.documentSpace('p1', 'd1');

/** Closes every body and forgets what was said. */
const reset = (): void => {
  clearAllDocSizes();
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  document.body.innerHTML = '';
  vi.clearAllMocks();
};

afterEach(reset);

/**
 * Opens the Space's body holding three lines, in a size state.
 * @param code - The size state.
 * @returns The editor handle.
 */
function open(code: SizeCode, blocks: unknown[] = [para('alpha'), para('beta'), para('gamma')]): DocumentEditorHandle {
  const doc = getDoc(NAME);
  const handle = getDocumentEditor(doc, NAME, {
    caretProvider: { awareness: new Awareness(doc) },
    readWho: () => ({ role: 'editor', viewerId: 'u1' }),
    editable: true,
    uploadTarget: { projectId: 'p1', spaceId: 'd1' },
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  adoptDocumentEditor(handle, root);
  handle.editor.replaceBlocks(handle.editor.document, blocks as never);
  handle.undoManager.clear();
  enterSize(NAME, code);
  return handle;
}

/**
 * Drags gamma beside alpha.
 * @param handle - The editor handle.
 */
function dragGammaBesideAlpha(handle: DocumentEditorHandle): void {
  const ids = (handle.editor.document as unknown as { id: string }[]).map((block) => block.id);
  dropRowBeside(handle.editor as never, ids[2]!, ids[0]!, 'right');
}

describe('a move into columns in a Space that cannot take an add', () => {
  it.each(['F', 'O', 'Z'] as const)('[%s] refuses the whole move and writes nothing', async (code) => {
    const handle = open(code);
    dragGammaBesideAlpha(handle);
    // A delete the gate plans is written after the transaction it refused.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shapeOf(handle.editor.document as never)).toEqual(['alpha', 'beta', 'gamma']);
    const want = outcomeOf('add', code);
    const warnings = vi.mocked(toast.warning).mock.calls.map((call) => call[0]);
    expect(warnings).toEqual(want.written || want.toast === null ? [] : [want.toast]);
  });

  it('[W] moves with room left (control)', () => {
    const handle = open('W');
    dragGammaBesideAlpha(handle);
    expect(shapeOf(handle.editor.document as never)).toEqual(['[alpha|gamma]', 'beta']);
  });
});

describe('a drag of words in a Space that cannot take an add (inner#2487)', () => {
  /**
   * Drags what is selected between two words to the end of the last line.
   * @param handle - The editor handle.
   * @param first - The words the selection starts at.
   * @param last - The words it ends behind.
   */
  function drag(handle: DocumentEditorHandle, first: string, last: string): void {
    const view = handle.editor.prosemirrorView;
    const { doc } = view.state;
    const place = (words: string): number => {
      let found = -1;
      doc.descendants((node, pos) => { if (found < 0 && node.text?.includes(words) === true) found = pos + node.text.indexOf(words); });
      return found;
    };
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, place(first), place(last) + last.length)));
    view.focus();
    const { slice } = view.serializeForClipboard(view.state.selection.content());
    view.dom.parentElement!.dispatchEvent(new Event('dragstart', { bubbles: true }));
    (view as unknown as { dragging: unknown }).dragging = { slice, move: true };
    const box = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => ({}) } as DOMRect;
    for (const element of [view.dom, view.dom.firstElementChild as HTMLElement]) element.getBoundingClientRect = (): DOMRect => box;
    const at = place('tail') + 4;
    view.posAtCoords = (): { pos: number; inside: number } => ({ pos: at, inside: -1 });
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientX: 1, clientY: 1, altKey: false, ctrlKey: false });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['text/html'], files: [], items: [], getData: (): string => '<p>x</p>' } });
    view.dom.dispatchEvent(event);
  }

  it.each((['F', 'O', 'Z'] as const).flatMap((code) => ([['words', 'hello', 'hello'], ['columns', 'Aaa', 'Bbb']] as const).map((what) => [code, ...what] as const)))('[%s] leaves the %s where they are and says so once', async (code, _what, first, last) => {
    const handle = open(code, [para('hello world'), columnsBlock(['Aaa'], ['Bbb']), para('tail')]);
    drag(handle, first, last);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shapeOf(handle.editor.document as never)).toEqual(['hello world', '[Aaa|Bbb]', 'tail']);
    const want = outcomeOf('add', code);
    expect(vi.mocked(toast.warning).mock.calls.map((call) => call[0])).toEqual(want.written || want.toast === null ? [] : [want.toast]);
  });

  it('[W] moves them with room left (control)', async () => {
    const handle = open('W', [para('hello world'), para('tail')]);
    drag(handle, 'hello', 'hello');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shapeOf(handle.editor.document as never)).toEqual([' world', 'tailhello']);
  });
});

describe('something put in place of what is selected, in a Space that cannot take an add', () => {
  type View = DocumentEditorHandle['editor']['prosemirrorView'];
  const key = (view: View, init: KeyboardEventInit): void => { view.dom.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })); };
  const WAYS: [string, (view: View, handle: DocumentEditorHandle) => void | Promise<void>][] = [
    ['a typed letter', (view) => {
      const { from, to } = view.state.selection;
      const insert = (): ReturnType<typeof view.state.tr.insertText> => view.state.tr.insertText('N');
      if (view.someProp('handleTextInput', (handler) => handler(view, from, to, 'N', insert)) !== true) view.dispatch(insert());
    }],
    ['an input method', (view) => {
      view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      view.dispatch(view.state.tr.insertText('N'));
    }],
    ['an input method that is cancelled', async (view) => {
      view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 5));
      view.dispatch(view.state.tr.insertText('n').setMeta('composition', 1));
      view.dispatch(view.state.tr.deleteSelection().setMeta('composition', 1));
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    }],
    ['Enter', (view) => { key(view, { key: 'Enter' }); }],
    ['Shift+Enter', (view) => { key(view, { key: 'Enter', shiftKey: true }); }],
    ...[
      ['one pasted line', '<p>N</p>', 'N'], ['two pasted lines', '<p>N</p><p>M</p>', 'N\nM'], ['a pasted picture', '<img src="https://x.example/a.png">', ''], ['words and a picture pasted', '<p>N</p><img src="https://x.example/a.png">', 'N'],
      ['a pasted table', '<table><tr><td>c</td><td>d</td></tr></table>', 'c'],
      ['one line of plain text', '', 'N'], ['two lines of plain text', '', 'N\nM'],
    ].map(([way, html, plain]): [string, (view: View, handle: DocumentEditorHandle) => void] => [way!, (_view, handle) => {
      pasteFormats(handle.editor as never, { ...(html !== '' && { 'text/html': html! }), 'text/plain': plain! });
    }]),
  ];
  const table = tableBlock({ rows: [{ cells: ['Aaa', 'Bbb'] }] });
  const code = { type: 'codeBlock', content: 'Bbbmore' };
  const BODIES: [string, unknown[], string][] = [
    ['a table at the start of the body', [table, para('tail')], ''],
    ['columns at the start of the body', [columnsBlock(['Aaa'], ['Bbb']), para('tail')], ''],
    ['columns', [para('top'), columnsBlock(['Aaa'], ['Bbb']), para('tail')], 'Aaa'],
    ['a line and a table', [para('top'), table, para('tail')], 'top'],
    ['a column and the start of code', [para('top'), columnsBlock(['Aaa'], { blocks: [code] } as never), para('tail')], 'Aaa'],
    ['a line and the start of code', [para('top'), code, para('tail')], 'top'],
    ['two lines', [para('top'), para('Bbb'), para('tail')], 'top'],
    ['the words of a line', [para('top'), para('Bbb')], 'Bbb'],
    ['words in code', [para('top'), code], 'Bbb'],
  ];

  it.each((['F', 'O', 'Z'] as const).flatMap((size) => BODIES.map(([what, blocks, first]) => [size, what, blocks, first] as const)))('[%s] takes nothing away over %s', async (size, _what, blocks, first) => {
    for (const [way, act] of WAYS) {
      const handle = open(size, blocks);
      const view = handle.editor.prosemirrorView;
      let from = -1;
      let to = -1;
      view.state.doc.descendants((node, pos) => {
        if (from < 0 && first !== '' && node.text?.includes(first) === true) from = pos + node.text.indexOf(first);
        if (node.text?.includes('Bbb') === true) to = pos + node.text.indexOf('Bbb') + 3;
      });
      view.dispatch(view.state.tr.setSelection(first === '' ? BodyEdgeSelection.create(view.state.doc, to, 'start') : TextSelection.create(view.state.doc, from, to)));
      view.focus();
      const before = view.state.doc.toString();
      await act(view, handle);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect([way, view.state.doc.toString()]).toEqual([way, before]);
      // Shift+Enter breaks no line at an edge of the body, full or not.
      const said = vi.mocked(toast.warning).mock.calls.length;
      expect([way, said]).toEqual([way, size === 'Z' || (first === '' && way === 'Shift+Enter') ? 0 : 1]);
      reset();
    }
  });
});

describe('content of several items pasted into a Space that cannot take an add (inner#2487)', () => {
  /**
   * The first table cell of a body.
   * @param handle - The editor handle.
   * @returns Its position.
   */
  const firstCell = (handle: DocumentEditorHandle): number => {
    let found = -1;
    handle.editor.prosemirrorView.state.doc.descendants((node, pos) => { if (found < 0 && node.type.spec['tableRole'] === 'cell') found = pos; });
    return found;
  };
  const canvas = (pieces: string[], url?: string) => (handle: DocumentEditorHandle): void => {
    const view = handle.editor.prosemirrorView;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    view.focus();
    pasteFormats(handle.editor as never, { 'text/plain': canvasClipboardOf(pieces, url) });
  };
  const line = (html: string) => async (handle: DocumentEditorHandle): Promise<void> => {
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { read: async () => [{ types: ['text/html'], getType: async () => new Blob([html], { type: 'text/html' }) }] } } }) as Navigator);
    await pasteTableLines(handle.editor as never, firstCell(handle), 'below');
  };
  const PASTES: [string, (handle: DocumentEditorHandle) => void | Promise<void>][] = [
    ['canvas words', canvas(['one', 'two'])],
    ['a canvas picture and an empty node', canvas(['one', 'P', ''], 'https://x.example/a.png')],
    ['a row of words', line('<table><tr><td>x</td><td>y</td></tr></table>')],
    ['a row with pictures', line('<table><tr><td>x<img src="https://x.example/a.png"></td><td>y<img src="file:///a.png"></td></tr></table>')],
  ];

  it.each((['F', 'O', 'Z'] as const).flatMap((code) => PASTES.map(([what, paste]) => [code, what, paste] as const)))('[%s] refuses %s with one notice, or none while it syncs again', async (code, _what, paste) => {
    const handle = open(code, [para('lead'), tableBlock({ rows: [{ cells: ['Aaa', 'Bbb'] }] })]);
    const before = handle.editor.prosemirrorView.state.doc.toString();
    await paste(handle);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(handle.editor.prosemirrorView.state.doc.toString()).toBe(before);
    const want = outcomeOf('add', code);
    expect(vi.mocked(toast.warning).mock.calls.map((call) => call[0])).toEqual(want.written || want.toast === null ? [] : [want.toast]);
  });

  it('[W] still says what canvas nodes were left out with room left (control)', async () => {
    const handle = open('W', [para('lead')]);
    canvas(['P'])(handle);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(vi.mocked(toast.warning)).toHaveBeenCalledOnce();
  });

  it('[F] says a clipboard with no table holds none (control)', async () => {
    const handle = open('F', [para('lead'), tableBlock({ rows: [{ cells: ['Aaa', 'Bbb'] }] })]);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { read: async () => [{ types: ['text/html'], getType: async () => new Blob(['<p>x</p>'], { type: 'text/html' }) }] } } }) as Navigator);
    expect(await pasteTableLines(handle.editor as never, firstCell(handle), 'below')).toBe('no-table');
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled();
  });
});

describe('content dropped from another page, in a Space that cannot take an add (inner#2487)', () => {
  /**
   * Drops two lines from another page, a word of the first line selected.
   * @param code - The size state.
   * @param where - Where they are dropped.
   * @returns The editor handle, and the body from before.
   */
  const drop = async (code: SizeCode, where: 'words' | 'a gap'): Promise<{ handle: DocumentEditorHandle; before: string }> => {
    const handle = open(code, [para('alpha beta'), { type: 'divider' }, para('gamma')]);
    const view = handle.editor.prosemirrorView;
    let point = -1;
    view.state.doc.descendants((node, pos) => {
      if (where === 'words' ? node.text === 'gamma' : node.type.name === 'divider') point = where === 'words' ? pos + 2 : pos;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3, 8)));
    view.focus();
    const before = view.state.doc.toString();
    view.posAtCoords = (): { pos: number; inside: number } => ({ pos: point, inside: -1 });
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientX: 1, clientY: 1 });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['text/html'], files: [], items: [], getData: (type: string): string => (type === 'text/html' ? '<p>one</p><p>two</p>' : '') } });
    view.dom.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { handle, before };
  };

  it.each((['F', 'O', 'Z'] as const).flatMap((code) => (['words', 'a gap'] as const).map((where) => [code, where] as const)))('[%s] puts nothing in %s, says so once and selects none of the body', async (code, where) => {
    const { handle, before } = await drop(code, where);
    const { state } = handle.editor.prosemirrorView;
    expect(state.doc.toString()).toBe(before);
    expect(vi.mocked(toast.warning).mock.calls.length).toBe(code === 'Z' ? 0 : 1);
    expect(state.selection.empty).toBe(true);
  });

  it.each(['words', 'a gap'] as const)('[W] puts them in %s with room left, selected (control)', async (where) => {
    const { handle } = await drop('W', where);
    const { doc, selection } = handle.editor.prosemirrorView.state;
    expect(doc.textBetween(selection.from, selection.to, '|', '|')).toMatch(/one\|+two/);
  });
});

describe('a delete in a full Space that takes a column\'s last block', () => {
  it.each(['F', 'O'] as const)('[%s] takes the whole column, leaving a valid document', async (code) => {
    const handle = open(code, [para('lead'), columnsBlock(['a'], ['b'])]);
    const group = (handle.editor.document as unknown as { children: { children: { id: string }[] }[] }[])[1]!;
    handle.editor.removeBlocks([group.children[1]!.children[0]!.id] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { doc } = handle.editor.prosemirrorView.state;
    expect(() => doc.check()).not.toThrow();
    let columns = 0;
    doc.descendants((node) => {
      if (node.type.name === 'docColumn') columns += 1;
      return true;
    });
    expect(shapeOf(handle.editor.document as never)).toEqual(['lead', '[a]']);
    expect(columns).toBeLessThanOrEqual(1);
  });
});

/**
 * The id of the row whose words are these.
 * @param handle - The editor handle.
 * @param words - The words.
 * @returns The id.
 * @throws {Error} When no row holds them.
 */
function rowId(handle: DocumentEditorHandle, words: string): string {
  let id: string | undefined;
  handle.editor.prosemirrorView.state.doc.descendants((node) => {
    if (node.type.name === 'blockContainer' && node.textContent === words) id = String(node.attrs['id']);
    return id === undefined;
  });
  if (id === undefined) throw new Error(`no row "${words}"`);
  return id;
}

describe('deletes in a full Space around columns and cells', () => {
  it.each(['F', 'O'] as const)('[%s] taking every column one after the other leaves no group, and a version still saves', async (code) => {
    const handle = open(code, [para('lead'), columnsBlock(['a'], ['b'])]);
    handle.editor.removeBlocks([rowId(handle, 'a')] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    handle.editor.removeBlocks([rowId(handle, 'b')] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { doc } = handle.editor.prosemirrorView.state;
    expect(() => doc.check()).not.toThrow();
    let groups = 0;
    doc.descendants((node) => {
      if (node.type.name === 'docColumnList') groups += 1;
      return true;
    });
    expect(groups).toBe(0);
    expect(() => snapshotOf(doc)).not.toThrow();
  });

  it.each(['F', 'O'] as const)('[%s] taking every block of the body\'s only group at once keeps an empty line in each column', async (code) => {
    const handle = open(code, [columnsBlock(['a'], ['b'])]);
    handle.editor.removeBlocks([rowId(handle, 'a'), rowId(handle, 'b')] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shapeOf(handle.editor.document as never)).toEqual(['[¶|¶]']);
  });

  it.each(['F', 'O'] as const)('[%s] taking a line and a one-column group\'s last block at once goes through', async (code) => {
    const handle = open(code, [para('lead'), columnsBlock(['a'], ['b'])]);
    handle.editor.removeBlocks([rowId(handle, 'b')] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    handle.editor.removeBlocks([rowId(handle, 'lead'), rowId(handle, 'a')] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shapeOf(handle.editor.document as never)).toEqual(['[¶]']);
  });

  it.each([
    ['F', 'alone'],
    ['O', 'alone'],
    ['F', 'with a line after it'],
    ['O', 'with a line after it'],
  ] as const)('[%s] a selection from a whole group (%s) to the end pressed away keeps a line in its first column', async (code, body) => {
    const blocks = body === 'alone' ? [columnsBlock(['a'], ['b'])] : [columnsBlock(['a'], ['b']), para('tail')];
    const handle = open(code, blocks);
    const view = handle.editor.prosemirrorView;
    let from = -1;
    let to = -1;
    view.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      if (from < 0) from = pos + 1;
      to = pos + 1 + node.content.size;
      return false;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    const event = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    view.someProp('handleKeyDown', (handler) => handler(view, event));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(() => view.state.doc.check()).not.toThrow();
    expect(shapeOf(handle.editor.document as never)).toEqual(['[¶]']);
  });

  it.each(['F', 'O'] as const)('[%s] taking the only block of a table cell keeps the cell', async (code) => {
    const handle = open(code, [para('lead'), tableBlock({ rows: [{ cells: ['a', 'b'] }, { cells: ['c', 'd'] }] })]);
    handle.editor.removeBlocks([rowId(handle, 'a')] as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const cells: number[] = [];
    handle.editor.prosemirrorView.state.doc.descendants((node) => {
      if (node.type.name === 'docTableRow') cells.push(node.childCount);
      return true;
    });
    expect(cells).toEqual([2, 2]);
  });
});
