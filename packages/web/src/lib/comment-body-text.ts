// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reads a comment body down to the text in it.
 *
 * A body is a BlockNote document, so this walks whatever blocks it holds and
 * keeps the text runs. Ours writes one paragraph; a peer on a build with a
 * richer composer can write more, and the card shows what it can read.
 * @param body - The comment's body.
 * @returns Its text, blocks separated by newlines.
 * @throws {never} Never.
 */
export function commentBodyText(body: unknown): string {
  if (!Array.isArray(body)) return '';
  return body
    .map((block: unknown) => {
      const content = (block as { content?: unknown }).content;
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      return content
        .map((run: unknown) => {
          const { type, text, props } = run as { type?: unknown; text?: unknown; props?: { name?: unknown } };
          // A mention (inner#2342) reads as the name it was written with.
          if (type === 'mention') return typeof props?.name === 'string' ? `@${props.name}` : '';
          return typeof text === 'string' ? text : '';
        })
        .join('');
    })
    .filter((line) => line.length > 0)
    .join('\n');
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
