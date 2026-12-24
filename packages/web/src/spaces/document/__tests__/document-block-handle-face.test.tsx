// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1097: which button the strip shows, read off the row as the document holds
 * it now (A1, A9).
 *
 * The side menu's own state is stubbed to point at one row and never change,
 * which is what the library does while the pointer stays on that row
 * (`SideMenu.ts`) — and it names the row by its id only, so the face
 * has to follow the document.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import * as React from 'react';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import { TextSelection } from '@tiptap/pm/state';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { setBubbleBarUp } from '@web/spaces/document/document-bars';
import { BODY_ANCHOR, BODY_LAYER } from '@web/spaces/document/document-body-focus';

type Editor = ReturnType<typeof buildDocumentEditor>;

const side = vi.hoisted(() => ({
  editor: undefined as unknown,
  block: undefined as unknown,
  menu: {
    freezeMenu: vi.fn(),
    unfreezeMenu: vi.fn(),
    blockDragStart: (): undefined => undefined,
    blockDragEnd: (): undefined => undefined,
  },
}));

vi.mock('@blocknote/react', () => ({
  useBlockNoteEditor: () => side.editor,
  useExtension: () => side.menu,
  useExtensionState: () => (side.block as { id?: string } | undefined)?.id,
  useEditorState: () => side.block,
}));

const { DocumentBlockHandle } = await import(
  '@web/spaces/document/DocumentBlockHandle'
);

const mounted: Editor[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
});

/**
 * Opens an editor holding the given blocks and points the strip at one row.
 * @param blocks - What the document starts with.
 * @param index - The row the pointer is over.
 * @returns The editor.
 */
function openOver(blocks: unknown[], index: number): Editor {
  const editor = buildDocumentEditor({
    fragment: documentBodyFragment(new Y.Doc()),
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  editor.mount(root);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, blocks as never);
  side.editor = editor;
  side.block = editor.document[index];
  return editor;
}

describe('the strip on an empty paragraph (A1)', () => {
  it('shows the plus, which is not draggable', () => {
    openOver([{ type: 'paragraph', content: 'words' }, { type: 'paragraph' }], 1);
    render(<DocumentBlockHandle />);

    const plus = screen.getByTestId('doc-block-plus');
    expect(plus.getAttribute('draggable')).toBeNull();
    expect(screen.queryByTestId('doc-block-handle')).toBeNull();
  });

  it.each([
    ['a paragraph with words', { type: 'paragraph', content: 'words' }],
    ['an empty heading', { type: 'heading', props: { level: 1 } }],
    ['an empty list item', { type: 'bulletListItem' }],
  ])('shows the grip on %s', (_name, block) => {
    openOver([block], 0);
    render(<DocumentBlockHandle />);

    expect(screen.getByTestId('doc-block-handle')).toBeTruthy();
    expect(screen.queryByTestId('doc-block-plus')).toBeNull();
  });

  it('opens the insert entries, not the grip menu', () => {
    openOver([{ type: 'paragraph' }], 0);
    render(<DocumentBlockHandle />);

    fireEvent.click(screen.getByTestId('doc-block-plus'));

    expect(screen.getByTestId('doc-block-insert-heading-1')).toBeTruthy();
    expect(screen.getByTestId('doc-block-insert-divider')).toBeTruthy();
    expect(screen.queryByTestId('doc-block-row-duplicate')).toBeNull();
  });

  it('greys quote on a line already in a quote (A5)', () => {
    openOver([{ type: 'paragraph', props: { quoted: true } }], 0);
    render(<DocumentBlockHandle />);

    fireEvent.click(screen.getByTestId('doc-block-plus'));

    expect(
      screen.getByTestId('doc-block-insert-quote').getAttribute('aria-disabled'),
    ).toBe('true');
    expect(
      screen.getByTestId('doc-block-insert-heading-1').getAttribute('aria-disabled'),
    ).toBeNull();
  });
});

describe('the strip follows the row, not the snapshot (A9)', () => {
  it('turns into the grip once the line has words', () => {
    const editor = openOver([{ type: 'paragraph' }], 0);
    render(<DocumentBlockHandle />);
    expect(screen.getByTestId('doc-block-plus')).toBeTruthy();

    act(() => {
      editor.setTextCursorPosition((editor.document[0] as unknown as { id: string }).id, 'start');
      editor.insertInlineContent('x');
    });

    expect(screen.getByTestId('doc-block-handle')).toBeTruthy();
    expect(screen.queryByTestId('doc-block-plus')).toBeNull();
  });

  it('turns into the plus once the line is emptied', () => {
    const editor = openOver([{ type: 'paragraph', content: 'x' }], 0);
    render(<DocumentBlockHandle />);
    expect(screen.getByTestId('doc-block-handle')).toBeTruthy();

    act(() => {
      editor.updateBlock((editor.document[0] as unknown as { id: string }).id, { content: [] } as never);
    });

    expect(screen.getByTestId('doc-block-plus')).toBeTruthy();
  });
});

describe('the strip keeps its face through what the user started', () => {
  it('stays the grip through a drag that leaves the row empty, then ends it', () => {
    const editor = openOver([{ type: 'paragraph', content: 'x' }], 0);
    render(<DocumentBlockHandle />);
    const grip = screen.getByTestId('doc-block-handle');

    fireEvent.dragStart(grip);
    act(() => {
      editor.updateBlock((editor.document[0] as unknown as { id: string }).id, { content: [] } as never);
    });
    // Mid-drag the row is empty, but the drag's source has to keep its end.
    expect(screen.getByTestId('doc-block-handle')).toBe(grip);

    fireEvent.dragEnd(grip);
    expect(screen.getByTestId('doc-block-plus')).toBeTruthy();
  });

  it('freezes the menu for a drag off its handle, which is the drag\'s source, until the drag ends', () => {
    openOver([{ type: 'paragraph', content: 'x' }], 0);
    side.menu.freezeMenu.mockClear();
    side.menu.unfreezeMenu.mockClear();
    render(<DocumentBlockHandle />);
    const grip = screen.getByTestId('doc-block-handle');
    // Left to itself the menu goes on the first scroll, and a drag whose source
    // left the page sends its `dragend` nowhere the document hears (§5.2).
    fireEvent.dragStart(grip);
    expect(side.menu.freezeMenu).toHaveBeenCalledTimes(1);
    expect(side.menu.unfreezeMenu).not.toHaveBeenCalled();
    fireEvent.dragEnd(grip);
    expect(side.menu.unfreezeMenu).toHaveBeenCalledTimes(1);
  });

  it('hides the strip from the frame after its drag starts, keeping it in the page for the drag end', async () => {
    openOver([{ type: 'paragraph', content: 'x' }], 0);
    render(<DocumentBlockHandle />);
    const grip = screen.getByTestId('doc-block-handle');
    const strip = grip.closest<HTMLElement>('[data-row-id]')!;

    fireEvent.dragStart(grip);
    // Hidden during the dragstart itself, the source makes Chrome cancel the
    // drag; it goes from the next frame, once the drag is under way.
    expect(strip.classList.contains('invisible')).toBe(false);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    // The frozen menu does not follow the rows as the body scrolls under the
    // drag (inner#1350 §5.2), so it is hidden, not removed.
    expect(strip.classList.contains('invisible')).toBe(true);
    expect(grip.isConnected).toBe(true);

    fireEvent.dragEnd(grip);
    expect(strip.classList.contains('invisible')).toBe(false);
  });

  it('keeps the menu it opened while the row changes under it', () => {
    const editor = openOver([{ type: 'paragraph', content: 'x' }], 0);
    render(<DocumentBlockHandle />);
    fireEvent.click(screen.getByTestId('doc-block-handle'));
    expect(screen.getByTestId('doc-block-row-duplicate')).toBeTruthy();

    act(() => {
      editor.updateBlock((editor.document[0] as unknown as { id: string }).id, { content: [] } as never);
    });

    expect(screen.getByTestId('doc-block-row-duplicate')).toBeTruthy();
    expect(screen.queryByTestId('doc-block-insert-heading-1')).toBeNull();
  });

  it('greys quote as soon as the open line is quoted (A5)', () => {
    const editor = openOver([{ type: 'paragraph' }], 0);
    render(<DocumentBlockHandle />);
    fireEvent.click(screen.getByTestId('doc-block-plus'));
    expect(
      screen.getByTestId('doc-block-insert-quote').getAttribute('aria-disabled'),
    ).toBeNull();

    act(() => {
      editor.updateBlock((editor.document[0] as unknown as { id: string }).id, {
        props: { quoted: true },
      } as never);
    });

    expect(
      screen.getByTestId('doc-block-insert-quote').getAttribute('aria-disabled'),
    ).toBe('true');
  });
});

describe('the plus menu removes the line (A12)', () => {
  it('ends with a delete entry that takes the empty line away', () => {
    const editor = openOver([{ type: 'paragraph', content: 'keep' }, { type: 'paragraph' }], 1);
    render(<DocumentBlockHandle />);
    fireEvent.click(screen.getByTestId('doc-block-plus'));

    const remove = screen.getByTestId('doc-block-plus-delete');
    // The grip menu's own delete label, from the same message.
    expect(remove.textContent).toBe('Delete block');
    fireEvent.click(remove);

    expect(editor.document).toHaveLength(1);
  });

  it('greys delete on a document that holds only this line', () => {
    openOver([{ type: 'paragraph' }], 0);
    render(<DocumentBlockHandle />);
    fireEvent.click(screen.getByTestId('doc-block-plus'));

    expect(screen.getByTestId('doc-block-plus-delete').getAttribute('aria-disabled')).toBe('true');
  });
});

describe('delete is greyed only on the document\'s only block (A12)', () => {
  it('stays reachable on an empty line nested under the one top-level block', () => {
    const editor = openOver([{ type: 'paragraph', content: 'x', children: [{ type: 'paragraph' }] }], 0);
    side.block = (editor.document[0] as unknown as { children: unknown[] }).children[0];
    render(<DocumentBlockHandle />);
    fireEvent.click(screen.getByTestId('doc-block-plus'));

    const remove = screen.getByTestId('doc-block-plus-delete');
    expect(remove.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(remove);

    expect((editor.document[0] as unknown as { children: unknown[] }).children).toHaveLength(0);
  });
});

describe('the strip beside a selected block (inner#1127)', () => {
  it('stays on a picture the user clicked, which selects it whole', async () => {
    const { NodeSelection } = await import('@tiptap/pm/state');
    const editor = openOver(
      [
        { type: 'paragraph', content: 'words' },
        { type: 'image', props: { url: 'https://cdn.example/a.png', name: 'a' } },
      ],
      1,
    );
    const view = editor.prosemirrorView!;
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') at = pos;
      return at < 0;
    });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));

    render(<DocumentBlockHandle />);

    expect(screen.getByTestId('doc-block-handle')).toBeTruthy();
  });
});

describe('the strip and the bubble bar (inner#1127)', () => {
  it('is there over a selection the body let go of, with no bubble bar up', () => {
    const editor = openOver([{ type: 'paragraph', content: 'words here' }, { type: 'paragraph', content: 'more' }], 1);
    const pm = editor.prosemirrorView!;
    act(() => {
      pm.dispatch(pm.state.tr.setSelection(TextSelection.create(pm.state.doc, 2, 6)));
    });
    render(<DocumentBlockHandle />);

    expect(screen.queryByTestId('doc-block-handle')).not.toBeNull();
  });

  it('stands aside while the bubble bar is up', () => {
    const editor = openOver([{ type: 'paragraph', content: 'words here' }, { type: 'paragraph', content: 'more' }], 1);
    render(<DocumentBlockHandle />);
    expect(screen.queryByTestId('doc-block-handle')).not.toBeNull();

    act(() => {
      setBubbleBarUp(editor, true);
    });

    expect(screen.queryByTestId('doc-block-handle')).toBeNull();
  });
});

describe('the strip as a layer of the body (inner#1127)', () => {
  it('carries the body layer mark, belonging on the row it is for', () => {
    const editor = openOver([{ type: 'paragraph', content: 'words' }], 0);
    render(<DocumentBlockHandle />);

    const layer = screen.getByTestId('doc-block-handle').closest(`[${BODY_LAYER}]`);
    const id = (editor.document[0] as { id: string }).id;
    expect(layer?.getAttribute(BODY_ANCHOR)).toBe(`block:${id}`);
  });
});
