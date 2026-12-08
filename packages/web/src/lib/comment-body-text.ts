// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { mentionPlainText, mentionTextFromBody } from '@breatic/shared';

/**
 * Reads a comment body down to the text in it.
 *
 * A body is a BlockNote document; ours writes one paragraph, a peer on a build
 * with a richer composer can write more, and the card shows what it can read.
 * A mention (inner#2342) reads as "@name".
 * @param body - The comment's body.
 * @returns Its text, blocks separated by newlines.
 * @throws {never} Never.
 */
export function commentBodyText(body: unknown): string {
  return mentionPlainText(mentionTextFromBody(body)).split('\n').filter((line) => line.length > 0).join('\n');
}

/**
 * A thread's summary: the text of its first comment that is not deleted, as its marker, tooltip and list item show it.
 * @param thread - The thread.
 * @param thread.comments - Its comments, oldest first.
 * @returns The text, empty when every comment is deleted.
 * @throws {never} Never.
 */
export function threadSummary(thread: { comments: readonly { deletedAt?: unknown; body: unknown }[] }): string {
  const first = thread.comments.find((comment) => comment.deletedAt === undefined);
  return first === undefined ? '' : commentBodyText(first.body);
}
