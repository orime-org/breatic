// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The document's comment entries under the Commenter role (inner#2291 design 7): a Commenter's body is read-only,
 * yet selecting words brings up a bar holding Comment and nothing else, and a picture, video or audio block offers
 * Comment. A Viewer gets neither, as today.
 */

import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  closeShared,
  focusBody,
  mountDocumentEditor,
  openSharedBody,
  selectBlockText,
  waitForBar,
} from '@web/spaces/document/__tests__/bubble-bar-harness';

afterEach(() => {
  cleanup();
  closeShared();
});

const PICTURE = { id: 'pic', type: 'image', props: { url: 'https://cdn.test/a.png', name: 'a.png' } };

/**
 * The bubble bar's entries, by test id.
 * @returns Every `doc-bubble-tool-*` on screen.
 */
function bubbleTools(): string[] {
  return [...document.querySelectorAll('[data-testid^="doc-bubble-tool-"]')].map((el) => el.getAttribute('data-testid')!);
}

describe('the selection bubble bar by role', () => {
  it('shows a Commenter a bar holding only Comment over a read-only body', async () => {
    const editor = openSharedBody('<p>alpha bravo</p>');
    mountDocumentEditor(editor, true, 'project-1', false, 'commenter');
    focusBody(editor);
    selectBlockText(editor, 'alpha bravo');
    await waitForBar();
    expect(bubbleTools()).toEqual(['doc-bubble-tool-comment']);
    expect(screen.queryByTestId('doc-bubble-ai')).toBeNull();
  });

  it('shows a Viewer no bar, as today', async () => {
    const editor = openSharedBody('<p>alpha bravo</p>');
    mountDocumentEditor(editor, true, 'project-1', false, 'viewer');
    focusBody(editor);
    selectBlockText(editor, 'alpha bravo');
    await expect(waitForBar()).rejects.toThrow();
    expect(bubbleTools()).toEqual([]);
  });
});

describe('the media block toolbar by role', () => {
  /**
   * Opens a document holding one picture, with comments wired, for a role: read-only below Editor.
   * @param role - The user's role.
   * @returns The picture's row in the body.
   */
  function openPicture(role: 'editor' | 'commenter' | 'viewer'): HTMLElement {
    const editor = openSharedBody('', () => ({ role, viewerId: 'u1' }));
    mountDocumentEditor(editor, role !== 'editor', 'project-1', false, role);
    act(() => {
      editor.replaceBlocks(editor.document, [PICTURE] as never);
    });
    return editor.prosemirrorView!.dom.querySelector<HTMLElement>('.bn-block-outer[data-id="pic"]')!;
  }

  it('offers a Commenter Comment on a picture, and none of the editing actions', () => {
    const row = openPicture('commenter');
    const bar = within(row).getByTestId('doc-media-toolbar');
    expect(within(bar).getByTestId('doc-media-comment')).toBeInTheDocument();
    expect(within(bar).queryByTestId('doc-media-delete')).toBeNull();
  });

  it('offers an Editor Comment, as today', () => {
    const row = openPicture('editor');
    expect(within(row).getByTestId('doc-media-comment')).toBeInTheDocument();
  });

  it('offers a Viewer no Comment, as today', () => {
    const row = openPicture('viewer');
    expect(within(row).queryByTestId('doc-media-comment')).toBeNull();
  });
});
