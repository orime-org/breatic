// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing extracted items as setting cards (inner#2142 design 6.4, 6.5):
 * every insert puts new cards at the end under a heading and a note, the
 * cards already there left as they were, the whole write one undo step, and
 * a refused write writing nothing.
 */

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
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
    const result = landSettingCards(handle, MAY_WRITE, 'character', [item('Lin Xia', { age: '17' }), item('Old Zhou')], STYLE, SOURCE, WORDS);
    expect(result).toMatchObject({ outcome: 'written', added: 2 });
    expect(outline(handle).slice(0, 3)).toEqual(['paragraph:Scene 1', 'heading:Characters', `paragraph:${WORDS.note}`]);
    const cards = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(cards.map((c) => c.card.fields.name!.text)).toEqual(['Lin Xia', 'Old Zhou']);
    expect(cards[0]!.card).toMatchObject({ styleName: 'Noir', styleText: 'ink', scenes: '1, 2', sourceSpaceId: 'sp-1' });
    expect(cards[0]!.card.fields.age!.text).toBe('17');
    const note = (handle.editor.document as { content?: { styles?: Record<string, unknown> }[] }[])[2]!;
    expect(note.content?.[0]?.styles).toEqual({ italic: true });
  });

  it('shows "Not filled" in an empty field and nowhere else', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'character', [item('Lin Xia', { age: '17' })], STYLE, SOURCE, WORDS);
    const root = handle.editor.domElement!;
    expect(root.querySelector('td[data-card-field="look"] [data-block-placeholder]')?.getAttribute('data-block-placeholder')).toBe('Not filled');
    expect(root.querySelector('td[data-card-field="age"] [data-block-placeholder]')).toBeNull();
    expect(root.querySelector('td[data-card-field="name"] [data-block-placeholder]')).toBeNull();
  });

  it('puts a fresh card at the end on a second insert and leaves the card already here as it was', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'character', [item('Lin Xia', { age: '17', outfit: 'uniform' })], STYLE, SOURCE, WORDS);
    typeInField(handle, 'outfit', ', red scarf');
    const first = readSettingCards(handle.editor.prosemirrorState.doc)[0]!;
    const before = handle.editor.prosemirrorState.doc.nodeAt(first.pos)!;

    const result = landSettingCards(handle, MAY_WRITE, 'character', [item('Lin Xia', { age: '18', outfit: 'coat' })], STYLE, SOURCE, WORDS);

    expect(result).toMatchObject({ outcome: 'written', added: 1 });
    const cards = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(cards).toHaveLength(2);
    expect(handle.editor.prosemirrorState.doc.nodeAt(cards[0]!.pos)!.eq(before)).toBe(true);
    expect(cards[1]!.card.fields.age!.text).toBe('18');
    expect(cards[1]!.card.fields.outfit!.text).toBe('coat');
    expect(outline(handle).filter((entry) => entry === 'heading:Characters')).toHaveLength(2);
  });

  it('leaves every card already in the document as it was, whatever is inserted after it', () => {
    const names = fc.constantFrom('Lin Xia', 'Old Zhou', 'Su Yan');
    const batch = fc.array(fc.record({ name: names, age: fc.constantFrom('', '17', '18') }), { minLength: 1, maxLength: 3 });
    fc.assert(
      fc.property(fc.array(batch, { minLength: 1, maxLength: 3 }), (batches) => {
        const handle = open();
        for (const picked of batches) {
          const before = readSettingCards(handle.editor.prosemirrorState.doc).map((card) => handle.editor.prosemirrorState.doc.nodeAt(card.pos)!);
          landSettingCards(handle, MAY_WRITE, 'character', picked.map(({ name, age }) => item(name, { age })), STYLE, SOURCE, WORDS);
          const after = readSettingCards(handle.editor.prosemirrorState.doc).map((card) => handle.editor.prosemirrorState.doc.nodeAt(card.pos)!);
          expect(after).toHaveLength(before.length + picked.length);
          before.forEach((node, at) => expect(after[at]!.eq(node)).toBe(true));
        }
        _resetDocumentEditorCacheForTests();
        _resetForTests();
      }),
      { numRuns: 15 },
    );
  });

  it('writes the whole insert as one undo step', () => {
    const handle = open();
    landSettingCards(handle, MAY_WRITE, 'character', [item('Lin Xia', { age: '17' })], STYLE, SOURCE, WORDS);
    handle.undoManager.stopCapturing();
    const once = outline(handle);
    landSettingCards(handle, MAY_WRITE, 'character', [item('Lin Xia', { age: '18' }), item('Old Zhou')], STYLE, SOURCE, WORDS);
    handle.undoManager.undo();
    expect(outline(handle)).toEqual(once);
    expect(readSettingCards(handle.editor.prosemirrorState.doc)[0]!.card.fields.age!.text).toBe('17');
  });

  it('writes nothing when the connection may not write', () => {
    const handle = open();
    const before = outline(handle);
    expect(landSettingCards(handle, { available: true, writeAccess: 'denied' }, 'character', [item('A')], STYLE, SOURCE, WORDS)).toEqual({ outcome: 'readOnly' });
    expect(landSettingCards(handle, { available: true, writeAccess: 'unknown' }, 'character', [item('A')], STYLE, SOURCE, WORDS)).toEqual({ outcome: 'failed' });
    expect(outline(handle)).toEqual(before);
  });
});

describe('landing shots (inner#2142 design 17.2)', () => {
  it('puts shot cards at the end under their heading, read back as shots with their seven fields', () => {
    const handle = open();
    const shot = {
      name: 'Shot 1 Lin Xia waits at the gate',
      scenes: '1',
      fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
      suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
    };
    const words = { heading: 'Shots', note: WORDS.note };

    const result = landSettingCards(handle, MAY_WRITE, 'shot' as never, [shot as never], STYLE, SOURCE, words);

    expect(result).toMatchObject({ outcome: 'written', added: 1 });
    expect(outline(handle).slice(0, 3)).toEqual(['paragraph:Scene 1', 'heading:Shots', `paragraph:${WORDS.note}`]);
    const [card] = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(card!.card.kind).toBe('shot');
    expect(Object.keys(card!.card.fields).sort()).toEqual(['angle', 'duration', 'movement', 'name', 'notes', 'picture', 'shotSize', 'sound']);
    expect(card!.card.fields.name!.text).toBe('Shot 1 Lin Xia waits at the gate');
    expect((card!.card.fields as Record<string, { text: string; suggestion: string }>)['angle']).toMatchObject({ text: '', suggestion: 'eye level' });
    expect(card!.card).toMatchObject({ styleName: 'Noir', styleText: 'ink' });
  });
});
