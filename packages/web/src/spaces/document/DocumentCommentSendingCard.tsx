// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { AnnotationSendEntry } from '@web/features/annotation-send/AnnotationSendEntries';
import { CARD_SURFACE, CommentQuote, MediaCommentQuote, useSentAsMe } from '@web/spaces/document/DocumentCommentCard';
import type { MediaQuote } from '@web/spaces/document/document-comment-media';
import type { QueuedAnnotation } from '@web/stores/annotation-send-queue';

interface DocumentCommentSendingCardProps {
  entry: QueuedAnnotation;
  /** What it is about, as a written card quotes it: words, a time. */
  quote: string;
  /** The media it is on, quoted in place of words. */
  media?: MediaQuote | null;
  /** Readies its request to be sent again. */
  beforeRetry?: () => void;
}

/**
 * A new comment sent and not yet written (inner#2291 design 7.1), in the look of the card it becomes.
 * @param props - The comment and what it is about.
 * @param props.entry - The comment, as the send queue holds it.
 * @param props.quote - What it is about.
 * @param props.media - The media it is on.
 * @param props.beforeRetry - Readies its request to be sent again.
 * @returns The card.
 */
export const DocumentCommentSendingCard = React.memo(function DocumentCommentSendingCard({ entry, quote, media = null, beforeRetry }: DocumentCommentSendingCardProps): React.JSX.Element {
  const me = useSentAsMe();
  return (
    <article data-testid='doc-comment-sending-card' data-status={entry.status} className={CARD_SURFACE}>
      {media === null ? <CommentQuote words={quote} testId='doc-comment-card-quote' /> : <MediaCommentQuote media={media} testId='doc-comment-card-quote' />}
      <AnnotationSendEntry entry={entry} {...me} textClassName='text-sm' beforeRetry={beforeRetry} />
    </article>
  );
});
