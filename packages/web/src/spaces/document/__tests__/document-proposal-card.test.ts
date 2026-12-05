// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A setting card the Agent proposes (inner#2322 design 4.2): pressing the
 * card's write button puts one setting card into the document where the
 * proposal says, the same kind of card the extract buttons make, with the
 * Agent's suggestions on its empty fields and the Space its content came from
 * as its source. It is one undo step, and a card that already landed is not
 * written twice.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import type { DocumentProposal } from '@breatic/shared';

import { _resetForTests } from '@web/data/yjs/manager';
import {
  _resetDocumentEditorCacheForTests,
  adoptDocumentEditor,
  getDocumentEditor,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import { readSettingCards } from '@web/spaces/document/document-setting-card';
import { landProposal } from '@web/spaces/document/document-proposal-landing';

afterEach(() => {
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  document.body.innerHTML = '';
});

const MAY_WRITE = (): { available: true; writeAccess: 'granted' } => ({ available: true, writeAccess: 'granted' });
const SCRIPT = '55555555-5555-4555-8555-555555555555';

/** Forrest's card as the Agent proposes it, at the end of the document. */
const CARD = {
  proposalId: '33333333-3333-4333-8333-333333333333',
  spaceId: '44444444-4444-4444-8444-444444444444',
  spaceName: 'Characters',
  kind: 'card',
  blockId: null,
  body: 'Character card: Forrest',
  title: 'Forrest\'s card',
  heading: '',
  original: '',
  blockType: null,
  lossy: false,
  card: {
    kind: 'character',
    item: {
      name: 'Forrest',
      scenes: '1, 3, 7',
      fields: { age: 'about 30', gender: 'male', identity: 'veteran', look: 'crew cut', outfit: 'light suit', personality: '' },
      suggestions: [{ field: 'personality', value: 'simple, steadfast', basis: 'scenes 3 and 7' }],
    },
    sourceSpaceId: SCRIPT,
  },
} as unknown as DocumentProposal;

/**
 * A mounted document holding one paragraph, its history cleared.
 * @returns The handle.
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
  handle.editor.replaceBlocks(handle.editor.document, [{ type: 'paragraph', content: 'Cast' }] as never);
  handle.undoManager.clear();
  return handle;
}

describe('landing a setting card proposal', () => {
  it('writes one setting card with the fields, the suggestion on the empty one and the source the proposal names', async () => {
    const handle = open();

    const result = await landProposal(handle, CARD, 'write', MAY_WRITE);

    expect(result).toMatchObject({ outcome: 'applied' });
    const cards = readSettingCards(handle.editor.prosemirrorState.doc);
    expect(cards).toHaveLength(1);
    const { card } = cards[0]!;
    expect(card).toMatchObject({ kind: 'character', scenes: '1, 3, 7', sourceSpaceId: SCRIPT });
    expect(card.fields.name!.text).toBe('Forrest');
    expect(card.fields.look!.text).toBe('crew cut');
    expect(card.fields.personality).toMatchObject({ text: '', suggestion: 'simple, steadfast', suggestionBasis: 'scenes 3 and 7' });
  });

  it('is one undo step', async () => {
    const handle = open();
    await landProposal(handle, CARD, 'write', MAY_WRITE);

    handle.undoManager.undo();

    expect(readSettingCards(handle.editor.prosemirrorState.doc)).toHaveLength(0);
  });

  it('is not written twice: pressed again, it says where it landed', async () => {
    const handle = open();
    await landProposal(handle, CARD, 'write', MAY_WRITE);

    const again = await landProposal(handle, CARD, 'write', MAY_WRITE);

    expect(again).toMatchObject({ outcome: 'applied' });
    expect(readSettingCards(handle.editor.prosemirrorState.doc)).toHaveLength(1);
  });

  it('writes nothing for a reader who may only read', async () => {
    const handle = open();

    const result = await landProposal(handle, CARD, 'write', () => ({ available: true, writeAccess: 'denied' }) as never);

    expect(result.outcome).not.toBe('applied');
    expect(readSettingCards(handle.editor.prosemirrorState.doc)).toHaveLength(0);
  });
});
