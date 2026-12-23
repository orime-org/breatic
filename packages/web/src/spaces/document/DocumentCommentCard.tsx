// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One comment thread, as the panel draws it (#18, A4 · A7 – A13 · A17).
 *
 * The quote comes first, then the opening comment and every reply below it,
 * then what this user may do about it. A thread whose words were deleted
 * has no card (A13).
 *
 * WHAT IS OFFERED IS `annotationRights`, delivered with canvas annotations
 * (#1881), so a comment and a canvas note answer the same question the same
 * way: the author may withdraw their own, an owner may remove anybody's, and
 * nobody may rewrite what somebody else said. Resolving is not the author's
 * privilege — settling a discussion belongs to whoever may write.
 *
 * The thread store asks its own auth before every write, so a control drawn
 * by mistake would fail rather than damage anything. Drawing the right ones
 * is what keeps a user from being offered something that cannot happen.
 *
 * The quote does not say whether the comment was made on a selection or on a
 * whole block. Design §6.1 settles that the two entries are the same
 * operation past the range, so there is no kind to draw.
 *
 * WHAT IT OFFERS IS ONLY OFFERED ON THE THREAD BEING READ (user 2026-09-22).
 * The panel is a column of threads to read; a reply box and two buttons on
 * every one of them makes it a column of controls, and only the thread the
 * user is on is the one they are about. Opening a thread — a press here, a
 * press on its highlight in the body — is what brings them out.
 *
 * A THREAD NOBODY IS READING IS FOLDED, for the same reason: a column where
 * every thread is written out in full cannot be read down at all. Every
 * comment on it is cut to three lines, and once it holds more than two only
 * its first and its most recent are drawn — the shape CKEditor's sidebar
 * folds an inactive thread into (`maxCommentCharsWhenCollapsed` trimming each
 * one, `maxCommentsWhenCollapsed` 2 holding the rest back). Opening it
 * unfolds it; there is no separate control, because the press that would
 * work one is already the press that opens the thread.
 */

import { Bot, Pencil, X } from 'lucide-react';
import * as React from 'react';

import { canEditContent, type ProjectRole } from '@breatic/shared';
import { MentionText } from '@web/features/annotation-mentions/mention-names';
import { AssignToAgentMenu } from '@web/features/annotation-assign/AssignToAgentMenu';

import { PreviewImg } from '@web/components/PreviewImg';
import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { formatRelativeTime } from '@web/lib/format-relative-time';
import { cn } from '@web/lib/utils';
import { DocumentCommentWriteBox } from '@web/spaces/document/DocumentCommentWriteBox';
import {
  annotationRights,
  canPostAnnotations,
} from '@web/spaces/canvas/annotation/rights';
import { openedBy } from '@web/spaces/document/document-comment-auth';
import { mediaNameOf, type MediaQuote } from '@web/spaces/document/document-comment-media';
import { getNodeIcon } from '@web/spaces/canvas/lib/node-icon';
import { StudioAvatar } from '@web/ui/StudioAvatar';
import { AnnotationSendEntries, AnnotationSendEntry } from '@web/features/annotation-send/AnnotationSendEntries';
import { useQueuedAnnotations } from '@web/stores/annotation-send-queue';
import { useCurrentUserStore } from '@web/stores/current-user';
import { toast } from '@web/lib/toast';
import type {
  CommentCardView,
  CommentEntryView,
} from '@web/spaces/document/use-comment-cards';

/**
 * The box every card in the rail is drawn on.
 *
 * Shared with the draft card: one comment being written and one already
 * written are the same object to a user, and a surface described twice
 * drifts.
 */
export const CARD_SURFACE =
  'rounded-content-sm border border-border bg-card p-2.5';

/** The outline a card wears while it is the one being read, on `data-selected`. */
export const CARD_READING_OUTLINE = 'data-[selected=true]:border-active-border';

/**
 * The words a card is about, one line at the top of it.
 *
 * Shared with the draft card for the reason the surface is: a comment being
 * written and one already written say which words they are about the same way.
 * @param root0 - The words and the test hook.
 * @param root0.words - The words the comment is about.
 * @param root0.testId - Test hook for the line.
 * @returns The line.
 */
export function CommentQuote({
  words,
  testId,
}: {
  words: string;
  testId: string;
}): React.JSX.Element {
  return (
    <div data-testid={testId} className='mb-2 border-s border-note-border ps-1.5 text-2xs text-muted-foreground'>
      <p dir='auto' className='truncate'>
        {words}
      </p>
    </div>
  );
}

/**
 * The picture, video or audio a card is about, one line at the top of it in
 * the place of quoted words: a picture's thumbnail or the kind's icon, then
 * its name (inner#1316 §5.4).
 * @param root0 - The media and the test hook.
 * @param root0.media - What the comment is on.
 * @param root0.testId - Test hook for the line.
 * @returns The line.
 */
export function MediaCommentQuote({ media, testId }: { media: MediaQuote; testId: string }): React.JSX.Element {
  const t = useTranslation();
  const Icon = getNodeIcon(media.type);
  return (
    <p
      data-testid={testId}
      className='mb-2 flex min-w-0 items-center gap-1.5 border-s border-note-border ps-1.5 text-2xs text-muted-foreground'
    >
      {media.type === 'image'
        ? <PreviewImg src={media.url} alt='' className='h-6 w-6 shrink-0 rounded object-cover' />
        : (
          // The thumbnail's size, so every card's name starts on one line.
          <span className='flex h-6 w-6 shrink-0 items-center justify-center rounded bg-muted'>
            <Icon className='h-3 w-3' aria-hidden='true' />
          </span>
        )}
      <span dir='auto' className='truncate'>{mediaNameOf(media, t)}</span>
    </p>
  );
}

interface DocumentCommentCardProps {
  /** The thread this card is for. */
  card: CommentCardView;
  /**
   * Whether that press in the body landed on this thread.
   *
   * A press where two comments overlap lands on both (A20), so this says
   * "you hit this one" and nothing more — the card draws its border with it.
   */
  marked: boolean;
  /**
   * Whether this is the thread the user is reading.
   *
   * One at a time, even where a press marked two: two reply boxes open at
   * once and neither is the one they meant. Everything a user can do to a
   * thread is offered here and nowhere else.
   */
  reading: boolean;
  /** This user's role on the project. */
  myRole: ProjectRole;
  /** This user's account id, absent until the session resolves. */
  viewerId: string | undefined;
  /**
   * What the user has written into this thread's reply box and not sent.
   *
   * Held by the editor (`document-comment-unsent.ts`) and handed down by the
   * panel: a thread settled by a peer takes its card out of the open filter,
   * and the panel can be mounted again (StrictMode mounts it twice), so a
   * reply living in the card's state or the panel's would go with either —
   * words the user typed and never agreed to throw away.
   */
  draft: string;
  /** Remembers what has been written into the reply box. */
  onDraft: (threadId: string, body: string) => void;
  /**
   * Hands a reply to the send queue (inner#2291 design 7.1). Returns whether it went, so the box empties at once;
   * false for blank words or a full Space.
   */
  onReply: (threadId: string, body: string) => boolean;
  /** The send-queue group a thread's replies wait in, shown at its end; null where none can wait. */
  replyGroup?: (threadId: string) => string | null;
  /** Marks the thread settled. */
  onResolve: (threadId: string) => void;
  /** Brings a settled thread back. */
  onReopen: (threadId: string) => void;
  /** Withdraws the whole thread. */
  onDelete: (threadId: string) => void;
  /** Withdraws one reply. */
  onDeleteReply: (threadId: string, commentId: string) => void;
  /** Rewrites one comment, on cards that offer it to its author. Returns false when it did not land. */
  onEdit?: (threadId: string, commentId: string, body: string) => boolean;
  /** The send-queue group a comment's rewrite waits in, where the card offers rewriting. */
  rewriteGroup?: (commentId: string) => string | null;
  /** Whether its boxes mention members on @ (inner#2342); off where its annotations send no notices. */
  allowMentions?: boolean;
  /** Assigns the thread to the picked Agent (inner#2413); absent where the card cannot be written to or its annotations take no assignment. */
  onAssign?: (threadId: string, conversationId: string) => void;
}

/**
 * How many comments a folded thread shows: its first and its most recent.
 *
 * CKEditor's `maxCommentsWhenCollapsed` default, and the two that carry the
 * thread: what it is about, and where it has got to.
 */
const FOLDED_ENTRY_COUNT = 2;

/**
 * How much of a comment a card nobody is reading shows.
 *
 * Cut by lines rather than by characters, which is what the browser can do
 * exactly: the ellipsis lands where the text actually wraps, at whatever
 * width the panel happens to be and in whatever script the comment is
 * written. CKEditor cuts the same thing by character count.
 */
const FOLDED_LINE_CLAMP = 'line-clamp-3';

interface EntryProps {
  /** The comment to draw. */
  entry: CommentEntryView;
  /** Whether this user may withdraw it. */
  canDelete: boolean;
  /** Whether this user may rewrite it. */
  canEdit: boolean;
  /** Whether to cut it to three lines, which every unread card does. */
  shortened: boolean;
  /** Withdraws it. */
  onDelete: () => void;
  /** Rewrites it; false when it was not sent. */
  onEdit: (body: string) => boolean;
  /** The send-queue group its rewrite waits in; null where it is not rewritten. */
  rewriteGroup: string | null;
  /** Whether its rewrite box mentions members on @. */
  allowMentions: boolean;
}

/**
 * One comment or reply.
 * @param root0 - See {@link EntryProps}.
 * @param root0.entry - The comment to draw.
 * @param root0.canDelete - Whether this user may withdraw it.
 * @param root0.canEdit - Whether this user may rewrite it.
 * @param root0.shortened - Whether to cut it to three lines.
 * @param root0.onDelete - Withdraws it.
 * @param root0.onEdit - Rewrites it.
 * @param root0.rewriteGroup - The send-queue group its rewrite waits in.
 * @param root0.allowMentions - Whether its rewrite box mentions members on @.
 * @returns The entry.
 */
function Entry({
  entry,
  canDelete,
  canEdit,
  shortened,
  onDelete,
  onEdit,
  rewriteGroup,
  allowMentions,
}: EntryProps): React.JSX.Element {
  const t = useTranslation();
  const author = entry.author ?? t('spaces.document.comment.unknownAuthor');
  // The words being rewritten, while the box is open.
  const [editing, setEditing] = React.useState<string | null>(null);
  // Somebody took away the right to rewrite it, or locked what it is on.
  React.useEffect(() => {
    if (canEdit || editing === null) return;
    setEditing(null);
    toast.warning(t('canvas.annotation.cannotWrite'));
  }, [canEdit, editing, t]);
  const me = useSentAsMe();
  // Its new words, sent and not yet written.
  const rewrite = useQueuedAnnotations(rewriteGroup ?? '')[0];
  /** Send the rewritten words, closing the box. */
  const save = (): void => {
    const body = editing?.trim() ?? '';
    if (body === '') return;
    if (onEdit(body)) setEditing(null);
  };
  if (rewrite !== undefined) {
    return (
      <div className='mb-2 last:mb-0' data-testid='doc-comment-entry'>
        <AnnotationSendEntry entry={rewrite} {...me} textClassName='text-sm' />
      </div>
    );
  }
  return (
    <div className='mb-2 flex gap-2 last:mb-0' data-testid='doc-comment-entry'>
      <StudioAvatar
        name={author}
        type='personal'
        avatarUrl={entry.avatarUrl}
        size='sm'
        data-testid='doc-comment-avatar'
      />
      <div className='min-w-0 flex-1'>
        <div className='flex items-center text-2xs'>
          <span dir='auto' className='min-w-0 truncate font-medium'>{author}</span>
          {entry.fromAgent ? (
            <span className='ms-1.5 shrink-0 whitespace-nowrap text-muted-foreground' data-testid='doc-comment-from-agent'>
              {t('spaces.document.comment.fromAgent')}
            </span>
          ) : null}
          <time
            className='ms-1.5 shrink-0 whitespace-nowrap text-muted-foreground'
            dateTime={entry.createdAt.toISOString()}
          >
            {formatRelativeTime(entry.createdAt.getTime(), t)}
          </time>
          {canEdit && editing === null && (
            <Button
              variant='chrome-ghost'
              size='icon'
              className='ms-auto size-4.5'
              aria-label={t('spaces.document.comment.edit')}
              data-testid='doc-comment-edit'
              onClick={() => setEditing(entry.body)}
            >
              <Pencil className='h-3 w-3' />
            </Button>
          )}
          {canDelete && (
            <Button
              variant='chrome-ghost'
              size='icon'
              className={cn('size-4.5 hover-enabled:text-status-error-foreground', !(canEdit && editing === null) && 'ms-auto')}
              aria-label={t('spaces.document.comment.deleteReply')}
              data-testid='doc-comment-delete-reply'
              onClick={onDelete}
            >
              <X className='h-3 w-3' />
            </Button>
          )}
        </div>
        {editing === null || !canEdit ? (
          <div
            dir='auto'
            className={`mt-0.5 [unicode-bidi:plaintext] whitespace-pre-wrap break-words text-sm ${
            shortened ? FOLDED_LINE_CLAMP : ''
          }`}
          >
            <MentionText text={entry.body} />
          </div>
        ) : (
          <DocumentCommentWriteBox
            name='edit'
            allowMentions={allowMentions}
            className='mt-1'
            value={editing}
            placeholder={t('spaces.document.comment.placeholder')}
            onChange={setEditing}
            onSave={save}
            onCancel={() => setEditing(null)}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- a box the user just opened with the pencil; they expect to type immediately
            autoFocus
          />
        )}
      </div>
    </div>
  );
}

/**
 * How the cards show a note this user has sent: their name and face.
 * @returns The lead and the aside of its entry.
 */
export function useSentAsMe(): Required<Pick<React.ComponentProps<typeof AnnotationSendEntry>, 'lead' | 'aside'>> {
  const t = useTranslation();
  const me = useCurrentUserStore((s) => s.user);
  const name = me?.name ?? t('spaces.document.comment.unknownAuthor');
  const avatarUrl = me?.avatarUrl ?? null;
  return React.useMemo(() => ({
    lead: () => <span dir='auto' className='min-w-0 truncate font-medium'>{name}</span>,
    aside: <StudioAvatar name={name} type='personal' avatarUrl={avatarUrl} size='sm' />,
  }), [name, avatarUrl]);
}

/**
 * One thread's card.
 * @param root0 - See {@link DocumentCommentCardProps}.
 * @param root0.card - The thread to draw.
 * @param root0.marked - Whether the press in the body landed on this thread.
 * @param root0.reading - Whether this is the thread being read.
 * @param root0.myRole - This user's role.
 * @param root0.viewerId - This user's account id.
 * @param root0.draft - What has been written into the reply box and not sent.
 * @param root0.onDraft - Remembers what has been written there.
 * @param root0.onReply - Adds a reply.
 * @param root0.onResolve - Marks it settled.
 * @param root0.onReopen - Brings it back.
 * @param root0.onDelete - Withdraws the thread.
 * @param root0.onDeleteReply - Withdraws one reply.
 * @param root0.onEdit - Rewrites one comment, where the card offers it.
 * @param root0.rewriteGroup - The send-queue group one comment's rewrite waits in.
 * @param root0.replyGroup - The send-queue group its replies wait in.
 * @param root0.allowMentions - Whether its boxes mention members on @.
 * @param root0.onAssign - Assigns the thread to an Agent, where its annotations take assignments.
 * @returns The card.
 */
export const DocumentCommentCard = React.memo(function DocumentCommentCard({
  card,
  marked,
  reading,
  myRole,
  viewerId,
  draft,
  onDraft,
  onReply,
  onResolve,
  onReopen,
  onDelete,
  onDeleteReply,
  onEdit,
  rewriteGroup,
  replyGroup,
  allowMentions = true,
  onAssign,
}: DocumentCommentCardProps): React.JSX.Element {
  const t = useTranslation();
  const reply = draft;
  const setReply = React.useCallback(
    (body: string) => {
      onDraft(card.id, body);
    },
    [card.id, onDraft],
  );
  const mayWrite = canPostAnnotations(myRole);
  const settled = card.settled;
  const mayDeleteThread = annotationRights({
    role: myRole,
    viewerId,
    authorId: openedBy(card.entries.map((entry) => ({ userId: entry.authorId }))),
  }).canDelete;

  // Two questions, and only one of them counts comments. Every comment on a
  // thread nobody is reading is cut to three lines, however few there are —
  // one comment at the 300-character cap is about nine lines in this column.
  // Holding comments back needs more than two of them to hold back.
  const shortened = !reading;
  const folded = shortened && card.entries.length > FOLDED_ENTRY_COUNT;
  const drawn = folded
    ? [card.entries[0]!, card.entries[card.entries.length - 1]!]
    : card.entries;

  const send = React.useCallback(() => {
    if (onReply(card.id, reply)) setReply('');
  }, [card.id, onReply, reply, setReply]);
  const sendGroup = replyGroup?.(card.id) ?? null;
  const me = useSentAsMe();

  /** Throws away what was written, which is what Cancel and Escape do. */
  const callOff = React.useCallback(() => {
    setReply('');
  }, [setReply]);

  return (
    <article
      data-testid='doc-comment-card'
      data-thread={card.id}
      data-settled={settled}
      data-selected={marked}
      className={`${CARD_SURFACE} ${CARD_READING_OUTLINE} data-[settled=true]:text-muted-foreground`}
    >
      {card.media === null
        ? <CommentQuote words={card.quote} testId='doc-comment-card-quote' />
        : <MediaCommentQuote media={card.media} testId='doc-comment-card-quote' />}

      {drawn.map((entry, index) => (
        <React.Fragment key={entry.id}>
          <Entry
            entry={entry}
            // The opening comment is the thread: withdrawing it is withdrawing
            // the thread, which is the control below rather than this one.
            canDelete={
              reading &&
              entry.id !== card.entries[0]?.id &&
              annotationRights({
                role: myRole,
                viewerId,
                authorId: entry.authorId,
              }).canDelete
            }
            allowMentions={allowMentions}
            canEdit={reading && onEdit !== undefined && annotationRights({ role: myRole, viewerId, authorId: entry.authorId }).canEdit}
            shortened={shortened}
            onDelete={() => {
              onDeleteReply(card.id, entry.id);
            }}
            onEdit={(body) => onEdit?.(card.id, entry.id, body) ?? false}
            rewriteGroup={rewriteGroup?.(entry.id) ?? null}
          />
          {/* Between the first comment and the most recent one, which is
              where what is being held back sits. */}
          {folded && index === 0 && (
            <p
              data-testid='doc-comment-folded-count'
              className='mb-2 text-2xs text-muted-foreground'
            >
              {t('spaces.document.comment.folded', {
                count: card.entries.length - drawn.length,
              })}
            </p>
          )}
        </React.Fragment>
      ))}

      {sendGroup === null ? null : (
        <AnnotationSendEntries group={sendGroup} {...me} className='mb-2' textClassName='text-sm' />
      )}

      {/* A settled thread takes no replies: the discussion is over until
          somebody reopens it. */}
      {mayWrite && reading && !settled && (
        <DocumentCommentWriteBox
          name='reply'
          allowMentions={allowMentions}
          className='mt-2'
          value={reply}
          placeholder={t('spaces.document.comment.reply')}
          onChange={setReply}
          onSave={send}
          onCancel={callOff}
        />
      )}

      {mayWrite && reading && (
        <div className='mt-2.5 flex flex-wrap gap-1.5 border-t border-border pt-2'>
          {settled ? (
            <Button
              variant='outline'
              size='sm'
              data-testid='doc-comment-reopen'
              onClick={() => {
                onReopen(card.id);
              }}
            >
              {t('spaces.document.comment.reopen')}
            </Button>
          ) : (
            <Button
              variant='outline'
              size='sm'
              data-testid='doc-comment-resolve'
              onClick={() => {
                onResolve(card.id);
              }}
            >
              {t('spaces.document.comment.resolve')}
            </Button>
          )}
          {onAssign !== undefined && canEditContent(myRole) && !settled && (
            <AssignToAgentMenu onPick={(conversationId) => onAssign(card.id, conversationId)}>
              <Button variant='outline' size='sm' data-testid='annotation-assign' icon={<Bot className='size-3.5' />}>
                {t('annotation.assign.entry')}
              </Button>
            </AssignToAgentMenu>
          )}
          {mayDeleteThread && (
            <Button
              variant='outline'
              size='sm'
              className='ms-auto hover-enabled:text-status-error-foreground'
              data-testid='doc-comment-delete'
              onClick={() => {
                onDelete(card.id);
              }}
            >
              {t('spaces.document.comment.deleteThread')}
            </Button>
          )}
        </div>
      )}
    </article>
  );
});
