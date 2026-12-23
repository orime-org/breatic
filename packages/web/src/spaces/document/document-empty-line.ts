// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Marks the lines that hold no words of the user's (inner#2466), which then
 * run with the page rather than left to right (`index.css`). The stylesheet
 * cannot tell them by themselves: a collaborator's caret or the insert menu's
 * trigger and query in an empty line are elements there, and in a line with
 * words the very same ones stand beside text that no selector sees.
 */

import { createExtension } from '@blocknote/core';
import { SuggestionMenu } from '@blocknote/core/extensions';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import { CONTENT_DECORATION } from '@web/spaces/document/document-view-state';

/** The attribute on such a line's block. */
const LINE_EMPTY = { 'data-line-empty': '' };

const emptyLineKey = new PluginKey<DecorationSet>('documentEmptyLine');

/**
 * The marks of a document's empty lines.
 * @param doc - The document.
 * @returns Them.
 */
function emptyLines(doc: PMNode): DecorationSet {
  const marks: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.content.size === 0) marks.push(Decoration.node(pos, pos + node.nodeSize, LINE_EMPTY, CONTENT_DECORATION));
    return false;
  });
  return DecorationSet.create(doc, marks);
}

/** The extension that marks them, for the assembly to register. */
export const documentEmptyLineExtension = createExtension(({ editor }) => ({
  key: 'documentEmptyLine',
  prosemirrorPlugins: [
    new Plugin<DecorationSet>({
      key: emptyLineKey,
      state: {
        init: (_, state) => emptyLines(state.doc),
        apply: (tr, marks) => (tr.docChanged ? emptyLines(tr.doc) : marks),
      },
      props: {
        decorations: (state) => {
          const marks = emptyLineKey.getState(state)!;
          const menu = editor.getExtension(SuggestionMenu)?.prosemirrorPlugins[0].getState(state);
          const { $from } = state.selection;
          if (menu === undefined || $from.parent.textContent !== menu.triggerCharacter + menu.query) return marks;
          return marks.add(state.doc, [Decoration.node($from.before(), $from.after(), LINE_EMPTY)]);
        },
      },
    }),
  ],
}) as never);
