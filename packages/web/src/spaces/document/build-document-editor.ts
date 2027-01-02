// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one place a document editor is assembled.
 *
 * `withCollaboration` merges `extensions` and `disableExtensions` from ITS OWN
 * argument object and overwrites `initialContent`. Anything we want in those
 * three keys therefore has to travel THROUGH it — spreading our own value
 * beside the call loses one side or the other, silently and in opposite
 * directions depending on the order. Measured on real editors:
 *
 * ```
 * ours before the spread : placeholder plugin survives, ours draws a second one
 * ours after the spread  : "history" is dropped, prosemirror-history runs
 *                          alongside y-undo on a Yjs document
 * ```
 *
 * ## Why the awareness is withheld
 *
 * `CollaborationOptions.user` is required, and `YCursorPlugin` writes it onto
 * awareness as soon as it can reach one — measured, one frame at construction.
 * The delivered invariant (#1886) is that this client never states who it is:
 * the server writes the id from the validated credential, and a client that
 * announced its own would be announcing something nobody verified.
 *
 * The plugin reaches awareness only through `provider`, so not passing one
 * makes that write structurally impossible rather than a race to undo it.
 * BlockNote's cursor extension then registers nothing, and remote carets are
 * drawn by the plugin we register ourselves.
 */

import {
  BlockNoteEditor,
  createExtension,
  type ExtensionFactoryInstance,
} from '@blocknote/core';
import { withCollaboration } from '@blocknote/core/yjs';
import { ySyncPluginKey } from 'y-prosemirror';
import type * as Y from 'yjs';

import { docNameOf } from '@web/data/yjs/manager';
import { refusedCompositionPlugin } from '@web/features/collab-editor/refused-composition';
import { spaceSizeFilterPlugin } from '@web/features/collab-editor/space-size-gate';

import { buildDocumentSchema } from '@web/spaces/document/document-schema-blocknote';
import { documentMathEditingExtension } from '@web/spaces/document/document-math-editing';
import { documentDividerInputExtension } from '@web/spaces/document/document-divider';
import { documentBodyEdgePointerExtension } from '@web/spaces/document/document-body-edge-pointer';
import { documentDragAutoScrollExtension } from '@web/spaces/document/document-drag-autoscroll';
import { documentSelectionDragExtension } from '@web/spaces/document/document-selection-drag';
import { documentBodyEdgeExtension } from '@web/spaces/document/document-body-edge-selection';
import { documentMediaRowPressExtension } from '@web/spaces/document/document-media-row-press';
import { documentBodyFocusExtension } from '@web/spaces/document/document-body-focus';
import { documentBlankPressExtension } from '@web/spaces/document/document-body-press';
import { documentSelectionPaintExtension } from '@web/spaces/document/document-selection-paint';
import { documentEmptyLineExtension } from '@web/spaces/document/document-empty-line';
import { documentEnterExtension } from '@web/spaces/document/document-enter';
import { documentKeyboardMoveExtension } from '@web/spaces/document/document-keyboard-move';
import { documentTabExtension } from '@web/spaces/document/document-tab';
import { documentColumnCellWidthExtension } from '@web/spaces/document/document-column-cell-width';
import { documentColumnKeysExtension } from '@web/spaces/document/document-column-keys';
import { columnDropHook } from '@web/spaces/document/document-column-landing';
import { documentColumnRepairExtension } from '@web/spaces/document/document-column-repair';
import { documentMarginDropExtension, DROP_MARGIN } from '@web/spaces/document/document-margin-drop';
import { documentColumnSpanSelectionExtension } from '@web/spaces/document/document-column-span-selection';
import { documentTableKeysExtension } from '@web/spaces/document/document-table-keys';
import { documentTableColumnWidthsExtension } from '@web/spaces/document/document-table-column-widths';
import { documentTableTargetExtension } from '@web/spaces/document/document-table-target';
import { documentTableHandlesExtension } from '@web/spaces/document/document-table-handles';
import { documentTableCopyExtension } from '@web/spaces/document/document-table-copy';
import { documentTableSideMenuExtension } from '@web/spaces/document/document-table-side-menu';
import { documentTableLeaveSelectionExtension } from '@web/spaces/document/document-table-leave-selection';
import { documentCellContentSelectionExtension } from '@web/spaces/document/document-cell-content-selection';
import { STRIP_SIZE, TABLE_STRIP_OUTSET } from '@web/spaces/document/document-strip-alignment';
import { documentTableDragExtension, holdDropLineInTableDrags } from '@web/spaces/document/document-table-drag';
import { documentPasteHandler } from '@web/spaces/document/document-paste-html';
import { canvasPasteHandler, type CanvasPasteSink } from '@web/spaces/document/document-canvas-paste-handler';
import { documentQuoteInputExtension } from '@web/spaces/document/document-quote-input';
import { documentSafariImeExtension } from '@web/spaces/document/document-safari-ime';
import { documentTrailingPressExtension } from '@web/spaces/document/document-trailing-press';
import { documentLinkEditMarkExtension } from '@web/spaces/document/document-link-edit-mark';
import { documentDragDropExtension, flyingRowId } from '@web/spaces/document/document-drag-drop';
import { documentCommentLiveMarkExtension, documentCommentMarkExtension } from '@web/spaces/document/document-comment-mark';
import { COMMENT_MARK } from '@web/spaces/document/document-comment-extension';
import {
  documentCommentsExtension,
  type DocumentCommentsOptions,
} from '@web/spaces/document/document-comment-thread-store';
import { documentCommentDraftRange } from '@web/spaces/document/document-comment-draft-range';
import { documentCommentSending } from '@web/spaces/document/document-comment-sending-range';
import { documentAiRange } from '@web/spaces/document/document-ai-range';
import { documentCommentPasteExtension } from '@web/spaces/document/document-comment-paste';
import { documentCommentSelection } from '@web/spaces/document/document-comment-selection';
import { documentNoNodeClickExtension } from '@web/spaces/document/document-no-node-click';
import { LINK_ANCHOR_SELECTOR } from '@web/spaces/document/document-link';
import {
  documentPastedMediaExtension,
  type PastedMediaOptions,
} from '@web/spaces/document/document-external-media';
import { documentTableFullscreenExtension, inTableFullscreen } from '@web/spaces/document/document-table-fullscreen';
import {
  documentFileDropExtension,
  fileDropPosition,
  filesPasteHandler,
  type FilesSink,
  type PasteHandler,
} from '@web/spaces/document/document-file-input';

/** What a caller has to supply to open a document. */
export interface DocumentEditorOptions {
  /** The shared fragment this editor binds to. */
  readonly fragment: Y.XmlFragment;
  /** Extensions to register, the cross-version fallbacks among them. */
  readonly extensions?: readonly ExtensionFactoryInstance[];
  /**
   * Wires comments to this document, or leaves the body without them.
   *
   * Named rather than passed among `extensions` because it decides which of
   * two registrars brings the comment mark — see {@link commentWiring}.
   */
  readonly comments?: DocumentCommentsOptions;
  /**
   * Where files dropped or pasted into the body are handed over, with the gap
   * they go into (inner#1127 A2, A3). Left out, a dropped or pasted file does
   * nothing.
   */
  readonly onFiles?: FilesSink;
  /**
   * How pasted media are judged (inner#1351 design §5.4). Left out, every
   * pasted medium with an address is left out; a pending block copied from a
   * body is kept.
   */
  readonly media?: PastedMediaOptions;
  /**
   * Where a pasted canvas clipboard's uploads start (inner#1351). Left out, a
   * canvas clipboard pastes as the plain text it is.
   */
  readonly onCanvasPaste?: CanvasPasteSink;
  /**
   * The editor shows bodies as they were saved (the version preview), so the
   * column repair (inner#1314) stays off: a saved column holding only its
   * empty line is shown as it was saved.
   */
  readonly showsSavedBodies?: boolean;
}

/**
 * The class every body rule in `index.css` is written against, carried by the
 * editor element itself.
 *
 * It has to sit on THIS element rather than on an ancestor, because BlockNote
 * lifts pieces of the surface out of the editor and styles them by copying
 * this element's class list onto the copy: the drag preview is a clone of the
 * dragged block group, appended to `document.body` with every class of
 * `view.dom` except `ProseMirror`, `bn-root` and `bn-editor`
 * (`@blocknote/core`'s `SideMenu/dragging.ts` upstream, whose own
 * comment asks for a better way of doing exactly this). Scoped to the wrapper,
 * as these rules were until 2026-09-17, the clone matched none of them and the
 * floating copy of a dragged row was drawn in BlockNote's defaults — measured,
 * a level-1 heading lifted at 48px/72px against the 24px/31.2px it has in the
 * body, a paragraph at 16px against 15px, a numbered item with its number
 * gone, a quote with neither its colour nor its bar (task #113).
 *
 * The name is the surface, not the wrapper: `doc-body-editor` stays on the
 * column around it, which carries the layout, and this one carries the
 * typography. Keeping them apart is what stops the body's rules from reaching
 * the strip and the menus that hang inside that column.
 */
export const BODY_SURFACE_CLASS = 'doc-body';

/**
 * The user field `CollaborationOptions` requires.
 *
 * It never reaches awareness: without a `provider` the cursor plugin has
 * nowhere to write it. The values are the empty strings the type asks for.
 */
const UNUSED_USER = { name: '', color: '' } as const;

/**
 * Assembles a document editor over a shared fragment.
 * @param options - The fragment to bind to and the extensions to register.
 * @returns The editor, not yet mounted.
 * @throws {Error} Whatever BlockNote throws while validating the options.
 */
export function buildDocumentEditor(
  options: DocumentEditorOptions,
): BlockNoteEditor<never, never, never> {
  const collaborative = withCollaboration({
    collaboration: {
      fragment: options.fragment,
      user: UNUSED_USER,
    },
    // Full screen leads: its handlers answer drops, keys and edges before
    // anyone else while a table is open full screen. The size filter's key
    // handling is a DOM handler, which runs before every keymap wherever it
    // sits. The Enter binding comes next so that a caller's extension can
    // still sit after it; the built-in list bindings it overrides are
    // registered with the blocks themselves.
    extensions: [
      documentTableFullscreenExtension(),
      sizeFilterExtension(options.fragment),
      documentEnterExtension(),
      documentMathEditingExtension(),
      documentSafariImeExtension(),
      documentTabExtension(),
      documentEmptyLineExtension(),
      documentColumnKeysExtension(),
      documentTableKeysExtension(),
      ...(options.showsSavedBodies === true ? [] : [documentColumnRepairExtension()]),
      documentColumnSpanSelectionExtension(),
      documentColumnCellWidthExtension(),
      documentMarginDropExtension(),
      documentTableTargetExtension(),
      documentTableHandlesExtension(),
      documentTableCopyExtension(),
      documentTableSideMenuExtension(),
      documentTableLeaveSelectionExtension(),
      documentCellContentSelectionExtension(),
      documentTableColumnWidthsExtension(),
      documentTableDragExtension(),
      documentKeyboardMoveExtension(),
      documentTrailingPressExtension(),
      documentQuoteInputExtension(),
      documentDividerInputExtension(),
      documentBodyEdgePointerExtension(),
      documentDragAutoScrollExtension(),
      documentSelectionDragExtension(),
      documentBodyEdgeExtension(),
      documentSelectionPaintExtension(),
      documentBodyFocusExtension(),
      documentBlankPressExtension(),
      documentMediaRowPressExtension(),
      documentLinkEditMarkExtension(),
      documentDragDropExtension(),
      documentNoNodeClickExtension(),
      // Ahead of the wiring: a press on two overlapping highlights has to be
      // answered before the library's own handler takes the first of them.
      documentCommentSelection(),
      commentWiring(options.comments),
      ...(options.comments === undefined ? [] : [documentCommentLiveMarkExtension(options.comments.doc)]),
      documentCommentPasteExtension(),
      documentCommentDraftRange(),
      documentCommentSending(),
      documentAiRange(),
      documentFileDropExtension(options.onFiles),
      documentPastedMediaExtension(options.media),
      ...(options.extensions ?? []),
    ],
    disableExtensions: [
      // `documentFileDropExtension` takes file drops; the library's own would
      // take them first, at the DOM event, and insert nothing without an
      // `uploadFile` option (`fileDropExtension.ts:27-45`).
      'dropFile',
      // Ours draws the placeholder, from `document-placeholders-blocknote.ts`.
      'placeholder',
      // §14 keeps our own bubble bar, so BlockNote's is never drawn — and a
      // toolbar that is never drawn still tracks the selection: enabled, it
      // mounts, subscribes to every change and every selection change, and
      // each one walks a copy of the selected slice
      // (`FormattingToolbar.ts`). Nothing in this Space reads that
      // store; inside BlockNote only its own Tab and Shift-Tab bindings do,
      // and they decline the key while the toolbar judges it should be on
      // screen — a selection that is non-empty, holds text, and does not
      // reach into plain content like a code block — so a user can tab
      // INTO the toolbar.
      'formattingToolbar',
      // Speaks indents to screen readers, which the product does not support;
      // it would put an element of its own beside the surface.
      'liveAnnouncer',
    ],
  });

  // A table open full screen takes every drop (#1427), so no line says
  // where one would land; a table's own row and column drags draw none either.
  const tableDrags = holdDropLineInTableDrags(columnDropHook(fileDropPosition, flyingRowId));
  /**
   * Where the drop line stands, or nowhere while a table is full screen.
   * @param context - The drag the library is asking about.
   * @returns The line's position, or null for none.
   */
  const dropLine: typeof tableDrags = (context) => (inTableFullscreen(context.view.state) ? null : tableDrags(context));

  return BlockNoteEditor.create({
    schema: buildDocumentSchema(),
    links: { onClick: openLinkInANewTab },
    domAttributes: { editor: { class: BODY_SURFACE_CLASS } },
    // The line that says where a dragged block will land. Withholding the
    // colour is what lets `index.css` paint it: given one, the extension
    // writes `#ddeeff` inline onto the element
    // (`extensions/DropCursor/DropCursor.ts`), and an inline style
    // beats any rule of ours — so the affordance would keep a fixed light
    // blue that follows neither theme nor our tokens. `false` is the
    // extension's own way of saying "class only".
    // The width is here rather than in CSS because it is geometry, not paint:
    // the extension centres a bar of this thickness on the boundary between
    // two blocks and writes the height inline. Five, which it defaults to,
    // draws a band across the whole 768px column; two reads as a line, which
    // is all this has to say and is how the rest of this product's chrome is
    // drawn.
    dropCursor: { color: false, width: 2, hooks: { computeDropPosition: dropLine } },
    // The gutter before the body counts as the row beside it, as far out as
    // a strip stands, a table's own being the furthest: it is reached there,
    // level with the table and past its first column's strips, since over its
    // cells the strip belongs to their blocks (inner#1619 design 5.3).
    sideMenu: { hoverMargin: TABLE_STRIP_OUTSET + STRIP_SIZE, dropMargin: DROP_MARGIN },
    pasteHandler: pasteChain(options),
    ...collaborative,
  } as never) as BlockNoteEditor<never, never, never>;
}

/**
 * The size filter on the body (inner#1790): every local edit is judged
 * against the Space's size before it reaches the state. Beside it, what keeps
 * out an input method's composition the Space has no room for, or one started
 * on a selected divider or picture (#124, A5): BlockNote's
 * `NodeSelectionKeyboard` refuses a key typed there and an input method goes
 * around it.
 * @param fragment - The body's fragment, whose document names the Space.
 * @returns The extension, for the assembly to register.
 */
function sizeFilterExtension(fragment: Y.XmlFragment): ExtensionFactoryInstance {
  return createExtension(() => ({
    key: 'space-size-filter',
    prosemirrorPlugins: [
      spaceSizeFilterPlugin({ syncKey: ySyncPluginKey, docName: () => docNameOf(fragment.doc), derivedMarks: [COMMENT_MARK] }),
      refusedCompositionPlugin({ docName: () => docNameOf(fragment.doc), onSelectedNode: true }),
    ],
  }) as never)();
}

/**
 * The body's paste hooks, in the order a paste is tried (inner#1351 design
 * §5.1): files, then a canvas clipboard, then everything else.
 * @param options - The editor's options.
 * @returns The first hook.
 */
function pasteChain(options: DocumentEditorOptions): PasteHandler {
  const rest =
    options.onCanvasPaste === undefined ? documentPasteHandler : canvasPasteHandler(options.onCanvasPaste, documentPasteHandler);
  return options.onFiles === undefined ? rest : filesPasteHandler(options.onFiles, rest);
}

/**
 * Registers the comment mark, with a thread store behind it or without one.
 *
 * The mark is in the schema either way: `DOCUMENT_SCHEMA_VERSION` is this
 * build's vocabulary, and a mark that came and went with a runtime option
 * would make the vocabulary depend on how the editor happened to be
 * constructed. What the wiring decides is which extension registers it — the
 * library's own brings the same `CommentMark`, and tiptap keeps every copy it
 * is handed, warning about the duplicate name for the life of the editor.
 * @param comments - The thread-store wiring, or undefined for a body with no
 *   comments behind it.
 * @returns The extension that puts `comment` in the schema.
 */
function commentWiring(
  comments: DocumentCommentsOptions | undefined,
): ExtensionFactoryInstance {
  return comments === undefined
    ? documentCommentMarkExtension()
    : documentCommentsExtension(comments);
}

/**
 * Opens a pressed link, with no handle back to this tab.
 *
 * The implicit `noopener` the HTML spec gives `<a target=_blank>` covers
 * navigations, not a `window.open` call — and the factory handler opens a link
 * with `window.open(href, target)`
 * (grep `window.open` in `@blocknote/core/dist/blocknote.js`),
 * so the opened page would keep `window.opener` and could send this tab
 * anywhere it liked. Addresses in a shared document come from co-editors and
 * from pastes.
 *
 * What is opened is the attribute, not the `href` property. An address this
 * build refuses — a peer's client can hold one, ours cannot write one — is
 * rendered as `href=""` (`.../Link/link.ts:119-126`), and an empty href
 * RESOLVES to this document's own address, so the property hands back the app's
 * URL and the press would open a second editor session holding a writable
 * collab seat.
 *
 * Returning nothing marks the press handled
 * (upstream's `Link/helpers/clickHandler.ts` returns nothing there).
 * @param event - The press, which the handler has already matched to a link.
 */
function openLinkInANewTab(event: MouseEvent): void {
  const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>(
    LINK_ANCHOR_SELECTOR,
  );
  const href = anchor?.getAttribute('href');
  if (href) window.open(href, '_blank', 'noopener,noreferrer');
}
