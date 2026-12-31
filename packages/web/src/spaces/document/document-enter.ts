// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What Enter does inside a quote.
 *
 * A quote is a prop on the block in this Space, not a container around it, so
 * every block BlockNote's Enter creates has to be told it is inside one.
 * BlockNote's handler tries four things in order, and two of them make a new
 * block:
 *
 * - An empty block with the caret at its start gets a fresh `paragraph`
 *   container built from `createAndFill()`, with no attributes at all.
 * - A non-empty block is split, with `keepProps` set to whether the caret sits
 *   at the block's start — so ending a line and pressing Enter passes
 *   `attrs: {}`.
 *
 * Either way the writer lands outside the quote they were writing in. This
 * handler takes over only for blocks that are inside a quote, and mirrors what
 * BlockNote would have done for each case, quote included. Everything else —
 * an unquoted block, a hard break, lifting an empty indented block out a level
 * — falls straight through.
 */

import {
  createExtension,
  getBlockInfoNearPos,
  type BlockNoteEditor,
} from '@blocknote/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
} from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';

import { compositionEnd, type CompositionEnd } from '@web/lib/composition-end';
import { holdsWholeCell } from '@web/spaces/document/document-cell-content-selection';
import { BodyEdgeSelection } from '@web/spaces/document/document-body-edge-selection';
import { ColumnSpanSelection } from '@web/spaces/document/document-column-span-selection';
import { heldTables, makeWay } from '@web/spaces/document/document-table-leave-selection';
import { inLegacyCell } from '@web/spaces/document/document-table-legacy';
import { takesAdd } from '@web/spaces/document/document-takes-add';
import {
  QUOTED,
  splitCarryingQuote,
  type ListEditor,
} from '@web/spaces/document/document-list-block';

/**
 * The four block types that answer Enter with a handler of their own.
 *
 * Each registers that handler with the block, and this file's binding runs
 * FIRST — measured, `document-enter` sits at priority 111 against their 101,
 * and tiptap runs the higher number first. So reaching them is what declining
 * here is for: claim one of these and the block's own answer never happens.
 * The three list items split and carry their kind across; a code block takes
 * a newline inside itself.
 */
const OWN_ENTER_TYPES = [
  'numberedListItem',
  'bulletListItem',
  'checkListItem',
  'codeBlock',
] as const;

/**
 * Enter, for a block that sits inside a quote.
 * @param editor - The editor Enter was pressed in.
 * @returns Whether this handler claimed the key.
 */
function handleQuotedEnter(editor: ListEditor): boolean {
  return editor.transact((tr) => {
    // Read at `from`, the end of the selection the cut falls on. Asking the
    // selection instead reads its ANCHOR — the end the drag started at — so
    // the same highlight named a different block depending on which way it
    // was drawn, and the quote test below answered for the wrong one.
    const info = getBlockInfoNearPos(tr, tr.selection.from);
    if (!info.hasContent) {
      return false;
    }
    const { content: blockContent, block: bnBlock, children: childContainer } = info;
    const type = blockContent.node.type.name;

    if (OWN_ENTER_TYPES.some((ownType) => ownType === type)) {
      // These answer Enter themselves and this file runs first, so declining
      // is what lets them. Measured priorities: `document-enter` 111, the
      // three list extensions and `code-block-keyboard-shortcuts` 101, and
      // tiptap runs the higher number first. The quote is a prop on the block,
      // so it rides along whatever they do — a list item carries it across a
      // split, and a code block takes a newline without splitting at all.
      return false;
    }
    if (blockContent.node.attrs[QUOTED] !== true) {
      return false;
    }

    const atBlockStart = tr.selection.$from.parentOffset === 0;
    // Both of the reads below are about the block the selection OPENS in, and
    // both stay true once it runs past that block. The empty branch answers by
    // opening a block rather than replacing anything, so a selection reaching
    // it would leave what the user highlighted where it was.
    const blockEmpty = tr.selection.empty && blockContent.node.childCount === 0;
    // Indented means nested under another block; a block at the top of a
    // table cell is at the top of that cell's own body (inner#1619).
    const $block = tr.doc.resolve(bnBlock.beforePos);
    const indented = $block.depth > 1 && $block.parent.type.name === 'blockGroup';

    if (blockEmpty) {
      // An empty selection sits in a textblock, so the caret is at offset 0.
      // The one carrier of `quoted` with no content, the divider, only ever
      // holds a node selection, and Enter over that went to
      // `handleWholeBlockEnter` above. `blocknote-schema.test.ts` holds that.
      if (indented) {
        // BlockNote lifts this one out a level, which creates no block and so
        // loses no props.
        return false;
      }
      openBlockAt(tr, bnBlock.afterPos, { [QUOTED]: true }, childContainer);
      return true;
    }

    tr.deleteSelection();
    tr.scrollIntoView();
    return splitCarryingQuote(tr, tr.selection.from, atBlockStart, atBlockStart);
  });
}

/**
 * Enter's split at the caret a range taken away leaves, where the line before
 * the caret has words: the new line a paragraph, as the library's Enter over
 * a range makes it. Left to the library, the caret goes to the input rules
 * first (BlockNote's Enter sidecar), which a range never reaches: words left
 * before it that read as a shorthand, `##` or `-`, would turn the line into a
 * heading or a list item and open no line.
 *
 * A line whose words all went splits into another of its kind here too, as the
 * library's Enter over a range does: at an empty line that Enter opens a
 * paragraph, and an empty list item leaves the list. At the start of a line and
 * on the blocks answering Enter themselves the input rules have nothing to
 * read, so those stay the library's.
 * @param editor - The editor Enter was pressed in.
 * @returns Whether the line was split here.
 */
function splitAfterRange(editor: ListEditor): boolean {
  return editor.transact((tr) => {
    const { $from, from } = tr.selection;
    if (!tr.selection.empty) return false;
    const info = getBlockInfoNearPos(tr, from);
    if (!info.hasContent) return false;
    const { type, childCount } = info.content.node;
    const emptied = childCount === 0 && type.spec.code !== true;
    if (!emptied && ($from.parentOffset === 0 || OWN_ENTER_TYPES.some((name) => name === type.name))) return false;
    tr.scrollIntoView();
    return splitCarryingQuote(tr, from, emptied, emptied);
  });
}

/**
 * Opens an empty paragraph block at a position, with the caret inside it.
 *
 * All three paths into a new block want this and none can ask BlockNote for
 * it: what goes in is a `blockContainer`, which is the only thing a
 * `blockGroup` accepts, and the caret lands two positions in — past the
 * container and past the paragraph.
 * @param tr - The transaction to write into.
 * @param at - Where the new block goes.
 * @param attrs - What to build the paragraph with. Left out, the schema's
 *   defaults apply, and `quoted` defaults to false.
 * @param child - The block group to move under the new block, for the caller
 *   carrying one over. Its own range goes with it: the group is copied in
 *   beside the paragraph and the original taken out here, so no caller is
 *   left holding half of the move.
 * @param child.node - The group itself.
 * @param child.beforePos - Where it starts, before the insert.
 * @param child.afterPos - Where it ends, before the insert.
 */
function openBlockAt(
  tr: Transaction,
  at: number,
  attrs?: Record<string, unknown>,
  child?: { node: PMNode; beforePos: number; afterPos: number },
): void {
  const paragraph = tr.doc.type.schema.nodes['paragraph'];
  const container = tr.doc.type.schema.nodes['blockContainer'];
  if (!paragraph || !container) {
    return;
  }
  tr.insert(
    at,
    container.create(
      null,
      child === undefined
        ? paragraph.create(attrs)
        : [paragraph.create(attrs), child.node],
    ),
  );
  tr.setSelection(TextSelection.create(tr.doc, at + 2));
  tr.scrollIntoView();
  if (child !== undefined) {
    // The positions are the ones from before the insert, and the insert went
    // in after them — a block's own children sit inside it, which ends where
    // the new block begins.
    tr.delete(child.beforePos, child.afterPos);
  }
}

/**
 * Enter with the whole document selected.
 *
 * What it gets is somewhere to write at the end, with the caret in it, and the
 * text untouched — Enter is not a request to replace the document.
 *
 * Answered before anything else looks at the key because BlockNote's own
 * `splitBlock` raises on this selection: `splitBlock.ts:77` hands the
 * selection straight to `tr.split`, and a whole-document selection resolves
 * outside every block, so `prosemirror-transform` reads `copy` off an
 * undefined parent. That throw reaches the keydown handler.
 * @param editor - The editor Enter was pressed in.
 * @returns True, having handled the key.
 */
function handleWholeDocumentEnter(editor: ListEditor): boolean {
  editor.transact((tr) => {
    openBlockAt(tr, tr.doc.content.size - 1);
  });
  return true;
}

/**
 * Enter with one whole block selected.
 *
 * A user reaches this by holding the platform's select-node modifier over a
 * block, and what Enter gets them is a new block after that one — the block
 * they selected untouched, which is what every editor with a block handle
 * does.
 *
 * Answered here because BlockNote's own answer raises:
 * `NodeSelectionKeyboard.ts` inserts a bare `paragraph`, which a
 * `blockGroup` does not accept.
 *
 * The new block goes after the whole CONTAINER. The gesture selects the
 * content node — measured in a browser, `Cmd`-clicking a paragraph leaves
 * `.ProseMirror-selectednode` on `div.bn-block-content` — and a container
 * holds `blockContent blockGroup?`, so the position after that node is
 * inside the container whenever anything is indented under the block.
 * Opening a block there splits the container and the indented blocks move
 * out from under their parent.
 * @param editor - The editor Enter was pressed in.
 * @returns True, having handled the key.
 */
function handleWholeBlockEnter(editor: ListEditor): boolean {
  editor.transact((tr) => {
    const info = getBlockInfoNearPos(tr, tr.selection.from);
    if (!info.hasContent) {
      return;
    }
    // The quote rides across, the way it does on every other path into a new
    // block (A7b). It is a prop on each block here, so a block built from the
    // schema's defaults opens outside the quote and cuts the run in two.
    openBlockAt(tr, info.block.afterPos, {
      [QUOTED]: info.content.node.attrs[QUOTED],
    });
  });
  return true;
}

/**
 * Turns words selected from their end to their start around. The handlers of
 * the blocks and the library read the block a selection was begun in, where
 * the break falls on the one it opens in.
 * @param editor - The editor a key was pressed in.
 */
function selectForward(editor: ListEditor): void {
  const { selection } = editor.prosemirrorState;
  const { anchor, head } = selection;
  if (selection instanceof TextSelection && anchor > head) editor.transact((tr) => tr.setSelection(TextSelection.create(tr.doc, head, anchor)));
}

/** The key of the plugin that watches for a composition ending. */
const imeKey = new PluginKey('document-enter-ime');

/**
 * Watches for the end of a composition, so the Enter binding can leave the
 * keystroke that ends it to the input method (`@web/lib/composition-end`).
 *
 * `prosemirror-view` clears its own `view.composing` on the first line of the
 * keydown handler and guards the window that follows with
 * `safari && Math.abs(Date.now() - view.input.compositionEndedAt) < 500`
 * (`prosemirror-view@1.42.2`, `dist/index.js:3547`), which on Chrome —
 * `navigator.vendor` reads "Google Inc." — is no guard at all. Measured in a
 * browser: a numbered item ended up holding the two committed characters
 * followed by the raw pinyin of the next word, the block split between them.
 * @param ended - The composition ends, shared with the Enter binding.
 * @returns The ProseMirror plugin.
 */
function imeWatchPlugin(ended: CompositionEnd): Plugin {
  return new Plugin({
    key: imeKey,
    props: {
      handleDOMEvents: {
        compositionend: () => {
          ended.mark();
          // Claiming nothing: what the editor does with the composed text is
          // its own business, and this only watches for the key that follows.
          return false;
        },
      },
    },
  });
}

/**
 * The extension that binds Enter for the whole document.
 *
 * Runs BEFORE the handlers the blocks register, so what it declines is what
 * reaches them. What it answers is what no block can: the two selection kinds
 * that are not resolved inside any block, the quote, which is a prop rather
 * than a block type, and the keystroke that accepted a candidate — declining
 * that one would hand it straight to the list and code-block handlers this
 * file runs ahead of.
 * @returns The extension, for the assembly to register.
 */
export const documentEnterExtension = createExtension(() => {
  const ended = compositionEnd();

  return {
    key: 'document-enter',
    // Read by other key handlers too (the slash menu): a menu that opens on
    // the commit itself has to see the composition that just ended, so one
    // tracker lives as long as the editor (inner#1125 design 5.4).
    compositionEnd: ended,
    // Ahead of the code block's own Enter, which asks only what type the
    // caret's block is and answers with `insertText`. Over a node selection
    // that replaces the whole block, so the two selection kinds this file
    // answers for never reached it.
    runsBefore: ['code-block-keyboard-shortcuts', 'document-table-keys'],
    prosemirrorPlugins: [imeWatchPlugin(ended)],
    keyboardShortcuts: {
      Enter: ({ editor }: { editor: ListEditor }) => {
        // Claimed for as long as the flag stands, which lasts until the
        // release the plugin queued gets its turn. One keystroke reports as
        // MORE THAN ONE keydown — Chrome sends 229 while the input method owns
        // the key and 13 once it lets go — and a guard that cleared itself
        // here answered the first and let the second split the block. Clearing
        // is the timer's job alone.
        if (ended.justEnded()) {
          return true;
        }
        selectForward(editor);
        // Over selected cells, and in a stored table's cell, Enter is
        // `document-table-keys`'s, which runs after this. In a cell of a
        // table whose cells hold blocks it is the body's own, below.
        if (
          editor.prosemirrorState.selection instanceof CellSelection ||
          inLegacyCell(editor.prosemirrorState.selection.$head)
        ) {
          return false;
        }
        // A range reaching past an end of the body, one taking a table whole
        // (inner#1619 T14), one running across columns, or one covering a
        // cell's every block (which would otherwise take the cell out of its
        // row), goes through its own replace; what is left is a caret in
        // text, which takes the ordinary Enter below, the quote of the line
        // it is on included. Left to the library, the split is placed
        // at the range's start, which can be the edge, outside any line
        // (#124, A6), or in the table it took away.
        const tookRange =
          editor.prosemirrorState.selection instanceof BodyEdgeSelection ||
          editor.prosemirrorState.selection instanceof ColumnSpanSelection ||
          heldTables(editor.prosemirrorState.selection) !== null ||
          holdsWholeCell(editor.prosemirrorState.selection);
        if (tookRange) {
          // The range and the split are two transactions, as a drag's are (`dropAsPaste`).
          if (!takesAdd(editor.prosemirrorState)) return true;
          editor.transact((tr) => makeWay(tr));
        }
        const { selection } = editor.prosemirrorState;
        if (selection instanceof AllSelection) {
          return handleWholeDocumentEnter(editor);
        }
        // A whole BLOCK selected, which the branch below answers by opening
        // one after it. An inline atom can carry a node selection too — a
        // stand-in for content this build has no vocabulary for is one, and
        // clicking it selects it — and Enter over that is Enter inside a line,
        // so it takes the ordinary route.
        if (selection instanceof NodeSelection && !selection.node.isInline) {
          return handleWholeBlockEnter(editor);
        }
        // The range's own split first: it carries the whole line, its quote
        // included, where the quote's Enter opens a plain quoted line.
        return (tookRange && splitAfterRange(editor)) || handleQuotedEnter(editor);
      },
      // A line break belongs inside a line. A whole selected block has none to
      // break, and neither has the end of a selection reaching past the first or
      // last block, which is where the library puts the break: the key does
      // nothing there, the same as a typed character or an input method on a
      // selected divider (#124, A5).
      // Left to the library, it nests an empty child holding a hard break
      // under the block and leaves the selection where it was.
      'Shift-Enter': ({ editor }: { editor: ListEditor }) => {
        selectForward(editor);
        const { selection } = editor.prosemirrorState;
        // The library puts the break at the selection's head and leaves what
        // is selected. Were that taken away first, it would find an empty list
        // item or indented line, which it turns into a plain one. Over code it
        // opens a line under it, but for code in a table that goes whole.
        if (selection instanceof TextSelection && !selection.empty && (!selection.$from.parent.type.spec.code || (heldTables(selection)?.from ?? null) !== null)) {
          editor.transact((tr) => {
            makeWay(tr);
            // A selection that ended in code leaves the caret in what is left of it.
            if (tr.selection.$from.parent.type.spec.code) tr.insertText('\n').scrollIntoView();
            else if (tr.selection instanceof TextSelection) tr.replaceSelectionWith(tr.doc.type.schema.nodes['hardBreak']!.create()).scrollIntoView();
          });
          return true;
        }
        return (
          (selection instanceof NodeSelection && !selection.node.isInline) ||
          selection instanceof BodyEdgeSelection
        );
      },
    },
  } as never;
});

/**
 * The body's composition-end tracker, the one the Enter binding reads, for
 * any other key handler of the same editor (inner#1125 design 5.4).
 * @param editor - The editor.
 * @returns The tracker, or undefined when the editor has no Enter extension.
 */
export function compositionEndOf(
  editor: Pick<BlockNoteEditor<never, never, never>, 'getExtension'>,
): CompositionEnd | undefined {
  const extension = editor.getExtension(documentEnterExtension) as { compositionEnd?: CompositionEnd } | undefined;
  return extension?.compositionEnd;
}
