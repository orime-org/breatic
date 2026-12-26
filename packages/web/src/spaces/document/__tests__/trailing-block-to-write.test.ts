// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * There is always somewhere to start writing at the end of a document.
 *
 * The last block can be one a caret cannot leave — a code block swallows Enter
 * — so without this a user has no way past it.
 *
 * BlockNote answers it with `TrailingNodeExtension`, and the shape of that
 * answer is what makes it safe in a shared document: the affordance is a WIDGET
 * DECORATION, so it is not part of the content. Nothing is written until the
 * user presses it, nothing is broadcast, nothing lands on anyone's undo
 * stack, and a viewer never sees one. Those are the three things this pins,
 * because they are the ones a change upstream could take away quietly.
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as Y from 'yjs';
import { TextSelection } from '@tiptap/pm/state';

import { documentBodyFragment, encodeInitialSpaceContent } from '@breatic/shared';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { ARABIC, layOutRightToLeft } from '@web/spaces/document/__tests__/rtl-fixtures';

const live: ReturnType<typeof buildDocumentEditor>[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
  live.splice(0).forEach((editor) => {
    editor.unmount();
  });
  containers.splice(0).forEach((element) => {
    element.remove();
  });
});

/** One render is enough for the decoration to reach the page. */
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 40);
  });
}

/**
 * Opens a document on the page holding the given blocks.
 * @param blocks - The body, one entry per block.
 * @returns The editor, its container, and the shared document.
 */
async function open(
  blocks: { type: string; content?: string }[],
): Promise<{
  editor: ReturnType<typeof buildDocumentEditor>;
  container: HTMLElement;
  doc: Y.Doc;
}> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, encodeInitialSpaceContent('document'));
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc) });
  live.push(editor);
  const container = document.createElement('div');
  document.body.appendChild(container);
  containers.push(container);
  editor.mount(container);
  editor.replaceBlocks(editor.document, blocks as never);
  await settle();
  return { editor, container, doc };
}

/** The affordance at the end of the document, if one is drawn. */
function trailing(container: HTMLElement): HTMLElement | null {
  return container.querySelector('.bn-trailing-block');
}

describe('somewhere to write at the end of the document', () => {
  it('offers one past a last block a caret cannot follow', async () => {
    const { editor, container } = await open([
      { type: 'codeBlock', content: 'const a = 1' },
    ]);
    const widget = trailing(container);
    expect(widget).not.toBeNull();

    widget!.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    await settle();

    const types = (editor.document as { type: string }[]).map(
      (block) => block.type,
    );
    expect(types).toEqual(['codeBlock', 'paragraph']);
  });

  it('writes nothing into the shared document until it is pressed', async () => {
    const { doc, container } = await open([
      { type: 'codeBlock', content: 'const a = 1' },
    ]);
    expect(trailing(container)).not.toBeNull();

    // The decoration is drawn, and the shared document does not know about it.
    const group = documentBodyFragment(doc).get(0) as Y.XmlElement;
    expect(group.length).toBe(1);
  });

  it('offers nothing when the last block is already an empty paragraph', async () => {
    // There is a block to type in, so a second one would be in the way.
    const { container } = await open([
      { type: 'paragraph', content: 'written' },
      { type: 'paragraph' },
    ]);

    expect(trailing(container)).toBeNull();
  });

  it('offers nothing to a viewer', async () => {
    // The server drops a viewer's update without an error, so a write here
    // would be a permanent local divergence with nothing to signal it.
    const { editor, container } = await open([
      { type: 'codeBlock', content: 'const a = 1' },
    ]);
    expect(trailing(container)).not.toBeNull();

    editor.isEditable = false;
    await settle();

    expect(trailing(container)).toBeNull();
  });
});

describe('the presses it acts on', () => {
  /**
   * Presses the affordance with the given mouse state.
   * @param container - The mounted container.
   * @param init - What the pointer carried.
   */
  function pressWidget(container: HTMLElement, init: MouseEventInit): void {
    trailing(container)!.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init }),
    );
  }

  const IGNORED: [string, MouseEventInit][] = [
    ['the right button', { button: 2 }],
    ['the middle button', { button: 1 }],
    ['Shift held', { button: 0, shiftKey: true }],
    ['Meta held', { button: 0, metaKey: true }],
    ['Ctrl held', { button: 0, ctrlKey: true }],
    ['Alt held', { button: 0, altKey: true }],
  ];

  IGNORED.forEach(([label, init]) => {
    it(`writes nothing for ${label}`, async () => {
      // A modifier or a second button turns a press into a different gesture,
      // and none of them says "start writing here" — the editor this Space
      // replaced turned every one of them away for that reason.
      const { editor, container } = await open([
        { type: 'codeBlock', content: 'const a = 1' },
      ]);
      pressWidget(container, init);
      await settle();

      expect((editor.document as { type: string }[]).map((b) => b.type)).toEqual(
        ['codeBlock'],
      );
    });
  });

  it('still opens one for a plain left press', async () => {
    const { editor, container } = await open([
      { type: 'codeBlock', content: 'const a = 1' },
    ]);
    pressWidget(container, { button: 0 });
    await settle();

    expect((editor.document as { type: string }[]).map((b) => b.type)).toEqual([
      'codeBlock',
      'paragraph',
    ]);
  });
});

describe('the arrows with the caret at the end of the body (inner#2466)', () => {
  /**
   * Presses an arrow with the caret in the last line.
   * @param words - The last line's words.
   * @param key - The arrow.
   * @param options - How it is pressed.
   * @param options.shift - Whether Shift is held.
   * @param options.fromEnd - How far before the end of the line the caret is.
   * @returns Whether the editor kept the key from the browser, which would move the caret.
   */
  async function kept(words: string, key: string, { shift = false, fromEnd = 0 } = {}): Promise<boolean> {
    const { editor } = await open([{ type: 'paragraph', content: 'first' }, { type: 'paragraph', content: words }]);
    const view = editor.prosemirrorView!;
    const end = TextSelection.atEnd(view.state.doc).head;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end - fromEnd)));
    const event = new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true });
    const handled = view.someProp('handleKeyDown', (handler) => handler(view, event)) ?? false;
    expect(event.defaultPrevented).toBe(handled);
    return handled;
  }

  it.each([
    ['an Arabic line on an English page', 'ltr', ARABIC.below, 'ArrowLeft', 'ArrowRight'],
    ['an Arabic line on an Arabic page', 'rtl', ARABIC.below, 'ArrowLeft', 'ArrowRight'],
    ['an English line on an English page', 'ltr', 'last', 'ArrowRight', 'ArrowLeft'],
    ['an English line on an Arabic page', 'rtl', 'last', 'ArrowRight', 'ArrowLeft'],
  ] as const)('stop only where they point past the end of %s', async (_line, page, words, past, back) => {
    if (page === 'rtl') layOutRightToLeft();

    expect(await kept(words, past)).toBe(true);
    expect(await kept(words, 'ArrowDown')).toBe(true);
    expect(await kept(words, back)).toBe(false);
    expect(await kept(words, past, { fromEnd: 1 })).toBe(false);
  });

  it.each([
    ['Arabic', ARABIC.below],
    ['English', 'last'],
  ])('go to the browser with Shift held, sideways, in an %s line', async (_line, words) => {
    expect(await kept(words, 'ArrowLeft', { shift: true })).toBe(false);
    expect(await kept(words, 'ArrowRight', { shift: true })).toBe(false);
  });
});
