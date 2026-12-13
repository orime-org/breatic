// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Resolves the document editor for a Space and keeps it in step with props.
 *
 * The editor itself is not created here — it belongs to the document, not to
 * this component, and is built once and kept in {@link getDocumentEditor}. See
 * that module for why the editor rather than just its history is what outlives
 * this component.
 *
 * What is left for the hook is the part that genuinely changes while an editor
 * lives: whether it is editable, and whether this client's caret should read as
 * present or away.
 */

import { useEditRight } from '@web/lib/edit-right';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { columnResizingPluginKey } from '@tiptap/pm/tables';
import * as React from 'react';
import type * as Y from 'yjs';

import { useCollabCaretPresence } from '@web/features/collab-editor/use-collab-caret-presence';
import { useCollaboratorNames } from '@web/features/collab-editor/collaborator-names-context';
import type { DocumentCommentAuthInput } from '@web/spaces/document/document-comment-auth';
import {
  getDocumentEditor,
  type DocumentEditorHandle,
  type DocumentUploadTarget,
} from '@web/spaces/document/document-editor-cache';

/** Inputs for {@link useDocumentEditor}. */
export interface UseDocumentEditorOptions {
  /** The Space's Y.Doc; pass the one `getDoc(name)` returns. */
  doc: Y.Doc;
  /** The canonical document name, which is also the editor's cache key. */
  name: string;
  /**
   * Provider whose awareness carries collaborator carets. Null until the
   * session resolves; the editor waits for it rather than being built without
   * carets and rebuilt later.
   */
  caretProvider: { awareness: unknown } | null;
  /**
   * Who is reading, asked afresh for every question the comment store puts.
   *
   * Must read live values rather than close over them: the editor is built
   * once per document, and a role can change while it is open (A17).
   */
  readWho: () => DocumentCommentAuthInput;
  /** False puts the editor in read-only mode (viewer and commenter roles, history preview). */
  editable?: boolean;
  /** Where files put into the body are uploaded to; construction-time. */
  uploadTarget?: DocumentUploadTarget;
  /** This page's connection to the body, for its uploads; construction-time. */
  provider?: HocuspocusProvider;
  /**
   * False means no editor is BUILT. Used while the content has not arrived yet,
   * and when this build must not open the document at all (its vocabulary no
   * longer matches the server's, or the document holds something it cannot
   * resolve).
   *
   * Destroying an editor that already exists is not this flag's job — see the
   * comment where it would have gone. `DocumentInterceptGuard` owns that, from
   * a scope that covers every open tab rather than only the visible one.
   *
   * NOT the same as `editable: false`. That one keeps the editor and turns off
   * typing — measured to write a locally patched-up shell back into the shared
   * document when the root content rule has drifted, and to make an up-to-date
   * peer throw while restoring its selection. Not building does neither, and it
   * also takes the keyboard out of reach, which a read-only editor does not:
   * the four ways an older build destroys newer content all start with an
   * editor that exists.
   */
  enabled?: boolean;
}

/**
 * Resolve the document's editor.
 *
 * Returns null until the caret wiring is available, because both pieces are
 * baked into the editor at construction and it is only constructed once. In
 * practice that is a single extra render: the provider comes from a
 * reference-counted registry that already holds this document open, so its
 * arrival waits on the session resolving, not on the network.
 * @param options - Which document, plus the collaborative wiring.
 * @param options.doc - The Space's Y.Doc.
 * @param options.name - The canonical document name (cache key).
 * @param options.caretProvider - Provider whose awareness carries carets.
 * @param options.readWho - Who is reading, read afresh per comment-auth answer.
 * @param options.editable - False for read-only.
 * @param options.enabled - False builds no editor. Destroying one that exists belongs to `DocumentInterceptGuard`, not here.
 * @param options.uploadTarget - Where files put into the body are uploaded to.
 * @param options.provider - This page's connection to the body, for its uploads.
 * @returns The editor and its undo manager, or null while the wiring is absent.
 */
export function useDocumentEditor({
  doc,
  name,
  caretProvider,
  readWho,
  editable = true,
  enabled = true,
  uploadTarget,
  provider,
}: UseDocumentEditorOptions): DocumentEditorHandle | null {
  // From context, not from a prop: the roster is a project-level fact and every
  // layer between here and the project page used to have to forward it.
  const collaboratorNames = useCollaboratorNames();
  // This hook used to seed an empty body with the one paragraph ProseMirror
  // insists on, behind two guards: only after the content had arrived, and
  // only from a client whose role allows writing. Both are gone with the seed
  // itself — a document Space is born carrying one block, written once by the
  // server as the Space is created, and a create that cannot write it fails
  // and cleans up. `@breatic/shared`'s `document-body` builds that block, so
  // every writer of it agrees on the shape.

  // Get-or-create, so the repeat calls a re-render causes are free and a
  // StrictMode double-invoke cannot produce a second editor.
  const handle = React.useMemo(
    () =>
      enabled && caretProvider
        ? getDocumentEditor(doc, name, {
          caretProvider,
          resolveCollaboratorName: collaboratorNames?.resolve,
          readWho,
          editable,
          ...(uploadTarget !== undefined && { uploadTarget }),
          ...(provider !== undefined && { provider }),
        })
        : null,
    // `editable` is deliberately NOT a dependency: it is construction-time
    // wiring, and the cache ignores its inputs on a hit. Later changes go
    // through `setEditable` in the effect below, which must not rebuild the
    // editor — that would discard the undo stack and the selection.
    // `readWho` is left out for the same reason: it is construction-time
    // wiring that reads live values, so a caller rebuilding the function has
    // nothing to tell the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, name, caretProvider, collaboratorNames?.resolve, enabled],
  );

  // Destroying an editor that already exists is NOT done here, deliberately.
  // This hook only runs while the Space is the visible one, and an editor
  // outlives a tab switch by design — so a teardown living here would never
  // reach the Spaces the user is not currently looking at, which are exactly
  // the ones nothing else is watching. `DocumentInterceptGuard`, mounted once
  // per OPEN tab, owns it. This hook owns the other half: whether to BUILD one.

  // Editability flips without a rebuild — a role change or entering a history
  // preview must not discard the editor, its undo stack or its selection.
  // The flip writes nothing to the shared document. `doc` does demand a child
  // (`content: "blockGroup"`), and over an empty fragment ProseMirror fills
  // one in locally — what changed is that the flip no longer flushes it out
  // (#108; pinned in no-client-side-repair.test.ts, which measures the bytes).
  // In the layout phase, by the live right as well: an overlay told of a lost right may commit on close, and must
  // find the body read-only (inner#2291 design 7.2).
  const right = useEditRight();
  React.useLayoutEffect(() => {
    const editor = handle?.editor;
    if (!editor) return;
    const may = editable && right !== false;
    if (editor.isEditable !== may) editor.isEditable = may;
    // A table column edge under the pointer or being dragged keeps its handle and the resize cursor while the view
    // cannot be edited, since prosemirror-tables only clears it on a mouse event of an editable view; it is cleared
    // here, as the library's own mouse leave does, and a drag under way ends with it (inner#2291 design 7.2).
    const view = editor.prosemirrorView;
    if (!may && view !== undefined && (columnResizingPluginKey.getState(view.state)?.activeHandle ?? -1) > -1) {
      view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setHandle: -1 }));
    }
  }, [handle, editable, right]);

  // Dim collaborators who have switched away, and tell them when we do.
  useCollabCaretPresence(handle?.editor ?? null, caretProvider);

  return handle;
}
