// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The annotation write box (inner#2342): plain words plus mentions of the Project's members.
 *
 * Typing @ opens the shared `@` list (`features/reference-mention`) over the members; picking one puts a mention in.
 * Enter sends and Shift+Enter starts a new line, as the plain box did; with the list open its keys come first. The
 * value is the box's text, each mention written as `[@name](mention:userId)`.
 */
import { Extension, Node } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Placeholder from '@tiptap/extension-placeholder';
import Text from '@tiptap/extension-text';
import { UndoRedo } from '@tiptap/extensions';
import { splitBlock } from '@tiptap/pm/commands';
import { Plugin } from '@tiptap/pm/state';
import { Editor, EditorContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { Suggestion } from '@tiptap/suggestion';
import * as React from 'react';

import {
  ANNOTATION_MENTION_NODE,
  docFromMentionText,
  mentionTextFromDoc,
  visibleLength,
} from '@web/features/annotation-mentions/mention-doc';
import { MentionChip, useMentionMembers, type MentionMember } from '@web/features/annotation-mentions/mention-names';
import { makeMentionSuggestion } from '@web/features/reference-mention/mention-suggestion';
import { createLocalUserInputTracker } from '@web/features/reference-mention/reference-mention-local-input';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useCurrentUserStore } from '@web/stores/current-user';
import { StudioAvatar } from '@web/ui/StudioAvatar';

export type { MentionMember };


/** What a caller can ask of the box. */
export interface MentionTextBoxHandle {
  /** Focuses the box with the caret after its words. */
  focusEnd: () => void;
}

interface MentionTextBoxProps {
  /** The text, mentions written as markdown. */
  value: string;
  /** Called with the new text on every change. */
  onChange: (next: string) => void;
  /** Enter, outside an input method's composition and with no `@` list open. */
  onSubmit: () => void;
  /** Escape with no `@` list open; returns whether the box handled it. */
  onEscape?: () => boolean;
  /** Whether @ opens the member list; off for a box whose words stay plain. */
  allowMentions?: boolean;
  /**
   * Slide the `@` list back on screen when it would leave the window: for a box in a panel by the window edge. A box on
   * the canvas leaves it off, and its list stays on its `@` as the canvas pans.
   */
  keepListOnScreen?: boolean;
  /** The placeholder while it is empty. */
  placeholder: string;
  /** The most characters the box holds, each mention counted as its "@name". */
  maxLength?: number;
  /** Focuses the box, caret at the end, when it arrives. */
  focusOnArrival?: boolean;
  /** Held still while its words are being written: no key, typing or paste changes or sends anything. */
  busy?: boolean;
  /** The test id on the editable element. */
  testId?: string;
  /** Classes on the editable element. */
  className?: string;
  /** Receives the box's handle. */
  boxRef?: React.Ref<MentionTextBoxHandle>;
}

/**
 * The chip the editor draws for a mention node.
 * @param root0 - The node view props.
 * @param root0.node - The mention node.
 * @returns The chip.
 */
function MentionNodeView({ node }: ReactNodeViewProps): React.JSX.Element {
  return (
    <NodeViewWrapper as='span' className='cursor-default'>
      <MentionChip userId={String(node.attrs.userId)} name={String(node.attrs.name)} />
    </NodeViewWrapper>
  );
}

/** A mention: one inline unit that Backspace takes away whole. */
const MentionNode = Node.create({
  name: ANNOTATION_MENTION_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() {
    return { userId: { default: '' }, name: { default: '' } };
  },
  renderHTML({ node }) {
    return ['span', { 'data-annotation-mention': '' }, `@${String(node.attrs.name)}`];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MentionNodeView, { as: 'span' });
  },
  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => {
        const { empty, $from } = editor.state.selection;
        const before = $from.nodeBefore;
        if (!empty || before?.type.name !== ANNOTATION_MENTION_NODE) return false;
        return editor.commands.deleteRange({ from: $from.pos - before.nodeSize, to: $from.pos });
      },
    };
  },
});

/** Keys the editor has handled itself; the wrapper's Escape fallback leaves these alone. */
const seenByEditor = new WeakSet<Event>();

/** What the box's rules read live. */
interface Wiring {
  members: readonly MentionMember[];
  onSubmit: () => void;
  onEscape?: () => boolean;
  maxLength?: number;
  busy: boolean;
  emptyLabel: string;
}

/**
 * The box's own rules: the `@` list first, then Enter and Escape, then the length cap. The priority puts them ahead of
 * TipTap's default keymap, which would otherwise break the line on Enter.
 * @param live - The live inputs.
 * @param allowMentions - Whether @ opens the member list.
 * @param keepListOnScreen - Whether the list slides back on screen at the window edge.
 * @returns The extension.
 */
function boxRules(live: React.RefObject<Wiring>, allowMentions: boolean, keepListOnScreen: boolean): Extension {
  const suggestion = makeMentionSuggestion<MentionMember>({
    resolveList: (query) => {
      const q = query.toLowerCase().replace(/\s+/g, '');
      // The writer is listed last: mentioning oneself is allowed, and the list's first row is what Enter picks.
      const self = useCurrentUserStore.getState().user?.id;
      const items = live.current.members
        .filter((m) => m.name.toLowerCase().replace(/\s+/g, '').includes(q))
        .sort((a, b) => Number(a.id === self) - Number(b.id === self));
      return { items, emptyLabel: live.current.emptyLabel };
    },
    content: (member) => ({ type: ANNOTATION_MENTION_NODE, attrs: { userId: member.id, name: member.name } }),
    itemKey: (member) => member.id,
    renderItem: (member) => (
      <span className='flex min-w-0 items-center gap-2'>
        <StudioAvatar name={member.name} type='personal' avatarUrl={member.avatarUrl ?? null} size='xs' data-testid='mention-member-avatar' />
        <span data-mention-name='' className='min-w-0 truncate'>{member.name}</span>
        {/* The name keeps the room: when both do not fit, the handle gives way first. */}
        {member.handle ? <span data-mention-handle='' className='ml-auto min-w-0 shrink-[4] truncate pl-2 text-xs text-muted-foreground'>@{member.handle}</span> : null}
      </span>
    ),
    // Above the `@`, its left edge on the `@`: a write box takes its lines below where they start (user 2026-12-08).
    placement: 'top-start',
    keepOnScreen: keepListOnScreen,
  });
  let pressing = false;
  return Extension.create({
    name: 'annotationMentionBoxRules',
    priority: 150,
    addProseMirrorPlugins() {
      return [
        ...(allowMentions ? [Suggestion<MentionMember>({ editor: this.editor, ...suggestion }), createLocalUserInputTracker()] : []),
        new Plugin({
          props: {
            handleDOMEvents: {
              // Every key the editor itself takes part in is marked, so the box's own Escape fallback (below, on the
              // wrapper) runs only for a key an overlay claimed before the editor saw it.
              keydown: (_view, event): boolean => {
                seenByEditor.add(event);
                return false;
              },
              // Focus given back by script (a Space shown again) puts the caret where the box last had it at once;
              // a press places it itself.
              mousedown: (): boolean => {
                pressing = true;
                return false;
              },
              focus: (view): boolean => {
                if (!pressing) view.focus();
                pressing = false;
                return false;
              },
            },
            // A paste past the cap keeps the longest start that fits, as the plain box's maxLength did.
            handlePaste: (view, _event, slice): boolean => {
              if (live.current.busy) return true;
              const max = live.current.maxLength;
              if (max === undefined) return false;
              const { from, to } = view.state.selection;
              const room = max - (visibleLength(view.state.doc) - view.state.doc.textBetween(from, to, '\n').length);
              const text = slice.content.textBetween(0, slice.content.size, '\n');
              if (text.length <= room) return false;
              if (room > 0) view.dispatch(view.state.tr.insertText(text.slice(0, room)).scrollIntoView());
              return true;
            },
            handleKeyDown: (view, event): boolean => {
              if (event.isComposing || view.composing) return false;
              if (live.current.busy && (event.key === 'Enter' || event.key === 'Escape')) {
                event.preventDefault();
                event.stopPropagation();
                return true;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                if (event.shiftKey) splitBlock(view.state, view.dispatch);
                else live.current.onSubmit();
                return true;
              }
              if (event.key === 'Escape' && live.current.onEscape?.() === true) {
                event.preventDefault();
                event.stopPropagation();
                return true;
              }
              return false;
            },
          },
          filterTransaction: (tr, state): boolean => {
            if (!tr.docChanged) return true;
            if (live.current.busy) return false;
            const max = live.current.maxLength;
            if (max === undefined) return true;
            const after = visibleLength(tr.doc);
            return after <= max || after <= visibleLength(state.doc);
          },
        }),
      ];
    },
  });
}

/**
 * The annotation write box.
 * @param props - The box's props.
 * @returns The box.
 */
export function MentionTextBox(props: MentionTextBoxProps): React.JSX.Element {
  const { value, onChange, placeholder, focusOnArrival = false, allowMentions = true, keepListOnScreen = false, busy = false, testId, className } = props;
  const members = useMentionMembers();
  const t = useTranslation();
  const live = React.useRef<Wiring>({ members, onSubmit: props.onSubmit, onEscape: props.onEscape, maxLength: props.maxLength, busy, emptyLabel: '' });
  live.current = { members, onSubmit: props.onSubmit, onEscape: props.onEscape, maxLength: props.maxLength, busy, emptyLabel: t('annotation.mention.empty') };
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const placeholderRef = React.useRef(placeholder);
  placeholderRef.current = placeholder;

  // Built once and kept while the box is on the page: hiding a Space cleans up effects as unmounting does, and the
  // words, the caret and the undo history are on the editor (inner#1235 A13, as `PromptEditor` keeps its own).
  const [editor] = React.useState(() => new Editor({
    extensions: [
      Document,
      Paragraph,
      Text,
      UndoRedo,
      MentionNode,
      Placeholder.configure({ placeholder: () => placeholderRef.current }),
      boxRules(live, allowMentions, keepListOnScreen),
    ],
    content: docFromMentionText(value),
    editorProps: {
      attributes: {
        ...(testId ? { 'data-testid': testId } : {}),
        role: 'textbox',
        'aria-multiline': 'true',
        class: cn('whitespace-pre-wrap break-words outline-none [&_.is-editor-empty::before]:pointer-events-none [&_.is-editor-empty::before]:float-left [&_.is-editor-empty::before]:h-0 [&_.is-editor-empty::before]:text-muted-foreground [&_.is-editor-empty::before]:content-[attr(data-placeholder)]', className),
      },
    },
    onUpdate: ({ editor: e }) => {
      onChangeRef.current(mentionTextFromDoc(e.state.doc));
    },
  }));
  // Taken down once the box has left the page. A hidden Space keeps its elements on the page, so its box stays.
  const shell = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const element = shell.current;
    return () => {
      window.setTimeout(() => {
        if (element?.isConnected !== true && !editor.isDestroyed) editor.destroy();
      }, 0);
    };
  }, [editor]);

  // The value changed from outside (a draft cleared after sending, an edit filled in): show it.
  React.useEffect(() => {
    if (editor.isDestroyed || mentionTextFromDoc(editor.state.doc) === value) return;
    editor.commands.setContent(docFromMentionText(value), { emitUpdate: false });
  }, [editor, value]);

  React.useImperativeHandle(props.boxRef, () => ({ focusEnd: () => editor.commands.focus('end', { scrollIntoView: false }) }), [editor]);

  // On arrival only, and spent there: a Space shown again runs this effect again, and that is not the box arriving
  // (inner#1235 A19). Later, the caret is wherever the user put it.
  const focusedOnArrival = React.useRef(focusOnArrival);
  React.useLayoutEffect(() => {
    if (!focusedOnArrival.current) return;
    focusedOnArrival.current = false;
    editor.commands.focus('end', { scrollIntoView: false });
  }, [editor]);

  // An overlay holding the box claims Escape for it before the box sees the key (`leaveWordsToTheBox`), and
  // ProseMirror takes no part in a key whose default is already prevented. The box then runs its key handlers itself,
  // the `@` list first.
  const onClaimedEscape = React.useCallback(
    (event: React.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !event.defaultPrevented || seenByEditor.has(event.nativeEvent) || event.nativeEvent.isComposing || editor.view.composing) return;
      editor.view.someProp('handleKeyDown', (handle) => handle(editor.view, event.nativeEvent));
    },
    [editor],
  );

  return (
    <div ref={shell} role='presentation' className={busy ? 'opacity-60' : undefined} onKeyDown={onClaimedEscape}>
      <EditorContent editor={editor} />
    </div>
  );
}
