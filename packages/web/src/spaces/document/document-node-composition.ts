// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An input method started on a selected divider or picture writes nothing
 * (#124, A5).
 *
 * A key typed on a node selection is already refused by BlockNote's
 * `NodeSelectionKeyboard`; an input method goes around it. By the time
 * `compositionstart` reaches ProseMirror the browser has moved its own
 * selection into the nearest text and ProseMirror has followed it, so the
 * composed characters land at the end of the line above (probe reading b).
 *
 * The shape is Lexical's: a composition that begins on a whole-node selection
 * is kept out of the model (`LexicalEvents.ts`'s `onCompositionStart` and
 * `beforeinput` both require a range selection). How it is kept out is in
 * `held-composition.ts`; a change arriving through Yjs is a co-editor's and
 * lands.
 *
 * The selection needs no putting back: every local move is refused, and a
 * co-editor's change restores a node selection itself (`y-prosemirror` 1.3.7,
 * `restoreRelativeSelection` in `sync-plugin.js:249-275`).
 */

import { createExtension } from '@blocknote/core';
import { NodeSelection, Plugin } from '@tiptap/pm/state';

import { compositionHold } from '@web/features/collab-editor/held-composition';
import { fromYjs } from '@web/spaces/document/document-yjs-origin';

/**
 * The extension that keeps an input method off a selected node.
 * @returns The extension, for the assembly to register.
 */
export const documentNodeCompositionExtension = createExtension(() => {
  const hold = compositionHold((view) => view.state.selection instanceof NodeSelection);
  return {
    key: 'document-node-composition',
    prosemirrorPlugins: [
      new Plugin({
        filterTransaction: (tr, state) => fromYjs(tr) || !hold.refuses(tr, state),
        view: hold.attach,
      }),
    ],
  } as never;
});
