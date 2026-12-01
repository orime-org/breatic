// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Escape typed in the body takes away one thing per press (inner#2142 design
 * 6.1): the AI dialog first, then the extract panel; a suggestion menu or the
 * link toolbar that is up keeps the key. Driven through the editor's own key
 * handling, where BlockNote's Escape would otherwise blur the body.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { DOCUMENT_AI_RANGE, onAiEscape, onExtractEscape } from '@web/spaces/document/document-ai-range';
import { setLinkToolbarUp } from '@web/spaces/document/document-bars';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
  document.body.innerHTML = '';
});

/**
 * A mounted editor holding one paragraph.
 * @returns The editor.
 */
function open(): Editor {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  const root = document.createElement('div');
  document.body.appendChild(root);
  editor.mount(root);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Scene one' }] as never);
  return editor;
}

/**
 * Types Escape in the body.
 * @param editor - The editor.
 * @returns The event, to read whether something took it.
 */
function escape(editor: Editor): KeyboardEvent {
  const view = editor.prosemirrorView!;
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  view.someProp('handleKeyDown', (handler) => handler(view, event));
  return event;
}

describe('Escape in the body with the extract panel open', () => {
  it('closes the panel and keeps the body focused', () => {
    const editor = open();
    const close = vi.fn();
    onExtractEscape(editor, close);
    const blur = vi.spyOn(editor, 'blur');

    escape(editor);

    expect(close).toHaveBeenCalledTimes(1);
    expect(blur).not.toHaveBeenCalled();
  });

  it('closes the AI dialog first, and the panel on the next press', () => {
    const editor = open();
    const closeAi = vi.fn();
    const closePanel = vi.fn();
    onAiEscape(editor, closeAi);
    onExtractEscape(editor, closePanel);
    const view = editor.prosemirrorView!;
    view.dispatch(view.state.tr.setMeta(DOCUMENT_AI_RANGE, { range: { from: 1, to: 3 }, firstId: null, lastId: null, insertId: 'x' }));

    escape(editor);
    expect(closeAi).toHaveBeenCalledTimes(1);
    expect(closePanel).not.toHaveBeenCalled();

    view.dispatch(view.state.tr.setMeta(DOCUMENT_AI_RANGE, null));
    escape(editor);
    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it('leaves the key to the link toolbar while it is up', () => {
    const editor = open();
    const close = vi.fn();
    onExtractEscape(editor, close);
    setLinkToolbarUp(editor, true);

    escape(editor);

    expect(close).not.toHaveBeenCalled();
  });

  it('stops hearing once the panel lets go', () => {
    const editor = open();
    const close = vi.fn();
    onExtractEscape(editor, close)();

    escape(editor);

    expect(close).not.toHaveBeenCalled();
  });
});
