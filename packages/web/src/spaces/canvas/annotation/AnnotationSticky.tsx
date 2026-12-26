// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A collaboration sticky: what somebody said about this part of the canvas,
 * the replies under it, and a box to answer in.
 *
 * What the user gets when they open a pin (#1881 §8.7). It floats beside the
 * pin rather than being the node itself, so it keeps one size at every zoom —
 * `getNodeToolbarTransform` (`@xyflow/system@0.0.79:1492`) turns the node's
 * rect into screen coordinates and then only translates, never scales.
 *
 * Every write goes to collab (inner#2291), and every draft through
 * `reduceDraft`. One box at a time across the whole sticky, and that is an
 * invariant the reducer is built on rather than a preference: §6.2's table
 * reads "an entry point does not render while a box is open", and the reducer
 * refuses a second `open` on the strength of it. Left standing, the other
 * entry points wrote into the open draft — measured on a board, typing in the
 * reply box while rewriting the body replaced the body and Enter saved it over
 * the note.
 */

import { NOTE_MAX_CHARS } from '@breatic/shared';
import * as React from 'react';
import { X } from 'lucide-react';

import { canEditContent, type ProjectRole } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { MentionTextBox } from '@web/features/annotation-mentions/MentionTextBox';
import { useAnnotationNotices } from '@web/features/annotation-mentions/use-annotation-notices';
import { trySendAnnotationWrite } from '@web/data/yjs/annotation-rpc-client';
import { docName } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { AnnotationEntry } from '@web/spaces/canvas/annotation/AnnotationEntry';
import { useAnnotationNames } from '@web/spaces/canvas/annotation/names';
import {
  NOTE_BOX_MAX_HEIGHT,
  NOTE_EDITOR_CLASS,
  NOTE_MENTION_CLASS,
  NOTE_REGION_MAX_HEIGHT,
} from '@web/spaces/canvas/annotation/caps';
import { useNoteBox } from '@web/spaces/canvas/annotation/note-box-keys';
import { NoteScroller } from '@web/spaces/canvas/annotation/NoteScroller';
import {
  CLOSED_DRAFT,
  reduceDraft,
  type DraftAction,
  type DraftState,
  type DraftTarget,
} from '@web/stores/annotation-draft';
import type { OpenAnnotationDraft } from '@web/stores/canvas-session';
import { useAssignAnnotation } from '@web/features/annotation-assign/assign-host';
import {
  annotationRights,
  canPostAnnotations,
  type AnnotationRights,
} from '@web/spaces/canvas/annotation/rights';
import {
  useCanvasContext,
  useCanvasSession,
  useCanvasSessionStore,
} from '@web/spaces/canvas/canvas-context';
import { useCurrentUserStore } from '@web/stores/current-user';
import { annotationSendGroup, postAnnotation, stickyReplies, useQueuedAnnotations, type QueuedAnnotation } from '@web/stores/annotation-send-queue';
import { AnnotationSendEntries } from '@web/features/annotation-send/AnnotationSendEntries';

/**
 * Whether an entry is the one the open box belongs to.
 * @param at - The entry asking.
 * @param target - What the open draft is written against, if anything.
 * @returns True when they name the same entry. A new annotation or a new reply
 *   has no target, so it names none of them.
 */
function isTarget(at: DraftTarget, target: DraftTarget): boolean {
  if (at === null || target === null) return false;
  if (at.kind === 'body') return target.kind === 'body';
  return target.kind === 'reply' && target.id === at.id;
}

interface AnnotationStickyProps {
  data: AnnotationNodeView;
  /** The node this sticky belongs to. */
  nodeId: string;
  locked?: boolean;
}

/**
 * Whether a waiting note is the reply that says the sticky was assigned.
 * @param note - The note.
 * @returns True for that reply.
 */
function isAssignedReply(note: QueuedAnnotation): boolean {
  return note.write.type === 'annotation:sticky:reply' && note.write.payload.assignment?.kind === 'assigned';
}

/**
 * Draw a sticky and everything said on it.
 * @param root0 - Annotation sticky props.
 * @param root0.data - The sticky: body, author, time, edits, replies.
 * @param root0.nodeId - The node this sticky belongs to.
 * @param root0.locked - Whether the node is locked, freezing every write.
 * @returns The collaboration sticky element.
 */
export const AnnotationSticky = React.memo(function AnnotationSticky({
  data,
  nodeId,
  locked,
}: AnnotationStickyProps): React.JSX.Element {
  const t = useTranslation();
  const { projectId, spaceId, myRole } = useCanvasContext();
  const viewerId = useCurrentUserStore((s) => s.user?.id);
  const myName = useCurrentUserStore((s) => s.user?.name ?? '');

  // Names come from the board, which asks for everybody on it in one request
  // rather than one per sticky. Resolved from their accounts and not from the
  // project roster: a note keeps its author's name after they leave the
  // project (A11), and the roster holds only who is on it now.
  const profiles = useAnnotationNames();

  // The box lives in the canvas store, keyed by this node, rather than in this
  // component: the canvas culls offscreen nodes and a draft held here went out
  // with the DOM. Reading it back is a subscription to this one key, so a
  // keystroke on one sticky redraws that sticky and nothing else.
  const open_ = useCanvasSession((s) => s.annotationDrafts[nodeId]);
  const setAnnotationDraft = useCanvasSession((s) => s.setAnnotationDraft);
  const draft = open_?.draft ?? CLOSED_DRAFT;
  const target = open_?.target ?? null;

  const frozen = locked === true;
  const open = draft.mode !== 'closed';
  const composing = open && draft.use === 'reply' ? draft.text : '';

  // The thread, and whether this client has a reply of its own arriving in it.
  // Set when a post lands, spent when the reply it wrote turns up — which is
  // when the DOM the scroll acts on exists.
  const thread = React.useRef<HTMLDivElement>(null);
  const followTheThread = React.useRef(false);
  const replyCount = data.replies.length;
  const sendGroup = annotationSendGroup(docName.canvasSpace(projectId, spaceId), stickyReplies(nodeId));
  // Assigning the note writes a reply of this user's too, posted once the Agent holds the message (inner#2413).
  const assignedReply = useQueuedAnnotations(sendGroup).find(isAssignedReply)?.id;
  React.useEffect(() => {
    if (assignedReply !== undefined) followTheThread.current = true;
  }, [assignedReply]);
  React.useEffect(() => {
    if (!followTheThread.current) return;
    followTheThread.current = false;
    const viewport = thread.current;
    if (viewport === null) return;
    viewport.scrollTop = viewport.scrollHeight;
  }, [replyCount]);

  // A locked node is frozen whole — content, name, existence (§8.4) — which
  // means "no writes here", what a viewer means. The canvas being read-only
  // does not: a Commenter reads the canvas and still writes notes, which collab
  // writes on their behalf (inner#2291), so the role decides.
  const role: ProjectRole = frozen ? 'viewer' : myRole;
  const rightsFor = React.useCallback(
    (authorId: string): AnnotationRights =>
      annotationRights({ role, viewerId, authorId }),
    [role, viewerId],
  );

  // A sticky names its authors and draws no faces (user 2026-09-14), so the
  // avatar the endpoint also returns goes unread.
  const nameOf = React.useCallback(
    (authorId: string): string => profiles.get(authorId)?.name ?? '',
    [profiles],
  );

  // Collab writes a note's words on the writer's behalf (inner#2291), and both
  // a rewrite and a reply go through the send queue (design 7.1): a rewrite
  // stands where the entry's words do, a reply at the end of the thread, until
  // collab has written it, and then its notices go. A full Space says so before
  // anything goes, and the box stays.
  const notify = useAnnotationNotices();
  const dataRef = React.useRef(data);
  dataRef.current = data;
  const assign = useAssignAnnotation();
  const assignNote = React.useCallback(
    (conversationId: string): void => {
      assign(conversationId, () => ({ surface: 'canvas-sticky', nodeId, sticky: dataRef.current, nameOf }));
    },
    [assign, nodeId, nameOf],
  );
  const rewriteGroup = React.useCallback(
    (replyId?: string): string => annotationSendGroup(docName.canvasSpace(projectId, spaceId), `rewrite:${nodeId}${replyId === undefined ? '' : `:${replyId}`}`),
    [nodeId, projectId, spaceId],
  );
  const rewrite = React.useCallback(
    (at: DraftTarget, text: string): boolean => {
      const name = docName.canvasSpace(projectId, spaceId);
      if (!checkAdd(name).ok) return false;
      const replyId = at?.kind === 'reply' ? at.id : undefined;
      const note = dataRef.current;
      // Read now: by the time collab answers, the note says the new words.
      const before = replyId === undefined ? note.content : note.replies.find((reply) => reply.id === replyId)?.content;
      postAnnotation({
        docName: name,
        group: rewriteGroup(replyId),
        write: { type: 'annotation:sticky:edit', payload: { nodeId, ...(replyId === undefined ? {} : { replyId }), body: text } },
        text,
        failedMessage: t('spaces.document.comment.writeFailed'),
        // Its notices (inner#2342): a rewrite tells whoever it newly mentions.
        onLanded: () => notify({ action: 'edit', before, body: text }, { surface: 'canvas-sticky', nodeId }, text),
      });
      return true;
    },
    [nodeId, projectId, spaceId, rewriteGroup, notify, t],
  );

  const post = React.useCallback(
    (text: string): boolean => {
      const name = docName.canvasSpace(projectId, spaceId);
      if (!checkAdd(name).ok) return false;
      const note = dataRef.current;
      const thread = [{ authorId: note.createdBy, body: note.content }, ...note.replies.map((reply) => ({ authorId: reply.createdBy, body: reply.content }))];
      postAnnotation({
        docName: name,
        group: sendGroup,
        write: { type: 'annotation:sticky:reply', payload: { nodeId, body: text } },
        text,
        failedMessage: t('spaces.document.comment.writeFailed'),
        // Its notices (inner#2342): a reply tells everyone in the thread.
        onLanded: () => notify({ action: 'reply', body: text, thread }, { surface: 'canvas-sticky', nodeId }, text),
      });
      return true;
    },
    [nodeId, projectId, spaceId, sendGroup, notify, t],
  );
  const leadAsMe = React.useCallback(() => <span dir='auto' className='font-medium'>{myName}</span>, [myName]);

  /**
   * Remove this note, or one of its replies, through collab.
   * @param replyId - The reply; absent for the whole note.
   */
  const remove = React.useCallback(
    (replyId?: string): void => {
      void trySendAnnotationWrite(docName.canvasSpace(projectId, spaceId), {
        type: 'annotation:sticky:delete',
        payload: { nodeId, ...(replyId === undefined ? {} : { replyId }) },
      });
    },
    [nodeId, projectId, spaceId],
  );

  /**
   * What this sticky has open right now, straight from the store.
   *
   * The reducer needs the draft as it stood at the moment of the event, and a
   * commit has to be written from the handler — a state updater must stay
   * pure, and under StrictMode it runs twice. Reading the store rather than
   * the render's own copy answers both without a ref to keep in step.
   * @returns The open box, or a closed draft with no target.
   */
  const sessionStore = useCanvasSessionStore();
  const readDraft = React.useCallback((): OpenAnnotationDraft => {
    const held = sessionStore.getState().annotationDrafts[nodeId];
    return held ?? { draft: CLOSED_DRAFT, target: null };
  }, [sessionStore, nodeId]);

  const apply = React.useCallback(
    (action: DraftAction): void => {
      const held = readDraft();
      const next = reduceDraft(held.draft, action);
      if (next === held.draft) return;
      /** Tell the store the next state. */
      const settle = (): void => {
        // A closed draft is forgotten.
        setAnnotationDraft(
          nodeId,
          next.mode === 'closed' && next.dropped === undefined
            ? null
            : { draft: next, target: next.mode === 'closed' ? null : held.target },
        );
      };
      if (next.commit === undefined) {
        settle();
        return;
      }
      if (next.use === 'reply') {
        if (!post(next.commit)) return;
        followTheThread.current = true;
      } else if (!rewrite(held.target, next.commit)) return;
      settle();
    },
    [nodeId, readDraft, setAnnotationDraft, rewrite, post],
  );

  // §6.2's one criterion for the IME, asked by every way out of the reply box.
  const replyBoxKeys = useNoteBox(
    apply,
    () => readDraft().draft.mode !== 'closed',
  );

  const openDraft = React.useCallback(
    (at: DraftTarget, use: DraftState['use'], text: string): void => {
      const next = reduceDraft(readDraft().draft, { type: 'open', use, text });
      setAnnotationDraft(nodeId, { draft: next, target: at });
    },
    [nodeId, readDraft, setAnnotationDraft],
  );

  // The reply box is the one entry point whose element stays on screen while
  // it is being used, so it opens its draft on the first character rather than
  // on a press somewhere else.
  const intoReplyBox = React.useCallback(
    (action: DraftAction): void => {
      if (readDraft().draft.mode === 'closed') openDraft(null, 'reply', '');
      apply(action);
    },
    [readDraft, openDraft, apply],
  );

  // A draft open against something a collaborator just deleted has nowhere to
  // land. The reducer closes it and marks why, so the sticky can say so rather
  // than leaving the words in a box that writes nowhere.
  React.useEffect(() => {
    const at = readDraft().target;
    if (at?.kind !== 'reply') return;
    if (data.replies.some((reply) => reply.id === at.id)) return;
    apply({ type: 'drop', why: 'targetGone' });
  }, [data.replies, readDraft, apply]);

  // What an entry may still offer while a box is open somewhere on the sticky.
  //
  // Edit goes everywhere — that is the invariant the reducer rests on (§6.2
  // reads "an entry point does not render while a box is open") and it refuses
  // a second open on a live draft, so an Edit offered anywhere is a command
  // that cannot act. Delete goes on ONE entry: the one the box belongs to,
  // where the "this was deleted" notice would report the user's own action
  // back to them as something that had befallen them. Everywhere else Delete
  // stands — it opens no box, and taken off the whole sticky it meant one
  // character in the reply box left nothing on the note deletable.
  const offeredWhileBoxOpen = React.useCallback(
    (rights: AnnotationRights, at: DraftTarget): AnnotationRights =>
      open
        ? { ...rights, canEdit: false, canDelete: rights.canDelete && !isTarget(at, target) }
        : rights,
    [open, target],
  );

  // Whether this person may add words at all: their role, and the lock. Who
  // wrote the note has nothing to do with it.
  const mayWrite = canPostAnnotations(role);

  // The right to write can be taken away while a box is open — somebody locks
  // the node, or an owner demotes the writer to viewer. The lock used to reach
  // the entry points and stop: the menu and the reply box went, the open edit
  // box and its Save stayed, and pressing Save wrote into the frozen node.
  // Both halves are needed. The gate on `editingBody` below takes the box off
  // the same render, and this drops the draft behind it — a box removed while
  // its draft stayed open would leave the sticky with no entry points at all
  // and no way back. It says so rather than closing quietly: the words were
  // taken away by somebody else, same as a deleted entry, and the writer is
  // owed the same account.
  React.useEffect(() => {
    if (!mayWrite) apply({ type: 'drop', why: 'cannotWrite' });
  }, [mayWrite, apply]);

  const editingBody =
    mayWrite && open && draft.use === 'edit' && isTarget(target, { kind: 'body' })
      ? draft.text
      : undefined;
  // The reply box renders while nothing is open, and while the open box IS it.
  const canReply = mayWrite && (!open || draft.use === 'reply');

  return (
    <div
      className={cn(
        // `rounded-chrome` rather than a content radius: a note is chrome, and
        // the box it grows out of already takes this one
        // (`AnnotationComposer.tsx`). The content scale answers Tweaks, so a
        // moved step would round the box one way and the sticky Enter turns it
        // into another (user 2026-09-16).
        'w-[200px] overflow-hidden rounded-chrome border border-note-border bg-note text-note-foreground',
        // The elevation the box it was typed in already had: a note lives on
        // top of a picture, and an edge alone reads as pasted flat onto it
        // (1.06:1 against the canvas in light, 1.38:1 in dark).
        'shadow-md',
        NOTE_MENTION_CLASS,
      )}
      data-testid='annotation-sticky'
    >
      <AnnotationEntry
        content={data.content}
        createdAt={data.createdAt}
        editedAt={data.editedAt}
        authorName={nameOf(data.createdBy)}
        rights={offeredWhileBoxOpen(rightsFor(data.createdBy), { kind: 'body' })}
        editing={editingBody}
        rewriteGroup={rewriteGroup()}
        ownScroller
        testId='annotation-sticky-body'
        onEdit={() => openDraft({ kind: 'body' }, 'edit', data.content)}
        // Through collab, which checks the author, the owner and the lock
        // (inner#2291); a sticky joins no group, so its own lock is the one.
        onDelete={() => remove()}
        onDraft={apply}
        {...(canEditContent(role) ? { onAssign: assignNote } : {})}
      />

      {data.replies.length === 0 ? null : (
        // `nodrag` beside the scroller's own wheel claim: a press selects a
        // line instead of flinging the note across it (measured at 112px).
        // Same pair, same reason, as the text node's body.
        <NoteScroller
          cap={NOTE_REGION_MAX_HEIGHT}
          className='nodrag border-t border-note-border'
          viewportRef={thread}
          data-testid='annotation-sticky-replies'
        >
          {data.replies.map((reply) => {
            const editing =
              mayWrite &&
              open &&
              draft.use === 'edit' &&
              isTarget(target, { kind: 'reply', id: reply.id })
                ? draft.text
                : undefined;
            return (
              <AnnotationEntry
                key={reply.id}
                content={reply.content}
                createdAt={reply.createdAt}
                editedAt={reply.editedAt}
                authorName={nameOf(reply.createdBy)}
                rights={offeredWhileBoxOpen(rightsFor(reply.createdBy), {
                  kind: 'reply',
                  id: reply.id,
                })}
                editing={editing}
                rewriteGroup={rewriteGroup(reply.id)}
                testId={`annotation-sticky-reply-${reply.id}`}
                onEdit={() =>
                  openDraft(
                    { kind: 'reply', id: reply.id },
                    'edit',
                    reply.content,
                  )
                }
                onDelete={() => remove(reply.id)}
                onDraft={apply}
              />
            );
          })}
        </NoteScroller>
      )}

      <AnnotationSendEntries
        group={sendGroup}
        lead={leadAsMe}
        statusAtEnd
        statusClassName='text-note-foreground-muted'
        className='nodrag border-t border-note-border px-2 py-1.5'
        textClassName='text-xs'
      />

      {draft.dropped === undefined ? null : (
        // Where the words went, when it was not this person's doing. It needs
        // a way out of its own: the box is closed, so none of the draft's
        // events reach the reducer any more, and left standing the line sits
        // on the sticky for as long as the page does.
        <div
          className='nodrag flex items-start gap-1 border-t border-note-border px-2 py-1.5'
          data-testid='annotation-sticky-drop-notice'
        >
          <p className='min-w-0 flex-1 text-2xs text-note-foreground-muted'>
            {t(
              draft.dropped === 'targetGone'
                ? 'canvas.annotation.targetGone'
                : 'canvas.annotation.cannotWrite',
            )}
          </p>
          <Button
            variant='ghost'
            size='compact'
            className='w-6 shrink-0 px-0'
            data-testid='annotation-sticky-drop-dismiss'
            onClick={() => apply({ type: 'dismiss' })}
          >
            <X className='h-3 w-3' />
          </Button>
        </div>
      )}

      {canReply ? (
        <div
          // The box takes the whole width and the post button sits under it
          // (user 2026-09-14, design §8.1.1). Beside the box it spent a third
          // of a 200px note's width and left a 34px box next to a 24px
          // button; the rewrite box above already stacks its own buttons, and
          // so does the chat composer this is shaped like.
          className='nodrag flex flex-col gap-1.5 border-t border-note-border px-2 py-1.5'
        >
          <NoteScroller
            cap={NOTE_BOX_MAX_HEIGHT}
            className='min-w-0'
            data-testid='annotation-sticky-reply-scroller'
          >
            <div onCompositionStart={replyBoxKeys.box.onCompositionStart} onCompositionEnd={replyBoxKeys.box.onCompositionEnd}>
              <MentionTextBox
                value={composing}
                placeholder={t('canvas.annotation.replyPlaceholder')}
                maxLength={NOTE_MAX_CHARS}
                testId='annotation-sticky-reply-input'
                className={NOTE_EDITOR_CLASS}
                // Opens on the first character worth writing and ends on the
                // last. "Is somebody writing in this box" has one answer, and it
                // is `worthWriting`'s — the reducer refuses to write anything
                // else. Asked a second way here, the band between the two was a
                // state nothing was designed for: whitespace held a draft open,
                // which stands every entry point down (§6.2), so Rewrite went
                // off the whole note with nothing on screen to put it back.
                onChange={(text) =>
                  text.trim() === ''
                    ? apply({ type: 'cancel' })
                    : intoReplyBox({ type: 'type', text })
                }
                onSubmit={() => apply({ type: 'save' })}
                // Escape is this box's only while it holds a reply. With nothing
                // typed it belongs to the sticky, which collapses on it (§8.7.3);
                // swallowing it here left a user whose caret sat in this box
                // unable to collapse the note from the keyboard at all.
                onEscape={() => {
                  if (readDraft().draft.mode === 'closed') return false;
                  apply({ type: 'escape' });
                  return true;
                }}
              />
            </div>
          </NoteScroller>
          {composing.length === 0 ? null : (
            // Drawn for exactly as long as the box holds a draft — the same
            // emptiness the `onChange` above opens and closes on. Asked here
            // as `trim()` instead, the two disagreed on whitespace: one space
            // opened the draft, which stands every entry point down (§6.2), so
            // Rewrite went off the whole note while this row stayed hidden and
            // left nothing on screen that put it back.
            //
            // Always there, it was a permanently greyed control holding width
            // on a note that has 182px of it, and the empty note no longer
            // matches the one shape the reply row was confirmed in: a single
            // full-width box.
            // Cancel and post, the pair the rewrite box above offers. Pressing
            // either takes the caret out of the box, and what is written stays
            // regardless: `reduceDraft`'s `blur` case keeps every draft but
            // the placing box's. Both act on the click rather than the press
            // down, so sliding off one of them still calls it off.
            <div className='flex justify-end gap-1'>
              <Button
                variant='outline'
                size='compact'
                className='text-2xs'
                data-testid='annotation-sticky-reply-cancel'
                onClick={() => {
                  if (replyBoxKeys.composing()) return;
                  apply({ type: 'cancel' });
                }}
              >
                {t('canvas.annotation.cancel')}
              </Button>
              <Button
                size='compact'
                className='text-2xs'
                data-testid='annotation-sticky-reply-post'
                onClick={() => {
                  if (replyBoxKeys.composing()) return;
                  apply({ type: 'save' });
                }}
              >
                {t('canvas.annotation.save')}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
});
