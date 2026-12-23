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
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { ReplaceAroundStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import { CONTENT_DECORATION } from '@web/spaces/document/document-view-state';

/** The attribute on such a line's block. */
const LINE_EMPTY = { 'data-line-empty': '' };

const emptyLineKey = new PluginKey<DecorationSet>('documentEmptyLine');

/**
 * Whether a line holds nothing but white space and line breaks.
 * @param line - The line.
 * @returns True when it does.
 */
function isBlank(line: PMNode): boolean {
  return line.children.every((part) => part.type.name === 'hardBreak' || (part.isText && part.text!.trim() === ''));
}

/**
 * The marks of the empty lines a range touches.
 * @param doc - The document.
 * @param from - Where the range starts.
 * @param to - Where it ends.
 * @returns The marks, and the lines it touches.
 */
function emptyLines(doc: PMNode, from = 0, to = doc.content.size): { marks: Decoration[]; lines: { from: number; to: number }[] } {
  const marks: Decoration[] = [];
  const lines: { from: number; to: number }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const end = pos + node.nodeSize;
    lines.push({ from: pos, to: end });
    if (isBlank(node)) marks.push(Decoration.node(pos, end, LINE_EMPTY, CONTENT_DECORATION));
    return false;
  });
  return { marks, lines };
}

/**
 * The marks after a transaction, reading again only the lines it changed. A
 * step that wraps or lifts lines (Tab, Shift+Tab) leaves the mapped set's tree
 * without some of its marks, so it is built again, keeping the marks it has.
 * @param tr - The transaction.
 * @param marks - The marks before it.
 * @returns The marks.
 */
function afterChange(tr: Transaction, marks: DecorationSet): DecorationSet {
  const mapped = marks.map(tr.mapping, tr.doc);
  if (tr.steps.some((step) => step instanceof ReplaceAroundStep)) {
    const kept = new Map(mapped.find().map((mark) => [`${mark.from}:${mark.to}`, mark]));
    return DecorationSet.create(tr.doc, emptyLines(tr.doc).marks.map((mark) => kept.get(`${mark.from}:${mark.to}`) ?? mark));
  }
  const changed = tr.changedRange();
  if (changed === null) return mapped;
  // Joining or splitting can leave the range between two lines: both are read.
  const { marks: fresh, lines } = emptyLines(tr.doc, Math.max(0, changed.from - 1), Math.min(tr.doc.content.size, changed.to + 1));
  const old = lines.flatMap((line) => mapped.find(line.from, line.to).filter((mark) => mark.from >= line.from && mark.to <= line.to));
  return mapped.remove(old).add(tr.doc, fresh);
}

/** The extension that marks them, for the assembly to register. */
export const documentEmptyLineExtension = createExtension(({ editor }) => ({
  key: 'documentEmptyLine',
  prosemirrorPlugins: [
    new Plugin<DecorationSet>({
      key: emptyLineKey,
      state: {
        init: (_, state) => DecorationSet.create(state.doc, emptyLines(state.doc).marks),
        apply: (tr, marks) => (tr.docChanged ? afterChange(tr, marks) : marks),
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
