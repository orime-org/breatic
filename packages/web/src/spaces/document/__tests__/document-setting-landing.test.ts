// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing extracted items as setting cards (inner#2142 design 6.4, 6.5):
 * new cards at the end under a heading and a note, a card already here
 * updated in place, a value the user changed kept, the whole write one undo
 * step, and a refused write writing nothing.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { TextSelection } from '@tiptap/pm/state';
import type { ExtractItem } from '@breatic/shared';

import { _resetForTests } from '@web/data/yjs/manager';
import {
  _resetDocumentEditorCacheForTests,
  adoptDocumentEditor,
  getDocumentEditor,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import { readSettingCards } from '@web/spaces/document/document-setting-card';
import { landSettingCards } from '@web/spaces/document/document-setting-landing';
import { compareItem } from '@web/spaces/document/document-setting-merge';

afterEach(() => {
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  document.body.innerHTML = '';
});

const MAY_WRITE = { available: true, writeAccess: 'granted' } as const;
const WORDS = { heading: 'Characters', note: 'Extracted from Episode 1 · 28/11/2026' };
const STYLE = { name: 'Noir', text: 'ink' };
const SOURCE = { spaceId: 'sp-1' };

/**
 * A character item.
 * @param name - Its name.
 * @param fields - The fields it fills.
 * @returns The item.
 */
function item(name: string, fields: Partial<ExtractItem<'character'>['fields']> = {}): ExtractItem<'character'> {
  return {
    name,
    skipped: false,
    skipReason: '',
    scenes: '1, 2',
    fields: { age: '', gender: '', identity: '', look: '', outfit: '', personality: '', ...fields },
    suggestions: [],
  };
}

/**
 * Opens a document holding one paragraph.
 * @returns Its handle.
 */
function open(): DocumentEditorHandle {
  const doc = new Y.Doc();
  const handle = getDocumentEditor(doc, `project-p/document-${String(Math.random())}`, {
    caretProvider: { awareness: new Awareness(doc) },
    readWho: () => ({ role: 'editor', viewerId: 'user-1' }),
    editable: true,
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  adoptDocumentEditor(handle, root);
  handle.editor.replaceBlocks(handle.editor.document, [{ type: 'paragraph', content: 'Scene 1' }] as never);
  handle.undoManager.clear();
  return handle;
}

/**
 * The top-level blocks, as type and words.
 * @param handle - The document.
 * @returns One entry per block.
 */
function outline(handle: DocumentEditorHandle): string[] {
  return (handle.editor.document as { type: string; content?: { text?: string }[] }[]).map(
    (block) => `${block.type}:${(block.content ?? []).map((run) => run.text ?? '').join('')}`,
  );
}

/**
 * Types at the end of a field of the first card.
 * @param handle - The document.
 * @param field - The field.
 * @param words - What to type.
 */
function typeInField(handle: DocumentEditorHandle, field: string, words: string): void {
  const view = handle.editor.prosemirrorView!;
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (at >= 0) return false;
    if (node.attrs['field'] !== field) return true;
    node.descendants((inner, rel) => {
      if (at < 0 && inner.isTextblock) at = pos + 1 + rel + 1 + inner.content.size;
      return at < 0;
    });
    return false;
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)).insertText(words));
}

describe('landSettingCards', () => {
  it('puts new cards at the end under the heading and the note', () => {
    const handle = open();
    const result = landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17' }), item('Old Zhou')], STYLE, SOURCE, WORDS);
    expect(result).toMatchObject({ outcome: 'written', added: 2, updated: 0 });
    expect(outline(handle).slice(0, 3)).toEqual(['paragraph:Scene 1', 'heading:Characters', `paragraph:${WORDS.note}`]);
    const cards = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(cards.map((c) => c.card.fields.name!.text)).toEqual(['Lin Xia', 'Old Zhou']);
    expect(cards[0]!.card).toMatchObject({ styleName: 'Noir', styleText: 'ink', scenes: '1, 2', sourceSpaceId: 'sp-1' });
    expect(cards[0]!.card.fields.age!.text).toBe('17');
  });

  it('updates a card here in place, keeps the value the user changed, and adds no heading', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17', outfit: 'uniform' })], STYLE, SOURCE, WORDS);
    typeInField(handle, 'outfit', ', red scarf');
    const before = outline(handle).length;
    const result = landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '18', outfit: 'coat' })], STYLE, SOURCE, WORDS);
    expect(result).toMatchObject({ outcome: 'written', added: 0, updated: 1 });
    expect(outline(handle)).toHaveLength(before);
    const [card] = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(card!.card.fields.age).toMatchObject({ text: '18', ai: '18', revised: true, revisedFrom: '17' });
    expect(card!.card.fields.outfit).toMatchObject({ text: 'uniform, red scarf', ai: 'coat' });
  });

  it('keeps a picture the user put in place of the AI words, even when its caption reads the same', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { look: 'scar' })], STYLE, SOURCE, WORDS);
    let line = '';
    handle.editor.prosemirrorState.doc.descendants((node) => {
      if (line !== '') return false;
      if (node.attrs['field'] !== 'look') return true;
      line = node.firstChild!.attrs['id'] as string;
      return false;
    });
    handle.editor.replaceBlocks([line], [{ type: 'image', props: { url: 'https://x/a.png', caption: 'scar' } }] as never);
    const next = item('Lin Xia', { look: 'blue scar' });

    expect(compareItem(next, readSettingCards(handle.editor.prosemirrorState.doc).map((c) => c.card), 'character').lines).toContainEqual({ field: 'look', change: 'kept' });
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [next], STYLE, SOURCE, WORDS);

    const [card] = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(card!.card.fields.look).toMatchObject({ text: 'scar', ai: 'blue scar', ownBlocks: true });
    let pictures = 0;
    handle.editor.prosemirrorState.doc.descendants((node) => {
      if (node.type.name === 'image') pictures += 1;
      return true;
    });
    expect(pictures).toBe(1);
  });

  it('says nothing changed when every checked item matches its card', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17' })], STYLE, SOURCE, WORDS);
    expect(landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17' })], STYLE, SOURCE, WORDS)).toEqual({ outcome: 'nothing' });
  });

  it('counts a card whose style or scenes changed as updated, though no field text did', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17' })], STYLE, SOURCE, WORDS);

    const result = landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17' })], { name: 'Ghibli', text: 'soft' }, SOURCE, WORDS);

    expect(result).toMatchObject({ outcome: 'written', added: 0, updated: 1 });
    expect(result.outcome === 'written' ? result.firstId : null).not.toBeNull();
  });

  it('into another document, puts every item at the end as a new card', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia')], STYLE, SOURCE, WORDS);
    const result = landSettingCards(handle, MAY_WRITE, 'other', 'character', [item('Lin Xia')], STYLE, SOURCE, WORDS);
    expect(result).toMatchObject({ outcome: 'written', added: 1, updated: 0 });
    expect(readSettingCards(handle.editor.prosemirrorState.doc)).toHaveLength(2);
  });

  it('writes the whole insert as one undo step', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '17' })], STYLE, SOURCE, WORDS);
    handle.undoManager.stopCapturing();
    const once = outline(handle);
    landSettingCards(handle, MAY_WRITE, 'here', 'character', [item('Lin Xia', { age: '18' }), item('Old Zhou')], STYLE, SOURCE, WORDS);
    handle.undoManager.undo();
    expect(outline(handle)).toEqual(once);
    expect(readSettingCards(handle.editor.prosemirrorState.doc)[0]!.card.fields.age!.text).toBe('17');
  });

  it('writes nothing when the connection may not write', () => {
    const handle = open();
    const before = outline(handle);
    expect(landSettingCards(handle, { available: true, writeAccess: 'denied' }, 'here', 'character', [item('A')], STYLE, SOURCE, WORDS)).toEqual({ outcome: 'readOnly' });
    expect(landSettingCards(handle, { available: true, writeAccess: 'unknown' }, 'here', 'character', [item('A')], STYLE, SOURCE, WORDS)).toEqual({ outcome: 'failed' });
    expect(outline(handle)).toEqual(before);
  });
});
