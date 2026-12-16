// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { CommentBody, ThreadData } from '@blocknote/core/comments';
import type { ThreadStore } from '@blocknote/core/comments';
import type { ProjectRole } from '@breatic/shared';
import { useUserProfiles } from '@web/data/use-user-profiles';
import { toast } from '@web/lib/toast';
import { DocumentCommentCard } from '@web/spaces/document/DocumentCommentCard';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { alreadyAnnounced, postThreadReply, postThreadWrite, rewriteOf, threadSendGroup } from '@web/spaces/document/document-comment-thread-store';
import { repliesTo } from '@web/stores/annotation-send-queue';
import { mentionTextFromBody, type AnnotationTarget } from '@breatic/shared';
import { useAnnotationNotices } from '@web/features/annotation-mentions/use-annotation-notices';
import type { CommentCardView } from '@web/spaces/document/use-comment-cards';

/** A thread handed to an assignment, as the card shows it. */
export interface AssignedThread {
  thread: ThreadData;
  quote: string;
  /** An author's name; empty while it is not known. */
  nameOf: (userId: string) => string;
}

/** A thread's card read straight from a thread store. */
export interface ThreadStoreCardProps {
  thread: ThreadData;
  /** What the card quotes where a Document card quotes its words: a time, a place. */
  quote: string;
  store: ThreadStore;
  myRole: ProjectRole;
  viewerId: string | undefined;
  /** Whether this connection may write threads now. */
  canWrite: boolean;
  /** What has been written in its reply box and not sent, kept outside the card so it outlives the card. */
  draft: string;
  onDraft: (threadId: string, body: string) => void;
  /** What a failed write says. */
  failedMessage: string;
  /** Whether authors may rewrite their own comments here. */
  editable?: boolean;
  /** Where a notice about this thread opens it; no notices are sent without it (inner#2342). */
  noticeTarget?: (threadId: string) => AnnotationTarget;
  /** Assigns the thread to the picked Agent, its authors named as the card names them (inner#2413). */
  onAssign?: (conversationId: string, assigned: AssignedThread) => void;
}

/**
 * One thread of a store no editor holds (Motion annotations, media node annotations): the Document comment card;
 * replies and rewrites go to the send queue, resolving and reopening write through the store, behind its size gate.
 * @param props - The thread and the store it writes through.
 * @param props.thread - The thread.
 * @param props.quote - What the card quotes.
 * @param props.store - The thread store.
 * @param props.myRole - The user's role.
 * @param props.viewerId - The user's id.
 * @param props.canWrite - Whether threads may be written now.
 * @param props.draft - Its unsent reply.
 * @param props.onDraft - Keeps its unsent reply.
 * @param props.failedMessage - What a failed write says.
 * @param props.editable - Whether authors may rewrite their own comments here.
 * @param props.noticeTarget - Where a notice about this thread opens it.
 * @param props.onAssign - Assigns the thread to an Agent.
 * @returns The card.
 * @throws {never} Never.
 */
export function ThreadStoreCard({ thread, quote, store, myRole, viewerId, canWrite, draft, onDraft, failedMessage, editable = false, noticeTarget, onAssign }: ThreadStoreCardProps): React.JSX.Element {
  const authorIds = React.useMemo(() => thread.comments.map((comment) => comment.userId), [thread.comments]);
  const profiles = useUserProfiles(authorIds);
  const card = React.useMemo((): CommentCardView => ({
    id: thread.id,
    settled: thread.resolved,
    quote,
    media: null,
    entries: thread.comments.filter((comment) => comment.deletedAt === undefined).map((comment) => ({
      id: comment.id,
      author: profiles.get(comment.userId)?.name ?? null,
      authorId: comment.userId,
      avatarUrl: profiles.get(comment.userId)?.avatarUrl ?? null,
      body: mentionTextFromBody(comment.body),
      createdAt: comment.createdAt,
      fromAgent: false,
    })),
  }), [thread, quote, profiles]);
  /**
   * Run one write; a full Space has said so in its own toast.
   * @param write - The write.
   * @returns Whether it landed.
   */
  const run = React.useCallback(async (write: () => Promise<unknown>): Promise<boolean> => {
    try {
      await write();
      return true;
    } catch (err) {
      if (!alreadyAnnounced(err)) toast.error(failedMessage);
      return false;
    }
  }, [failedMessage]);
  const notify = useAnnotationNotices();
  const onReply = React.useCallback((threadId: string, body: string): boolean => {
    const before = thread.comments.filter((comment) => comment.deletedAt === undefined).map((comment) => ({ authorId: comment.userId, body: comment.body }));
    return postThreadReply(store, {
      threadId,
      body,
      failedMessage,
      ...(noticeTarget === undefined ? {} : { onLanded: () => notify({ action: 'reply', body: body.trim(), thread: before }, noticeTarget(threadId), body) }),
    });
  }, [store, thread.comments, noticeTarget, notify, failedMessage]);
  const replyGroup = React.useCallback((threadId: string): string | null => threadSendGroup(store, repliesTo(threadId)), [store]);
  const onResolve = React.useCallback((threadId: string): void => { void run(() => store.resolveThread({ threadId })); }, [run, store]);
  const onReopen = React.useCallback((threadId: string): void => { void run(() => store.unresolveThread({ threadId })); }, [run, store]);
  const onDelete = React.useCallback((threadId: string): void => { void run(() => store.deleteThread({ threadId })); }, [run, store]);
  const onDeleteReply = React.useCallback((threadId: string, commentId: string): void => { void run(() => store.deleteComment({ threadId, commentId })); }, [run, store]);
  const onEdit = React.useCallback((threadId: string, commentId: string, body: string): boolean => {
    const before = thread.comments.find((comment) => comment.id === commentId)?.body;
    return postThreadWrite(store, {
      target: rewriteOf(commentId),
      request: (at) => at.rewriteRequest(threadId, commentId, asCommentBody(body) as CommentBody),
      text: body,
      failedMessage,
      ...(noticeTarget === undefined ? {} : { onLanded: () => notify({ action: 'edit', before, body }, noticeTarget(threadId), body) }),
    }) !== null;
  }, [store, thread.comments, noticeTarget, notify, failedMessage]);
  const rewriteGroup = React.useCallback((commentId: string): string | null => threadSendGroup(store, rewriteOf(commentId)), [store]);
  const assign = React.useMemo(
    () => (onAssign === undefined || !canWrite ? undefined : (_threadId: string, conversationId: string): void => {
      onAssign(conversationId, { thread, quote, nameOf: (userId) => profiles.get(userId)?.name ?? '' });
    }),
    [onAssign, canWrite, thread, quote, profiles],
  );
  return <DocumentCommentCard card={card} marked={false} reading myRole={canWrite ? myRole : 'viewer'} viewerId={viewerId} draft={draft} onDraft={onDraft}
    onReply={onReply} replyGroup={replyGroup} onResolve={onResolve} onReopen={onReopen} onDelete={onDelete} onDeleteReply={onDeleteReply}
    onEdit={editable ? onEdit : undefined} rewriteGroup={editable ? rewriteGroup : undefined} allowMentions={noticeTarget !== undefined} onAssign={assign} />;
}
