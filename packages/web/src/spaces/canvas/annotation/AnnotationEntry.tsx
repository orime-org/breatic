// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One thing somebody said on a sticky: the annotation itself, or one reply
 * under it.
 *
 * Both are the same shape — who, when, the words, and a menu for the person
 * who wrote them — so they are one component rather than two that drift. What
 * differs is only which write the caller performs when the draft commits.
 *
 * A name, no face (user 2026-09-14). A sticky is 200px wide and a thread runs
 * down it; a portrait beside every line spends that width on the same faces
 * repeating and leaves the words what is left.
 */

import { NOTE_MAX_CHARS } from '@breatic/shared';
import * as React from 'react';
import { Bot, MoreHorizontal } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { MentionTextBox, type MentionTextBoxHandle } from '@web/features/annotation-mentions/MentionTextBox';
import { AssignToAgentMenu } from '@web/features/annotation-assign/AssignToAgentMenu';
import { useTranslation } from '@web/i18n/use-translation';
import { AnnotationSendEntry } from '@web/features/annotation-send/AnnotationSendEntries';
import { formatRelativeTime } from '@web/lib/format-relative-time';
import type { DraftAction } from '@web/stores/annotation-draft';
import { useQueuedAnnotations } from '@web/stores/annotation-send-queue';
import { AnnotationBody } from '@web/spaces/canvas/annotation/AnnotationBody';
import {
  NOTE_EDITOR_CLASS,
  NOTE_BOX_MAX_HEIGHT,
  NOTE_REGION_MAX_HEIGHT,
} from '@web/spaces/canvas/annotation/caps';
import { useNoteBox } from '@web/spaces/canvas/annotation/note-box-keys';
import { NoteScroller } from '@web/spaces/canvas/annotation/NoteScroller';
import type { AnnotationRights } from '@web/spaces/canvas/annotation/rights';

export interface AnnotationEntryProps {
  /** The words, as the author typed them. */
  content: string;
  /** When it was posted, epoch ms. */
  createdAt: number;
  /** When it was last rewritten, epoch ms. Absent until somebody edits it. */
  editedAt?: number;
  /** The author's display name, or an empty string while the name loads. */
  authorName: string;
  /** What this person may do to this particular entry. */
  rights: AnnotationRights;
  /** The draft text while this entry is being rewritten, else undefined. */
  editing?: string;
  /** The send-queue group its rewrite waits in. */
  rewriteGroup?: string;
  /** Start rewriting this entry. */
  onEdit: () => void;
  /** Remove this entry. */
  onDelete: () => void;
  /**
   * Advance the draft this box is writing into.
   *
   * The whole vocabulary rather than a hand-picked few (a change, a save, a
   * cancel): the box is the only thing that sees the keystrokes, so anything
   * the keys can mean has to be sayable from here.
   */
  onDraft: (action: DraftAction) => void;
  /**
   * Whether this entry caps and scrolls what is under its header.
   *
   * The annotation does, because nothing else on the sticky would: a note is
   * a landmark on the board, and `NOTE_MAX_CHARS` bounds what goes in without
   * bounding how tall it draws — 300 characters of short lines still stand
   * taller than the note may.
   * A reply does not — the thread it sits in is already a scroller, and a
   * second one inside it would give the user two nested scrollbars for one
   * column of words.
   */
  ownScroller?: boolean;
  /** Test hook prefix, so a reply and the annotation are tellable apart. */
  testId: string;
  /** Assigns the annotation to the picked Agent (inner#2413); on the annotation's own entry only. */
  onAssign?: (conversationId: string) => void;
}

/**
 * Draw one annotation or reply.
 * @param props - Everything about this entry and what may be done to it.
 * @returns The entry's header, body, and — while editing — its box.
 */
export function AnnotationEntry(props: AnnotationEntryProps): React.JSX.Element {
  const t = useTranslation();
  // The person asked to rewrite this; the caret belongs in the box they asked
  // for, not wherever the menu item left it. Done with a ref rather than
  // `autoFocus`, which the a11y rule refuses and which fires on mount only.
  const boxRef = React.useRef<MentionTextBoxHandle>(null);
  const {
    content,
    createdAt,
    editedAt,
    authorName,
    rights,
    editing,
    testId,
  } = props;
  // The name answers late, and the id is not a name — showing it would put a
  // uuid where a person belongs. The fallback says what we know: nobody has
  // told us yet.
  const name = authorName.length > 0 ? authorName : t('canvas.annotation.unknownAuthor');
  // Its new words, sent and not yet written, stand where the document's do (inner#2291 design 7.1).
  const rewrite = useQueuedAnnotations(props.rewriteGroup ?? '')[0];
  const showMenu = rewrite === undefined && (rights.canEdit || rights.canDelete);
  const open = editing !== undefined;
  const lead = React.useCallback(() => <span dir='auto' className='truncate font-medium'>{name}</span>, [name]);
  // On the transition that OPENS the box, not on every render where it is
  // open. The draft outlives the node's DOM on purpose (the canvas culls
  // offscreen nodes, #1881 E7), so a sticky panned back into view mounts with
  // its box already open — and focusing there takes the caret out of whatever
  // the user is typing in elsewhere on the board. Measured with two
  // stickies: with an edit box open on one, half a reply typed on the other,
  // and the first panned back, the caret landed in the returning note's box
  // and the reply was discarded on blur.
  //
  // Closing hands the caret back to the ⋯ menu the box was opened from, so the
  // keyboard carries on from where the user left it.
  //
  // §6.2's one criterion for the IME, asked by every way out of this box.
  const rewriteBoxKeys = useNoteBox(props.onDraft);
  const wasOpen = React.useRef(open);
  const menuRef = React.useRef<HTMLButtonElement>(null);
  const boxViewport = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (open && !wasOpen.current) {
      // The box opens holding what the entry already says, and a rewrite
      // carries on from the end of it.
      boxRef.current?.focusEnd();
      // Past the cap the scroller around the box decides what is on screen,
      // and the caret is at the end — so the end is what opens. Measured on a
      // board with 14 lines: the box opened 284px short of it, with the caret
      // out of sight until the user scrolled by hand. Same move the thread
      // makes to follow a reply it just posted.
      const viewport = boxViewport.current;
      if (viewport !== null) viewport.scrollTop = viewport.scrollHeight;
    }
    if (!open && wasOpen.current) menuRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // Which cap this entry's words live under, or none.
  const cap =
    props.ownScroller === true
      ? NOTE_REGION_MAX_HEIGHT
      : open || rewrite !== undefined
        ? NOTE_BOX_MAX_HEIGHT
        : null;

  /**
   * Words under this entry's cap, if it has one.
   * @param inner - The words, or the box rewriting them.
   * @returns Them, in a scroller when capped.
   */
  const scrolled = (inner: React.ReactNode): React.ReactNode =>
    cap === null ? inner : (
      <NoteScroller cap={cap} viewportRef={boxViewport} data-testid={`${testId}-scroller`}>
        {inner}
      </NoteScroller>
    );

  // What a cap applies to: the words, settled or being rewritten. The buttons
  // below stay out of it — swept in, they went below the fold on anything long
  // enough to fill the cap and the user had to scroll the box they were
  // typing in to find the one that keeps it.
  const words =
    rewrite !== undefined ? (
      <AnnotationSendEntry
        entry={rewrite}
        lead={lead}
        statusAtEnd
        statusClassName='text-note-foreground-muted'
        textClassName='text-xs'
        scroller={scrolled}
      />
    ) : editing === undefined ? (
      <AnnotationBody source={content} />
    ) : (
      <div onCompositionStart={rewriteBoxKeys.box.onCompositionStart} onCompositionEnd={rewriteBoxKeys.box.onCompositionEnd}>
        <MentionTextBox
          value={editing}
          maxLength={NOTE_MAX_CHARS}
          placeholder=''
          boxRef={boxRef}
          className={NOTE_EDITOR_CLASS}
          testId={`${testId}-input`}
          onChange={(text) => props.onDraft({ type: 'type', text })}
          onSubmit={() => props.onDraft({ type: 'save' })}
          onEscape={() => {
            props.onDraft({ type: 'escape' });
            return true;
          }}
        />
      </div>
    );

  const buttons =
    editing === undefined ? null : (
      <div className='flex justify-end gap-1'>
        <Button
          variant='outline'
          size='compact'
          className='text-2xs'
          onClick={() => {
            if (rewriteBoxKeys.composing()) return;
            props.onDraft({ type: 'cancel' });
          }}
          data-testid={`${testId}-cancel`}
        >
          {t('canvas.annotation.cancel')}
        </Button>
        <Button
          size='compact'
          className='text-2xs'
          // Blanking a note is not deleting it, so the reducer keeps the box
          // open and writes nothing, and the empty box with its Cancel beside
          // it is the account of that. The button stays enabled for that
          // reason (#1945: something must happen on this press, so HTML
          // `disabled` is the wrong tool) — a disabled control dispatches no
          // click, so `onDraft` would never run and the press would be a
          // silent nothing. It also leaves `document.activeElement` on
          // `<body>`, where the canvas answers Backspace by deleting the
          // selected node: this note and its whole thread.
          onClick={() => {
            if (rewriteBoxKeys.composing()) return;
            props.onDraft({ type: 'save' });
          }}
          data-testid={`${testId}-save`}
        >
          {t('canvas.annotation.save')}
        </Button>
      </div>
    );

  return (
    // `nodrag` lets a pointer press select the words instead of dragging the
    // note: without it a drag across a line moved the note 112px on a real
    // board and selected nothing. Same reason as the text node's body and the
    // group's name field.
    <div className='nodrag px-2 py-1.5' data-testid={testId}>
      {rewrite !== undefined ? null : <div className='flex items-center gap-1.5'>
        <span dir='auto' className='truncate text-2xs font-medium' data-testid={`${testId}-author`}>
          {name}
        </span>
        {/* `ms-auto` here and nowhere else in this row: it takes all the
            leftover width, so the name sits at one edge and the time at the
            other, with whatever follows the time riding along behind it. A
            second `ms-auto` further along would split the leftover and strand
            the time in the middle. */}
        <span
          className='ms-auto shrink-0 text-2xs text-note-foreground-muted'
          data-testid={`${testId}-time`}
        >
          {formatRelativeTime(createdAt, t)}
        </span>
        {editedAt === undefined ? null : (
          <span
            className='shrink-0 text-2xs text-note-foreground-muted'
            data-testid={`${testId}-edited`}
          >
            {t('canvas.annotation.edited')}
          </span>
        )}
        {props.onAssign === undefined ? null : (
          <AssignToAgentMenu onPick={props.onAssign} tooltip>
            <Button variant='ghost' size='compact' className='w-6 shrink-0 px-0' aria-label={t('annotation.assign.entry')} data-testid='annotation-assign'>
              <Bot className='h-3.5 w-3.5' />
            </Button>
          </AssignToAgentMenu>
        )}
        {showMenu ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={menuRef}
                variant='ghost'
                size='compact'
                className='w-6 shrink-0 px-0'
                data-testid={`${testId}-menu`}
              >
                <MoreHorizontal className='h-3.5 w-3.5' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' sideOffset={4}>
              {rights.canEdit ? (
                <DropdownMenuItem
                  onSelect={props.onEdit}
                  data-testid={`${testId}-edit`}
                >
                  {t('canvas.annotation.edit')}
                </DropdownMenuItem>
              ) : null}
              {rights.canDelete ? (
                <DropdownMenuItem
                  onSelect={props.onDelete}
                  data-testid={`${testId}-delete`}
                >
                  {t('canvas.annotation.delete')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>}
      <div className={editing === undefined ? undefined : 'mt-1 flex flex-col gap-1'}>
        {/* An entry with a scroller of its own uses it for both readings —
            the words, and the box rewriting them, which stands where they
            stood. An entry without one still needs a cap while a box is open:
            the box grows with what is typed and nothing else bounds it, so
            inside the thread's own 180px scroller a long rewrite pushed its
            buttons below the fold — the body's shape, one level down. */}
        {rewrite === undefined ? scrolled(words) : words}
        {buttons}
      </div>
    </div>
  );
}
