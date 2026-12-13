// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting the bubble bar on screen, and opening one of its slots.
 *
 * The waits are not decoration. The bar reaches the document one render after
 * the selection changes, and a slot's menu one render after the pointer
 * arrives, so a synchronous query runs ahead of both and finds nothing.
 *
 * The body still arrives as HTML. ProseMirror's own parser reads it against
 * the flat schema and produces the wrappers the model wants — measured,
 * `<p>a</p><h2>b</h2>` comes back as
 * `blockGroup(blockContainer(paragraph), blockContainer(heading))` — so the
 * cases go on saying what they mean in markup rather than in a block shape
 * they would have to keep in step with the schema. BlockNote's own HTML
 * parser is asynchronous, which every case that opens a body would have to
 * become.
 */

import * as React from 'react';
import { expect } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { DOMParser } from '@tiptap/pm/model';
import { AllSelection, TextSelection } from '@tiptap/pm/state';
import * as Y from 'yjs';

import { documentBodyFragment, encodeInitialSpaceContent, type ProjectRole } from '@breatic/shared';
import type { DocumentCommentAuthInput } from '@web/spaces/document/document-comment-auth';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { EditRightProvider } from '@web/lib/edit-right';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { DocumentProjectProvider } from '@web/spaces/document/document-project-context';

import { textblockReading } from './textblocks';

/** The editor these cases open. */
export type HarnessEditor = ReturnType<typeof buildDocumentEditor>;

const live: HarnessEditor[] = [];
const surfaces = new Map<HarnessEditor, HTMLElement>();
let doc: Y.Doc | null = null;

/**
 * An editor holding the given body, bound to a Y.Doc.
 *
 * A real Y.Doc rather than a plain editor, so {@link sharedBodyMarkup} can read
 * a command's effect off the shared document. `closeShared` takes the doc down
 * with the editors, so each case gets its own.
 *
 * The editor is mounted here, on the surface it keeps for the rest of its life
 * — the collaboration binding is built by the sync plugin's VIEW, so writing a
 * body into an unmounted editor would reach a private document. The surface is
 * what {@link mountDocumentEditor} then moves into the page.
 * @param bodyHtml - The body's HTML, or an empty string for an empty document.
 * @param readWho - Who is reading, for an editor with comments wired; left out, it has none.
 * @returns The editor, holding the body.
 */
export function openSharedBody(bodyHtml: string, readWho?: () => DocumentCommentAuthInput): HarnessEditor {
  if (!doc) {
    doc = new Y.Doc();
    Y.applyUpdate(doc, encodeInitialSpaceContent('document'));
  }
  const editor = buildDocumentEditor({
    fragment: documentBodyFragment(doc),
    ...(readWho === undefined ? {} : { comments: { doc, readWho } }),
  });
  live.push(editor);
  const surface = document.createElement('div');
  document.body.appendChild(surface);
  surfaces.set(editor, surface);
  editor.mount(surface);
  if (bodyHtml) {
    const holder = document.createElement('div');
    holder.innerHTML = bodyHtml;
    const parsed = DOMParser.fromSchema(editor.pmSchema).parse(holder);
    const view = editor.prosemirrorView!;
    view.dispatch(
      view.state.tr.replaceWith(0, view.state.doc.content.size, parsed.content),
    );
  }
  return editor;
}

/**
 * The body as Yjs wrote it down, markup and all.
 *
 * Read off the Y.Doc rather than the editor: whether a command really ran is a
 * question about the shared document, and a client's own rendering answers
 * about one client.
 * @returns The body's nodes, serialised.
 * @throws {Error} When no editor has been opened yet.
 */
export function sharedBodyMarkup(): string {
  if (!doc) throw new Error('no shared document — call openSharedBody first');
  return documentBodyFragment(doc)
    .toArray()
    .map((node) => node.toString())
    .join('');
}

/**
 * The shared document these editors are bound to.
 * @returns That document.
 * @throws {Error} When no editor has been opened yet.
 */
export function sharedDoc(): Y.Doc {
  if (!doc) throw new Error('no shared document — call openSharedBody first');
  return doc;
}

/** Takes down every editor and the Y.Doc behind them. Put this in `afterEach`. */
export function closeShared(): void {
  live.splice(0).forEach((editor) => {
    editor.unmount();
    surfaces.get(editor)?.remove();
    surfaces.delete(editor);
  });
  doc?.destroy();
  doc = null;
}

/**
 * Render the editor, carrier and all, into the document.
 *
 * Wrapped in a provider to stand in for App: the whole product has one
 * `TooltipProvider`, mounted in `App.tsx`, and the bar's entries that are not
 * open yet explain themselves through a tooltip.
 * @param editor - An editor with its body already in place.
 * @param readOnly - True for a viewer.
 * @param projectId - The project the document sits in, for the entries that
 *   hand its words to the Agent; left out, the editor is mounted outside one.
 * @param asSpaceTab - Mount it the way a Space tab does, inside
 *   `React.Activity`, so it can be hidden and shown again.
 * @param myRole - The user's role; left out, a viewer when read-only and an editor otherwise.
 * @returns Hides or shows the tab; does nothing unless `asSpaceTab`.
 */
export function mountDocumentEditor(
  editor: HarnessEditor,
  readOnly = false,
  projectId?: string,
  asSpaceTab = false,
  myRole?: ProjectRole,
): (hidden: boolean) => void {
  const surface = surfaces.get(editor);
  if (!surface) throw new Error('open the editor with openSharedBody first');
  const body = (
    <DocumentEditor
      handle={{ editor, surface, onEvict: () => () => undefined }}
      readOnly={readOnly}
      myRole={myRole ?? (readOnly ? 'viewer' : 'editor')}
    />
  );
  const tree = (hidden: boolean): React.JSX.Element => {
    const placed = projectId === undefined ? body : <DocumentProjectProvider projectId={projectId}>{body}</DocumentProjectProvider>;
    return (
      <TooltipProvider>
        {asSpaceTab ? <React.Activity mode={hidden ? 'hidden' : 'visible'}>{placed}</React.Activity> : placed}
      </TooltipProvider>
    );
  };
  const { rerender } = render(tree(false));
  return (hidden) => {
    if (asSpaceTab) rerender(tree(hidden));
  };
}

/**
 * Mounts an editor opened with {@link openSharedBody} for an Editor, in a region whose right to edit can be taken and
 * given back while the editor's own `readOnly` stays false: a Space tab hidden while that happens may never render
 * the read-only value (inner#2291 design 7.2).
 * @param editor - The editor, opened with `openSharedBody`.
 * @returns Sets the region's right to edit.
 * @throws {Error} When the editor was not opened with `openSharedBody`.
 */
export function mountDocumentEditorWithRight(editor: HarnessEditor): (right: boolean) => void {
  const surface = surfaces.get(editor);
  if (!surface) throw new Error('open the editor with openSharedBody first');
  const body = <DocumentEditor handle={{ editor, surface, onEvict: () => () => undefined }} myRole='editor' />;
  const tree = (right: boolean): React.JSX.Element => (
    <TooltipProvider><EditRightProvider value={right}>{body}</EditRightProvider></TooltipProvider>
  );
  const { rerender } = render(tree(true));
  return (right) => rerender(tree(right));
}

/**
 * Puts the caret's own element in focus, so the bar counts the selection.
 * @param editor - The editor, mounted.
 */
export function focusBody(editor: HarnessEditor): void {
  editor.prosemirrorView?.dom.focus();
}

/**
 * Selects the block holding the given text.
 * @param editor - The editor.
 * @param text - The text to look for.
 * @throws {Error} When no block holds it.
 */
export function selectBlockText(editor: HarnessEditor, text: string): void {
  const block = textblockReading(editor.prosemirrorState.doc, text);
  if (block === undefined) {
    throw new Error(`no block holding ${JSON.stringify(text)}`);
  }
  const view = editor.prosemirrorView!;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, block.start, block.end),
    ),
  );
}

/**
 * Selects a span of the body's text, counted in characters.
 *
 * Offsets rather than ProseMirror positions: the flat model wraps every block
 * in two more nodes than the nested one did, so a position written as a number
 * would say nothing about what it points at and would have to be re-derived by
 * hand on the next structural change. Characters are what the cases mean.
 * @param editor - The editor.
 * @param from - The first character of the span.
 * @param to - One past its last character.
 * @throws {Error} When the body holds fewer characters than that.
 */
export function selectTextRange(
  editor: HarnessEditor,
  from: number,
  to: number,
): void {
  let seen = 0;
  let start: number | null = null;
  let end: number | null = null;
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const length = node.text?.length ?? 0;
    if (start === null && seen + length >= from) start = pos + (from - seen);
    if (end === null && seen + length >= to) end = pos + (to - seen);
    seen += length;
    return true;
  });
  if (start === null || end === null) {
    throw new Error(`the body holds fewer than ${String(to)} characters`);
  }
  const view = editor.prosemirrorView!;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, start, end),
    ),
  );
}

/**
 * Selects from the first character of the body to the last.
 * @param editor - The editor.
 */
export function selectWholeBody(editor: HarnessEditor): void {
  const view = editor.prosemirrorView!;
  const { doc } = view.state;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(doc, 1, doc.content.size - 1),
    ),
  );
}

/**
 * Selects the whole document, the way `Mod-a`'s second tier does.
 *
 * An `AllSelection` rather than a text range over the same characters: the two
 * are different kinds, and the bar pins itself to the pointer for one of them.
 * @param editor - The editor.
 */
export function selectEverything(editor: HarnessEditor): void {
  const view = editor.prosemirrorView!;
  view.dispatch(
    view.state.tr.setSelection(new AllSelection(view.state.doc)),
  );
}

/**
 * Waits for the bar to reach the document.
 *
 * It arrives one render after the selection moves, so a query that runs
 * straight after a dispatch finds nothing.
 */
export async function waitForBar(): Promise<void> {
  await waitFor(() => {
    expect(
      document.querySelectorAll('[data-testid^="doc-bubble-tool-"]').length,
    ).toBeGreaterThan(0);
  });
}

/**
 * Move the pointer onto one slot and wait for its menu.
 * @param slotId - That slot's test id.
 * @returns The opened menu element.
 */
export async function hoverOpenSlot(slotId: string): Promise<HTMLElement> {
  act(() => {
    fireEvent.pointerEnter(screen.getByTestId(slotId));
  });
  return waitFor(() => screen.getByTestId(`${slotId}-menu`));
}
