// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The annotation write box (inner#2342): plain words plus mentions of the Project's members.
 *
 * Typing @ opens the shared `@` list (`features/reference-mention`) over the members; picking one puts a mention in.
 * Enter sends and Shift+Enter starts a new line, as the plain box did; with the list open its keys come first. The
 * value is the box's text, each mention written as `[@name](mention:userId)`.
 */
import { Extension, Node, type Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Placeholder from '@tiptap/extension-placeholder';
import Text from '@tiptap/extension-text';
import { UndoRedo } from '@tiptap/extensions';
import { splitBlock } from '@tiptap/pm/commands';
import { Plugin } from '@tiptap/pm/state';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type ReactNodeViewProps } from '@tiptap/react';
import { Suggestion } from '@tiptap/suggestion';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@web/components/ui/avatar';
import {
  ANNOTATION_MENTION_NODE,
  docFromMentionText,
  mentionTextFromDoc,
  visibleLength,
} from '@web/features/annotation-mentions/mention-doc';
import { MentionChip, MentionNamesProvider } from '@web/features/annotation-mentions/mention-names';
import { makeMentionSuggestion } from '@web/features/reference-mention/mention-suggestion';
import { createLocalUserInputTracker } from '@web/features/reference-mention/reference-mention-local-input';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';

/** A member the box can mention. */
export interface MentionMember {
  id: string;
  name: string;
  avatarUrl: string | null | undefined;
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
  /** Who the box can mention. */
  members: readonly MentionMember[];
  /** The placeholder while it is empty. */
  placeholder: string;
  /** The most characters the box holds, each mention counted as its "@name". */
  maxLength?: number;
  /** Focuses the box, caret at the end, when it arrives. */
  autoFocus?: boolean;
  /** The test id on the editable element. */
  testId?: string;
  /** Classes on the editable element. */
  className?: string;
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

/** What the box's rules read live. */
interface Wiring {
  members: readonly MentionMember[];
  onSubmit: () => void;
  onEscape?: () => boolean;
  maxLength?: number;
  emptyLabel: string;
}

/**
 * The box's own rules: the `@` list first, then Enter and Escape, then the length cap. The priority puts them ahead of
 * TipTap's default keymap, which would otherwise break the line on Enter.
 * @param live - The live inputs.
 * @returns The extension.
 */
function boxRules(live: React.RefObject<Wiring>): Extension {
  const suggestion = makeMentionSuggestion<MentionMember>({
    resolveList: (query) => {
      const q = query.toLowerCase().replace(/\s+/g, '');
      const items = live.current.members.filter((m) => m.name.toLowerCase().replace(/\s+/g, '').includes(q));
      return { items, emptyLabel: live.current.emptyLabel };
    },
    content: (member) => ({ type: ANNOTATION_MENTION_NODE, attrs: { userId: member.id, name: member.name } }),
    itemKey: (member) => member.id,
    renderItem: (member) => (
      <span className='flex items-center gap-2'>
        <Avatar className='h-5 w-5'>
          {member.avatarUrl ? <AvatarImage src={member.avatarUrl} alt='' /> : null}
          <AvatarFallback className='text-2xs'>{member.name.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        <span data-mention-name='' className='truncate'>{member.name}</span>
      </span>
    ),
    placement: 'bottom-start',
  });
  return Extension.create({
    name: 'annotationMentionBoxRules',
    priority: 150,
    addProseMirrorPlugins() {
      return [
        Suggestion<MentionMember>({ editor: this.editor, ...suggestion }),
        createLocalUserInputTracker(),
        new Plugin({
          props: {
            handleKeyDown: (view, event): boolean => {
              if (event.isComposing || view.composing) return false;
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
            const max = live.current.maxLength;
            if (max === undefined || !tr.docChanged) return true;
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
  const { value, onChange, members, placeholder, autoFocus = false, testId, className } = props;
  const t = useTranslation();
  const live = React.useRef<Wiring>({ members, onSubmit: props.onSubmit, onEscape: props.onEscape, maxLength: props.maxLength, emptyLabel: '' });
  live.current = { members, onSubmit: props.onSubmit, onEscape: props.onEscape, maxLength: props.maxLength, emptyLabel: t('annotation.mention.empty') };
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const placeholderRef = React.useRef(placeholder);
  placeholderRef.current = placeholder;

  const editor = useEditor({
    immediatelyRender: true,
    extensions: [
      Document,
      Paragraph,
      Text,
      UndoRedo,
      MentionNode,
      Placeholder.configure({ placeholder: () => placeholderRef.current }),
      boxRules(live),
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
    onUpdate: ({ editor: e }: { editor: Editor }) => {
      onChangeRef.current(mentionTextFromDoc(e.state.doc));
    },
  });

  // The value changed from outside (a draft cleared after sending, an edit filled in): show it.
  React.useEffect(() => {
    if (mentionTextFromDoc(editor.state.doc) === value) return;
    editor.commands.setContent(docFromMentionText(value), { emitUpdate: false });
  }, [editor, value]);

  React.useLayoutEffect(() => {
    if (autoFocus) editor.commands.focus('end', { scrollIntoView: false });
    // On arrival only: later, the caret is wherever the user put it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const names = React.useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);

  return (
    <MentionNamesProvider names={names}>
      <EditorContent editor={editor} />
    </MentionNamesProvider>
  );
}
