// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The selection bubble bar over a body that is really read-only (inner#2291, the Commenter role).
 *
 * `document-commenter-entries.test.tsx` selects through a transaction on an editor that is still editable. Here the
 * editor is made non-editable the way `DocumentSpace` does it (`isEditable = false`), so it never holds the focus,
 * and the selection is made the way a mouse makes it: on the page, with ProseMirror reading it back from
 * `selectionchange` because both ends sit inside `view.dom`.
 */

import { act, cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  closeShared,
  mountDocumentEditor,
  openSharedBody,
  waitForBar,
  type HarnessEditor,
} from '@web/spaces/document/__tests__/bubble-bar-harness';

afterEach(() => {
  cleanup();
  closeShared();
  document.getSelection()?.removeAllRanges();
});

/**
 * Opens a read-only body holding one paragraph, mounted for a role.
 * @param role - Who is reading.
 * @returns The editor, non-editable.
 */
function openReadOnly(role: 'commenter' | 'viewer'): HarnessEditor {
  const editor = openSharedBody('<p>alpha bravo</p>');
  editor.isEditable = false;
  mountDocumentEditor(editor, true, 'project-1', false, role);
  return editor;
}

/**
 * The first text node under a root whose text is the given words.
 * @param root - Where to look.
 * @param text - The words.
 * @returns That text node.
 * @throws {Error} When no text node holds them.
 */
function textNodeOf(root: Node, text: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.textContent === text) return node as Text;
  }
  throw new Error(`no text node holding ${JSON.stringify(text)}`);
}

/**
 * Selects a text node's words on the page, as a mouse drag over them does, and waits for the page's
 * `selectionchange`.
 *
 * No transaction is dispatched: jsdom queues `selectionchange` itself, and ProseMirror's listener and the bar's,
 * both added before the one awaited here, read the page's selection when it fires.
 * @param node - The text node.
 */
async function selectOnPage(node: Text): Promise<void> {
  const changed = new Promise<void>((resolve) => {
    document.addEventListener('selectionchange', () => resolve(), { once: true });
  });
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(node, 0, node, node.length);
    await changed;
  });
}

/**
 * The bubble bar's entries, by test id.
 * @returns Every `doc-bubble-tool-*` on screen.
 */
function bubbleTools(): string[] {
  return [...document.querySelectorAll('[data-testid^="doc-bubble-tool-"]')].map((el) => el.getAttribute('data-testid')!);
}

describe('the selection bubble bar over a non-editable body', () => {
  it('gives a Commenter a Comment-only bar for words selected on the page, and takes it away when the page selection leaves the body', async () => {
    const editor = openReadOnly('commenter');
    const view = editor.prosemirrorView!;
    expect(view.dom.getAttribute('contenteditable')).toBe('false');

    await selectOnPage(textNodeOf(view.dom, 'alpha bravo'));
    await waitForBar();
    // ProseMirror read the page's selection into its own state: no transaction was dispatched by the test.
    const { from, to } = view.state.selection;
    expect(view.state.doc.textBetween(from, to)).toBe('alpha bravo');
    expect(view.hasFocus()).toBe(false);
    expect(bubbleTools()).toEqual(['doc-bubble-tool-comment']);

    const elsewhere = document.createElement('p');
    elsewhere.textContent = 'outside words';
    document.body.appendChild(elsewhere);
    await selectOnPage(elsewhere.firstChild as Text);
    await waitFor(() => {
      expect(bubbleTools()).toEqual([]);
    });
    // The editor's own selection did not change: the bar left on the page's selection alone.
    expect(view.state.doc.textBetween(view.state.selection.from, view.state.selection.to)).toBe('alpha bravo');
  });

  it('gives a Viewer no bar for the same selection', async () => {
    const editor = openReadOnly('viewer');
    const view = editor.prosemirrorView!;
    await selectOnPage(textNodeOf(view.dom, 'alpha bravo'));
    expect(view.state.doc.textBetween(view.state.selection.from, view.state.selection.to)).toBe('alpha bravo');
    await expect(waitForBar()).rejects.toThrow();
    expect(bubbleTools()).toEqual([]);
  });
});
