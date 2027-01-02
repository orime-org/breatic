// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one way to bind a TipTap editor to a Yjs document.
 *
 * Every collaborative editor in the product needs the same four things, and
 * getting any of them wrong is silent: history that belongs to the shared undo
 * manager rather than a second client-blind stack, a selection hand-off so undo
 * restores the caret, a caret refresh so collaborators do not vanish on Enter,
 * and caret rendering that never inlines a remote client's colour string.
 *
 * They were assembled by hand in each editor, which is how the document editor
 * shipped without the caret refresh: it was written by reading the canvas
 * editor and copying what looked necessary. The next editor — comments, a
 * timeline — would have done the same and dropped something else. So the list
 * lives here, once, and a new editor gets all of it by asking.
 *
 * What is deliberately NOT here: anything about a particular editor's content.
 * The schema, the placeholder, the mention chips are each editor's own business
 * — this module is only the collaboration wiring.
 *
 * ## The one thing this cannot do for you
 *
 * An editor that also carries its OWN history — StarterKit ships `UndoRedo` on
 * by default — ends up with two undo stacks, and the local one is blind to who
 * made each change: a peer's edit arrives as an ordinary local transaction, so
 * one Cmd+Z deletes their paragraph. Collaboration owns history, and the local
 * history has to be switched off by the editor that configures it, because that
 * is where the extension is added. Nothing here can reach it.
 *
 * So it is checked instead, in `__tests__/no-second-undo-stack`, for every
 * editor that exposes a builder the test can call. That is not all of them —
 * an editor composing its list inline inside a component cannot be reached — so
 * the test names its own gap rather than implying full coverage.
 */

import { Extension, type CommandProps, type Extensions } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret';
import type { EditorState } from '@tiptap/pm/state';
import type * as Y from 'yjs';

import { docNameOf } from '@web/data/yjs/manager';
import { CollabCaretRefresh } from '@web/features/collab-editor/collab-caret-refresh';
import { ySyncPluginKey, yUndoPluginKey } from '@web/features/collab-editor/collab-plugin-keys';
import { refusedCompositionPlugin } from '@web/features/collab-editor/refused-composition';
import { gatedHistoryStep, spaceSizeFilterPlugin } from '@web/features/collab-editor/space-size-gate';
import { CollabUndoSelection } from '@web/features/collab-editor/collab-undo-selection';
import {
  renderCollabCaret,
  renderCollabSelection,
  type CaretUser,
  type ResolveCollaboratorName,
} from '@web/features/collab-editor/caret-render';

/** What an editor has to supply to be bound to a shared document. */
export interface CollabExtensionOptions {
  /**
   * The fragment this editor edits.
   *
   * Required. It used to be optional, returning an empty list when absent —
   * which reads at the call site as "collaboration wired up" while silently
   * producing an editor with none of it. A caller that has no fragment yet
   * should not be calling this.
   */
  fragment: Y.XmlFragment;
  /**
   * Provider whose awareness carries collaborator carets. The caret extension
   * throws on a null provider, so carets mount only once this is present.
   */
  caretProvider?: { awareness: unknown } | null;
  /**
   * Turns a remote collaborator's user id into a display name (#1882).
   *
   * Awareness carries no name, so without this every remote caret renders as
   * a bare coloured line. It must be reference-stable: the extension keeps
   * whatever it is given here for as long as the editor lives, and a resolver
   * that changed identity would be silently ignored from then on. How long
   * that is varies by caller — the document editor is cached per document and
   * outlives tab switches, while the canvas editors are kept per Space in
   * `kept-editors.ts` and rebuilt when their fragment or caret connection
   * changes (the prompt's also when its mention labels change). Either way,
   * changing
   * the resolver is not how a later roster reaches the carets; it reads the
   * current one through a ref.
   */
  resolveCollaboratorName?: ResolveCollaboratorName;
  /**
   * An undo manager to bind instead of letting the collaboration extension
   * build its own. Supply it when the caller needs to READ the manager — a
   * plugin-key lookup fails silently against a duplicated binding.
   */
  undoManager?: Y.UndoManager;
}

/** A TipTap command as the collaboration extension defines `undo` and `redo`. */
type HistoryCommand = () => (props: CommandProps) => boolean;

/**
 * The collaboration extension with its `undo` and `redo` judged against the
 * Space's size (inner#1790): what the step writes decides whether a full
 * Space lets it through. Its `Mod-z`, `Mod-y` and `Shift-Mod-z` bindings call
 * these commands by name, so they are gated too.
 */
const SizedCollaboration = Collaboration.extend({
  addCommands() {
    const { undo, redo } = this.parent?.() as { undo: HistoryCommand; redo: HistoryCommand };
    const { fragment } = this.options as { fragment: Y.XmlFragment };
    /**
     * One of the two commands, run through the size gate.
     * @param direction - Which stack.
     * @param command - The extension's own command.
     * @returns The gated command.
     */
    const gated = (direction: 'undo' | 'redo', command: HistoryCommand): HistoryCommand => () => (props) => {
      if (props.dispatch === undefined) return command()(props);
      const { undoManager } = yUndoPluginKey.getState(props.state as EditorState) as { undoManager: Y.UndoManager };
      const ran = gatedHistoryStep(docNameOf(fragment.doc), undoManager, direction, () => command()(props));
      // Refused, there is nothing to dispatch either way.
      props.tr.setMeta('preventDispatch', true);
      return ran;
    };
    return { undo: gated('undo', undo), redo: gated('redo', redo) };
  },
});

/**
 * The size filter for an editor on a y-tiptap fragment, and what keeps a
 * composition the Space has no room for out of it.
 * @param fragment - The fragment it edits, whose document names the Space.
 * @returns The extension.
 */
function sizeFilterExtension(fragment: Y.XmlFragment): Extension {
  return Extension.create({
    name: 'spaceSizeFilter',
    addProseMirrorPlugins: () => [
      spaceSizeFilterPlugin({ syncKey: ySyncPluginKey, docName: () => docNameOf(fragment.doc) }),
      refusedCompositionPlugin({ docName: () => docNameOf(fragment.doc) }),
    ],
  });
}

/**
 * Build the collaboration half of an editor's extension list.
 * @param options - The document fragment and the caret wiring.
 * @returns The extensions to spread into the editor's own list.
 */
export function buildCollabExtensions(
  options: CollabExtensionOptions,
): Extensions {
  const { fragment, caretProvider, undoManager, resolveCollaboratorName } =
    options;

  const extensions: Extensions = [
    SizedCollaboration.configure({
      fragment,
      ...(undoManager ? { yUndoOptions: { undoManager } } : {}),
    }),
    // While the Space is full every local edit is stopped before it reaches
    // the state, so the sync plugin never writes it; deletions are written
    // by the delete executor instead (inner#1790).
    sizeFilterExtension(fragment),
    // Undo must restore the selection the edit started from. Upstream emits its
    // stack-item-popped hand-off AFTER the restore transaction has run, so the
    // editor keeps the caret where it was at undo time and the late write
    // lingers — the next remote change then applies that stale selection and
    // yanks the local caret. This hands the stored selection over in time.
    CollabUndoSelection,
    // y-tiptap clears every remote caret on a local structural edit and waits
    // for the collaborator to publish a new one. That wait never ends: they do
    // not know our document changed shape, and an idle client's awareness
    // heartbeats are deep-equal, so they never reach the cursor plugin. Without
    // this, one Enter blanks everyone else's caret until they happen to move.
    CollabCaretRefresh,
  ];

  // A provider is all carets need; the extension throws when it is absent.
  // There used to be a second condition here — this client's own identity —
  // because the browser announced who it was. It no longer does (#1886), and
  // keeping the condition would have meant withholding EVERYONE's caret until
  // the local account resolved, for no remaining reason.
  if (caretProvider?.awareness) {
    extensions.push(
      CollaborationCaret.configure({
        provider: caretProvider,
        // No `user`. Nothing about who this is belongs on the wire — the
        // server writes the id onto this field from the credential the
        // connection presented, and the focus flag comes from
        // `useCollabCaretPresence`, its single producer.
        //
        // The extension still seeds the field when its plugin starts, with the
        // option's default `{name: null, color: null}`, and that cannot be
        // switched off from here: `configure` deep-merges into the defaults, so
        // passing an empty object leaves them exactly where they were. It
        // states nothing — both values are null — and the server replaces the
        // whole field before any peer sees it. Passing `user: {}` to look
        // tidier would be a no-op dressed as a decision.
        //
        // Receiver-side render. The colour is derived from the remote user id
        // rather than read off the wire, so no remote string is ever inlined
        // into the DOM. BOTH builders are supplied — the default
        // selectionRender inlines the raw remote colour, and that omission is
        // exactly what an editor assembling this list by hand would miss.
        //
        // The name comes from the resolver, which is why this closure exists
        // at all: upstream calls `render(user, clientId)` and has nowhere to
        // put a third argument.
        //
        // DO NOT remove the resolver here as redundant plumbing. There is a
        // second path that also names carets — the presence hook patches the
        // label onto carets already on screen when the roster moves — and it
        // looks like it makes this one unnecessary, because deleting this
        // argument leaves the whole suite green nearly every time. Nearly.
        // Measured: with it deleted, the end-to-end caret test passed 9 runs
        // out of 10 and failed once, unchanged code both times.
        //
        // The two paths answer different questions. This one names a caret AT
        // BIRTH, synchronously, as part of building it. The presence hook
        // repaints an EXISTING caret, and it runs off the same awareness event
        // that produced the caret — so which of the two lands first is a race,
        // and the one-in-ten failure is that race being lost. Keeping this
        // means a caret is never briefly nameless; removing it means it
        // usually is not, which is a different promise.
        //
        // That difference is a frame wide, so no assertion here can hold it
        // down. This comment is the guard.
        // `clientId` stays optional so this still matches upstream's
        // single-argument `render` type. It arrives at runtime — the caret's
        // data-client-id, which the DOM patches key off, comes from it. From
        // 3.31 upstream wraps `render` and drops every argument after the
        // user; `patches/@tiptap__extension-collaboration-caret@3.31.4.patch`
        // passes them on.
        render: (user: CaretUser, clientId?: number) =>
          renderCollabCaret(user, clientId, resolveCollaboratorName),
        selectionRender: renderCollabSelection,
      }),
    );
  }

  return extensions;
}
