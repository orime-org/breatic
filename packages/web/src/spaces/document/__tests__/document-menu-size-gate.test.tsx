// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2487: the plus menu, the insert-below menu and the slash menu in a
 * Space that takes no add. Several picks take something away before they put
 * the pick in, or read back what they put in; the Space is asked before the
 * first write, so the empty line and the typed words stay and the user is told
 * once. The line an arrow opens past a table at the body's end is held to the
 * same, and so is a formula deleted with lines indented under it, which come
 * up into its place.
 */

import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  muteToasts: vi.fn(),
  _unmuteToastsForTests: vi.fn(),
}));

import { toast } from '@web/lib/toast';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { enterSize, outcomeOf, type SizeCode } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { DocumentMediaPicker, useDocumentMediaPick } from '@web/spaces/document/DocumentMediaPicker';
import {
  _resetDocumentEditorCacheForTests,
  adoptDocumentEditor,
  getDocumentEditor,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import type { PressedBlock } from '@web/spaces/document/document-handle-commands';
import { fillEmptyRow, insertBelow, type InsertChoice } from '@web/spaces/document/document-insert-row';
import { pickInSlashMenu, slashTyped } from '@web/spaces/document/document-slash-pick';
import { para } from '@web/spaces/document/__tests__/column-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

const NAME = docName.documentSpace('p1', 'd1');

afterEach(() => {
  clearAllDocSizes();
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

/**
 * Opens the Space's body in a size state.
 * @param code - The size state.
 * @param lines - What its lines read, or whole blocks.
 * @returns The editor handle.
 */
function open(code: SizeCode, lines: readonly (string | Record<string, unknown>)[]): DocumentEditorHandle {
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
  handle.editor.replaceBlocks(handle.editor.document, lines.map((line) => (typeof line === 'string' ? para(line) : line)) as never);
  handle.undoManager.clear();
  enterSize(NAME, code);
  return handle;
}

const CHOICES: ReadonlyArray<[string, InsertChoice]> = [
  ['a heading', 'heading-1'],
  ['a list', 'bullet-list'],
  ['a table', { table: { rows: 2, cols: 2 } }],
  ['columns', 'columns'],
  ['a divider', 'divider'],
  ['a formula', 'formula'],
];

/**
 * The body's first block.
 * @param editor - The editor.
 * @returns It.
 */
const firstOf = (editor: DocumentEditorHandle['editor']): PressedBlock => (editor.document as unknown as PressedBlock[])[0]!;

/** The menus: the lines each is opened on, and its pick on the first. */
const MENUS: ReadonlyArray<[string, string[], (handle: DocumentEditorHandle, choice: InsertChoice) => unknown]> = [
  ['the plus menu', ['', 'end'], ({ editor }, choice) => fillEmptyRow(editor as never, firstOf(editor), choice)],
  ['the insert-below menu', ['alpha', 'end'], ({ editor }, choice) => insertBelow(editor as never, firstOf(editor), choice)],
  ['the slash menu on an empty line', ['/ta', 'end'], ({ editor }, choice) => pickInSlashMenu(editor as never, slashTyped(editor as never, firstOf(editor).id, '/ta', 0)!, choice)],
  ['the slash menu behind words', ['alpha /ta', 'end'], ({ editor }, choice) => pickInSlashMenu(editor as never, slashTyped(editor as never, firstOf(editor).id, '/ta', 6)!, choice)],
];

/**
 * What the user was told.
 * @returns The warnings, in order.
 */
const told = (): unknown[] => vi.mocked(toast.warning).mock.calls.map((call) => call[0]);

/**
 * What a refused add tells in a size state.
 * @param code - The size state.
 * @returns The one warning, or none.
 */
const refusal = (code: SizeCode): unknown[] => {
  const want = outcomeOf('add', code);
  return want.written || want.toast === null ? [] : [want.toast];
};

describe('a pick in a Space that takes no add', () => {
  const cases = MENUS.flatMap(([menu, lines, pick]) => CHOICES.flatMap(([what, choice]) =>
    (['F', 'O', 'Z'] as const).map((code) => ({ menu, lines, pick, what, choice, code }))));

  it.each(cases)('[$code] $what from $menu leaves the document, opens nothing and tells once', async ({ lines, pick, choice, code }) => {
    const handle = open(code, lines);
    const before = handle.editor.prosemirrorState;
    expect(pick(handle, choice)).toBeUndefined();
    // A delete the gate plans is written after the transaction it refused.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(handle.editor.prosemirrorState.doc.eq(before.doc)).toBe(true);
    expect(handle.editor.prosemirrorState.selection.eq(before.selection)).toBe(true);
    expect(told()).toEqual(refusal(code));
  });

  it.each(MENUS)('[W] %s puts a table in with room left', (_menu, lines, pick) => {
    const handle = open('W', lines);
    pick(handle, CHOICES[2]![1]);
    expect((handle.editor.document as unknown as PressedBlock[]).map((block) => block.type)).toContain('docTable');
    expect(told()).toEqual([]);
  });
});

describe('an arrow past a table at the end of the body', () => {
  it.each(['F', 'O', 'Z', 'W'] as const)('[%s] opens a line only with room for it, and tells once', (code) => {
    const { editor } = open(code, ['alpha', tableBlock({ rows: [{ cells: ['a', 'b'] }] })]);
    const view = editor.prosemirrorView;
    let last = -1;
    view.state.doc.descendants((node, pos) => { if (node.text === 'b') last = pos + 1; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, last)));
    vi.spyOn(view, 'endOfTextblock').mockReturnValue(true);
    const before = view.state;
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    expect(view.someProp('handleKeyDown', (handle) => handle(view, event))).toBe(true);
    if (code === 'W') expect((editor.document as unknown as PressedBlock[]).map((block) => block.type)).toEqual(['paragraph', 'docTable', 'paragraph']);
    else {
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(view.state.selection.eq(before.selection)).toBe(true);
    }
    expect(told()).toEqual(refusal(code));
  });
});

describe('a formula with a line under it, deleted', () => {
  it.each((['F', 'O', 'Z', 'W'] as const).flatMap((code) => (['Backspace', 'Delete'] as const).map((key) => [code, key] as const)))('[%s] by %s goes only with room for its lines to come up, and stays selected otherwise', (code, key) => {
    const { editor } = open(code, ['alpha', { type: 'mathBlock', props: { source: 'x' }, children: [para('under')] }, 'end']);
    const view = editor.prosemirrorView;
    let at = -1;
    view.state.doc.descendants((node, pos) => { if (node.type.name === 'mathBlock') at = pos; });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
    const before = view.state;
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    expect(view.someProp('handleKeyDown', (handle) => handle(view, event))).toBe(true);
    if (code === 'W') {
      expect((editor.document as unknown as PressedBlock[]).map((block) => block.type)).toEqual(['paragraph', 'paragraph', 'paragraph']);
      expect(view.state.selection.$from.parent.textContent).toBe(key === 'Backspace' ? 'alpha' : 'under');
    } else {
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(view.state.selection.eq(before.selection)).toBe(true);
    }
    expect(told()).toEqual(refusal(code));
  });
});

describe('files picked in a Space that takes no add', () => {
  /**
   * Picks an image, with a stand-in for where a menu puts it.
   * @param props - Its props.
   * @param props.place - Where the blocks go.
   * @returns The button.
   */
  function Pick({ place }: { place: () => boolean }): React.JSX.Element {
    const pick = useDocumentMediaPick();
    return <button type='button' onClick={() => pick?.('image', place)}>pick</button>;
  }

  it.each(['F', 'O', 'Z', 'W'] as const)('[%s] none is put in or uploaded, unless there is room', (code) => {
    const handle = open(code, ['']);
    const place = vi.fn(() => false);
    render(<DocumentMediaPicker files={handle.files}><Pick place={place} /></DocumentMediaPicker>);
    fireEvent.click(screen.getByText('pick'));
    fireEvent.change(screen.getByTestId('doc-media-file-input'), { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    expect(place).toHaveBeenCalledTimes(code === 'W' ? 1 : 0);
    expect(told()).toEqual(code === 'W' ? [] : refusal(code));
  });
});
