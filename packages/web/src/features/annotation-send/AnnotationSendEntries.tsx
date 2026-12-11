// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The notes a box has sent and collab has not written yet (inner#2291 design 7.1, demo
 * `2026-12-10-2291-annotation-sending`): at the end of their list or thread, faded and marked sending; failed ones
 * marked so, with Retry and Discard. Everything the send queue serves draws them here, in its own surface's look.
 */

import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { MentionText } from '@web/features/annotation-mentions/mention-names';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import {
  discardAnnotation,
  retryAnnotation,
  useQueuedAnnotations,
  type QueuedAnnotation,
} from '@web/stores/annotation-send-queue';

/** How a sent note looks on its surface. */
interface SentLook {
  /** What leads each entry where a written one shows its author or its number. */
  lead?: (entry: QueuedAnnotation) => React.ReactNode;
  /** What stands beside each entry in its own column, where a written one shows its author's face. */
  aside?: React.ReactNode;
  /** Each entry's box, in the surface's look. */
  className?: string;
  /** The words' look. */
  textClassName?: string;
  /** Whether the status stands at the row's far edge, where a sticky shows its time. */
  statusAtEnd?: boolean;
  /** What the words scroll in, the status and the buttons staying in sight. */
  scroller?: (words: React.ReactNode) => React.ReactNode;
  /** Readies the entry's request to be sent again. */
  beforeRetry?: () => void;
}

interface AnnotationSendEntryProps extends SentLook {
  entry: QueuedAnnotation;
}

/**
 * One sending or failed note.
 * @param props - The note and the surface's look.
 * @returns The entry.
 */
export function AnnotationSendEntry(props: AnnotationSendEntryProps): React.JSX.Element {
  const { entry, lead, aside, className, textClassName, statusAtEnd = false, scroller, beforeRetry } = props;
  const t = useTranslation();
  const words = (
    <div className={cn('mt-0.5 whitespace-pre-wrap break-words', entry.status === 'sending' && 'opacity-60', textClassName)}>
      <MentionText text={entry.text} />
    </div>
  );
  return (
    <div data-testid='annotation-send-entry' data-status={entry.status} className={cn(aside !== undefined && 'flex gap-2', className)}>
      {aside}
      <div className='min-w-0 flex-1'>
        <div className={cn('flex items-center gap-1.5 text-2xs', statusAtEnd && 'min-h-6')}>
          {lead?.(entry)}
          <span className={cn(entry.status === 'failed' ? 'text-status-error-foreground' : 'text-muted-foreground', statusAtEnd && 'ml-auto shrink-0')}>
            {t(entry.status === 'failed' ? 'annotationSend.failed' : 'annotationSend.sending')}
          </span>
        </div>
        {scroller === undefined ? words : scroller(words)}
        {entry.status === 'failed' ? (
          <div className='mt-1 flex gap-1'>
            <Button variant='outline' size='compact' className='text-2xs' data-testid='annotation-send-retry' onClick={() => { beforeRetry?.(); retryAnnotation(entry.id); }}>
              {t('annotationSend.retry')}
            </Button>
            <Button variant='outline' size='compact' className='text-2xs' data-testid='annotation-send-discard' onClick={() => discardAnnotation(entry.id)}>
              {t('annotationSend.discard')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface AnnotationSendEntriesProps extends SentLook {
  /** The list or thread: `annotationSendGroup`. */
  group: string;
}

/**
 * The group's sending and failed notes.
 * @param props - The group and the surface's look.
 * @returns The entries, or nothing while none wait.
 */
export const AnnotationSendEntries = React.memo(function AnnotationSendEntries({ group, ...look }: AnnotationSendEntriesProps): React.JSX.Element | null {
  const entries = useQueuedAnnotations(group);
  if (entries.length === 0) return null;
  return <>{entries.map((entry) => <AnnotationSendEntry key={entry.id} entry={entry} {...look} />)}</>;
});
