// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whom an annotation write tells (inner#2342). A new annotation tells the people it mentions; a reply tells the people
 * it mentions, and tells everyone already in the thread -- its author, whoever replied, whoever was mentioned -- that it
 * was replied to; a rewrite tells only the people it newly mentions. The server drops the writer, non-members and
 * anyone told twice.
 */
import { isUserId, mentionedUserIds, newlyMentioned } from '@breatic/shared';

/** One comment of a thread: who wrote it and its body, in either body format. */
export interface ThreadComment {
  authorId: string;
  body: unknown;
}

/** An annotation write. */
export type AnnotationWrite =
  | { action: 'post'; body: unknown }
  | { action: 'reply'; body: unknown; thread: readonly ThreadComment[] }
  | { action: 'edit'; before: unknown; body: unknown };

/**
 * Everyone in a thread: whoever wrote in it and whoever it mentions, once each, in order.
 * @param thread - Its comments, oldest first.
 * @returns Their user ids.
 * @throws {never} Never.
 */
export function annotationParticipants(thread: readonly ThreadComment[]): string[] {
  // An author with no user id (a write made before the user was known) is nobody to tell.
  return [...new Set(thread.flatMap((comment) => [comment.authorId, ...mentionedUserIds(comment.body)]))].filter(isUserId);
}

/**
 * Whom a write tells, and of what.
 * @param write - The write.
 * @returns The people it mentions and the people its reply concerns.
 * @throws {never} Never.
 */
export function noticeRecipients(write: AnnotationWrite): { mentions: string[]; replies: string[] } {
  if (write.action === 'post') return { mentions: mentionedUserIds(write.body), replies: [] };
  if (write.action === 'edit') return { mentions: newlyMentioned(write.before, write.body), replies: [] };
  return { mentions: mentionedUserIds(write.body), replies: annotationParticipants(write.thread) };
}
