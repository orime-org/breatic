// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The chat box's editor: plain paragraphs with reference blocks, the draft
 * kept as one string outside it.
 *
 * Every write the user did not make — a draft written from outside, a block
 * taken out because its attachment left, a name brought up to date — goes
 * through `dispatchMachineEdit`, so it stays out of undo and never opens the
 * `@` list.
 */

import type { Editor } from '@tiptap/core';
import { useEditor } from '@tiptap/react';
import * as React from 'react';
import { getLocale, t as sharedT } from '@breatic/shared';
import { Fragment, Slice, type Schema } from '@tiptap/pm/model';
import { EditorState, Selection, TextSelection } from '@tiptap/pm/state';

import { makeMentionSuggestion } from '@web/features/reference-mention/mention-suggestion';
import { dispatchMachineEdit } from '@web/features/reference-mention/reference-mention-local-input';
import { useTranslation } from '@web/i18n/use-translation';
import { includesIgnoringCase } from '@web/lib/text-case';
import { AttachmentKindIcon } from '@web/pages/project/chat/AttachmentChip';
import { attachmentLabel } from '@web/pages/project/chat/attachment-label';
import type { BrowseDirection } from '@web/pages/project/chat/browse-sent';
import { chatReferenceContent } from '@web/pages/project/chat/chat-reference';
import { ATTACHMENTS_CHANGED_META, composerExtensions } from '@web/pages/project/chat/composer-extensions';
import { draftContent, draftOf } from '@web/pages/project/chat/composer-draft';
import { parseClipboard, type ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import type { TrayItem } from '@web/stores/chat-attachments';

/** What the box is told and what it reports. */
export interface ComposerEditorInput {
  /** The conversation the box writes into; its undo history is its own. */
  conversationId: string | null;
  /** The draft as the panel holds it. */
  draft: string;
  /** What is attached to the next message. */
  attachments: ReadonlyArray<TrayItem>;
  /** Nothing goes in while the turn is being sent or the panel is moving. */
  readOnly: boolean;
  /** What the empty box says. */
  placeholder: string;
  /** The box's accessible name. */
  ariaLabel: string;
  /** Called with the draft after each edit. */
  onChange: (next: string) => void;
  /** Enter without Shift, outside an IME composition and with no `@` list open. */
  onEnter: () => void;
  /**
   * An arrow leaving the box's first or last line. False leaves the key to the
   * caret; `shown` is called just before the draft and the tray change.
   */
  onBrowse: (direction: BrowseDirection, shown: () => void) => boolean;
  /** Called with pasted files. */
  onPasteFiles: (files: File[]) => void;
  /** Called with the payload of the canvas's own clipboard text pasted into the box. */
  onPasteCanvas: (payload: ClipboardPayload) => void;
  /** Called when the limit turned something away. */
  onRefusedAtLimit: () => void;
}

/**
 * The chat box's editor.
 * @param input - What the box is told and what it reports.
 * @returns The editor, once it exists.
 */
export function useComposerEditor(input: ComposerEditorInput): Editor | null {
  const t = useTranslation();
  // The language now on screen. `t` itself never changes when it does, so the
  // effects that must follow the language list this instead.
  const locale = getLocale();
  // Read through one ref: the editor is built once, and all of these change
  // under it.
  const live = React.useRef(input);
  live.current = input;
  // The open `@` list writes its refresh here. What it lists is the tray, and
  // the tray changes with no edit in the box: an upload finishing, an item
  // added from the canvas or taken out.
  const refreshList = React.useRef<(() => void) | null>(null);
  // The draft this editor last reported, so the panel handing the same string
  // back is not mistaken for a write from outside.
  const reported = React.useRef(input.draft);
  // What the box was last given from outside it.
  const given = React.useRef<Given>({
    conversationId: input.conversationId,
    draft: input.draft,
    attachments: null,
    locale: null,
  });

  // Which way the draft about to come in was brought back, so the caret lands
  // where the same arrow goes on from; null for any other write.
  const browsed = React.useRef<BrowseDirection | null>(null);

  const editor = useEditor(
    {
      immediatelyRender: true,
      extensions: [
        ...composerExtensions({
          placeholder: () => live.current.placeholder,
          attachments: () => live.current.attachments,
          labelOf,
          onEnter: () => live.current.onEnter(),
          onBrowse: (direction) =>
            live.current.onBrowse(direction, () => {
              browsed.current = direction;
            }),
          onRefusedAtLimit: () => live.current.onRefusedAtLimit(),
          suggestion: makeMentionSuggestion<TrayItem>({
            resolveList: (query) => {
              const ready = live.current.attachments.filter((a) => a.status === 'ready');
              return {
                items: ready.filter((a) => includesIgnoringCase(labelOf(a), query)),
                emptyLabel: t('chat.composer.atEmpty'),
              };
            },
            content: (item) => chatReferenceContent(item.id),
            itemKey: (item) => item.id,
            renderItem: (item) => <AttachmentRow item={item} label={labelOf(item)} />,
            // Above the `@`: the box sits at the bottom of the column.
            placement: 'top-start',
            refreshRef: refreshList,
          }),
        }),
      ],
      content: draftContent(input.draft),
      // Lines go to the clipboard one line break apart, as the draft joins
      // them and as the textarea copied them.
      coreExtensionOptions: { clipboardTextSerializer: { blockSeparator: '\n' } },
      editorProps: {
        attributes: {
          'data-testid': 'chat-composer-box',
          role: 'textbox',
          'aria-multiline': 'true',
          // Always a tab stop, as the textarea was, read-only included. TipTap's
          // own Tabindex drops it with `contenteditable` when the box turns
          // read-only, and a focused element left with neither gives focus to
          // the body; these props are read before any plugin's, so this one holds.
          tabindex: '0',
          class:
            // The placeholder keeps to one line, as the textarea's did: wrapped,
            // its second line hangs below the empty box and makes it scroll. It has
            // no height of its own, so only its width may be clipped.
            'block w-full whitespace-pre-wrap break-words px-3 pb-1 pt-2.5 text-sm leading-normal text-foreground outline-none [&_.is-editor-empty::before]:max-w-full [&_.is-editor-empty::before]:overflow-x-clip [&_.is-editor-empty::before]:text-ellipsis [&_.is-editor-empty::before]:whitespace-nowrap',
        },
        handleDOMEvents: {
          // Copying or cutting nothing leaves the clipboard as it was, as in a
          // textarea; ProseMirror would write an empty string over it.
          copy: (view): boolean => nothingSelected(view.state),
          cut: (view): boolean => nothingSelected(view.state),
          paste: (view, event): boolean => {
            if (view.editable) {
              // Words copied from a page are taken as the page's plain text, as
              // the textarea took them; only the box's own blocks need its HTML.
              const text = plainTextOf(event.clipboardData);
              if (text === null || (event.clipboardData?.files.length ?? 0) > 0) return false;
              view.pasteText(text, event);
            } else {
              // Read-only, ProseMirror skips its own paste handling, and the
              // event would go on to the page: the canvas takes canvas nodes
              // pasted outside a field. The box keeps it, as a read-only field does.
              event.stopPropagation();
            }
            event.preventDefault();
            return true;
          },
          drop: (view, event): boolean => {
            // Words dragged in from a page land as the page's plain text, as a
            // paste of them does; a drag inside the box is ProseMirror's own move.
            if (!view.editable || view.dragging !== null || (event.dataTransfer?.files.length ?? 0) > 0) return false;
            const text = plainTextOf(event.dataTransfer);
            if (text === null) return false;
            event.preventDefault();
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
            const tr = view.state.tr.replaceRange(at, at, plainTextSlice(text, view.state.schema));
            view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(at)))).setMeta('uiEvent', 'drop').scrollIntoView());
            view.focus();
            return true;
          },
        },
        handlePaste: (_view, event): boolean => {
          const files = [...(event.clipboardData?.files ?? [])];
          if (files.length > 0) {
            // Pasted files are attached, as if picked with the attach button,
            // and the clipboard's text is left out of the box: copying a file
            // also puts its name there.
            live.current.onPasteFiles(files);
            return true;
          }
          // The canvas's own clipboard text becomes an attachment; text that
          // only looks like it is pasted as the words it is.
          const payload = parseClipboard(event.clipboardData?.getData('text/plain') ?? '');
          if (payload !== null) {
            live.current.onPasteCanvas(payload);
            return true;
          }
          // Everything else is pasted as ProseMirror pastes it; one past the
          // limit has its end cut once it is in (composerRules).
          return false;
        },
        clipboardTextParser: (text, $context): Slice => plainTextSlice(text, $context.doc.type.schema),
      },
      onUpdate: ({ editor: e }) => {
        const next = draftOf(e.state.doc);
        if (next === reported.current) return;
        reported.current = next;
        live.current.onChange(next);
      },
    },
    [],
  );

  // Everything the box takes from outside -- the conversation, its draft, the
  // tray, the language -- can change in one render: the server's first word
  // empties the draft and the tray together, and a switch brings the other
  // conversation's draft and tray. They are applied here, in this order, so the
  // attachment rule only ever runs on the document for the draft now given.
  // Before paint, so a block never shows without its name.
  React.useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const was = given.current;
    given.current = { conversationId: input.conversationId, draft: input.draft, attachments: input.attachments, locale };
    const trayOrLanguage = input.attachments !== was.attachments || locale !== was.locale;
    const direction = browsed.current;
    browsed.current = null;
    if (input.conversationId !== was.conversationId || direction !== null) {
      reported.current = input.draft;
      // Another conversation, or another message in the box: the same box
      // takes a fresh state, so the keyboard stays where it is and nothing
      // typed in the last one can be undone here.
      const doc = editor.schema.nodeFromJSON(draftContent(input.draft));
      const selection = direction === null ? undefined : direction === 'older' ? Selection.atStart(doc) : Selection.atEnd(doc);
      editor.view.updateState(EditorState.create({ doc, selection, plugins: editor.state.plugins }));
      const tr = editor.state.tr.setMeta(ATTACHMENTS_CHANGED_META, true);
      dispatchMachineEdit(editor.view, direction === null ? tr : tr.scrollIntoView());
    } else if (input.draft !== was.draft && input.draft !== reported.current) {
      // A draft written from outside: the server's first word emptying the
      // box, a quick action, a draft restored. The attachment rule runs on it.
      reported.current = input.draft;
      dispatchMachineEdit(editor.view, editor.state.tr.replaceWith(0, editor.state.doc.content.size, editor.schema.nodeFromJSON(draftContent(input.draft)).content));
    } else if (trayOrLanguage) {
      dispatchMachineEdit(editor.view, editor.state.tr.setMeta(ATTACHMENTS_CHANGED_META, true));
    }
    // An open list reads the tray and the language live.
    if (trayOrLanguage) refreshList.current?.();
  }, [editor, input.conversationId, input.draft, input.attachments, locale]);

  // Read-only keeps the keyboard through the tab stop the attributes above give
  // the box for good.
  React.useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!input.readOnly);
    if (input.readOnly) editor.view.dom.setAttribute('aria-readonly', 'true');
    else editor.view.dom.removeAttribute('aria-readonly');
  }, [editor, input.readOnly]);

  React.useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    dom.setAttribute('aria-label', input.ariaLabel);
  }, [editor, input.ariaLabel]);

  return editor;
}

/**
 * Whether the selection holds no words and no block -- what a select-all in an
 * empty box gives.
 * @param state - The box's state.
 * @returns True when there is nothing to copy.
 */
function nothingSelected(state: EditorState): boolean {
  const { from, to } = state.selection;
  return state.doc.textBetween(from, to, '\n', () => '\uFFFC') === '';
}

/**
 * The plain text to take from a paste or a drop whose HTML holds none of the
 * box's blocks: the page's own text, its line breaks and indents as the
 * textarea received them.
 * @param data - The clipboard's or the drag's data.
 * @returns The text, or null when ProseMirror's own reading applies.
 */
function plainTextOf(data: DataTransfer | null): string | null {
  const html = data?.getData('text/html') ?? '';
  if (html === '' || html.includes('data-reference-mention')) return null;
  const text = data?.getData('text/plain') ?? '';
  return text === '' ? null : text;
}

/**
 * Plain text as the box holds it: joined to the line it lands on, a paragraph
 * per line, blank lines kept.
 * @param text - The text.
 * @param schema - The box's schema.
 * @returns The slice to insert.
 */
function plainTextSlice(text: string, schema: Schema): Slice {
  const lines = text.split(/\r\n?|\n/).map((line) => schema.node('paragraph', null, line === '' ? [] : [schema.text(line)]));
  return Slice.maxOpen(Fragment.from(lines));
}

/** What the box was last given from outside it. */
interface Given {
  conversationId: string | null;
  draft: string;
  /** Null until the first time, so the blocks a draft starts with get their names. */
  attachments: ReadonlyArray<TrayItem> | null;
  locale: string | null;
}

/**
 * What an attachment's block and row show, in the language now on screen.
 * @param item - The tray item.
 * @returns Its label.
 */
function labelOf(item: TrayItem): string {
  return attachmentLabel(sharedT, item);
}

/**
 * One row of the `@` list: the icon of the item's kind, then its name. A piece
 * of the canvas takes the group's icon, being several nodes held together.
 * @param root0 - Component props.
 * @param root0.item - The tray item.
 * @param root0.label - What it is called.
 * @returns The row's content.
 */
function AttachmentRow({ item, label }: { item: TrayItem; label: string }): React.JSX.Element {
  return (
    <>
      <AttachmentKindIcon type={item.type} />
      <span dir='auto' className='truncate'>{label}</span>
    </>
  );
}
