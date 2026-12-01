// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { ThreadData } from '@blocknote/core/comments';
import type { YjsThreadStore } from '@blocknote/core/yjs';
import type { ProjectRole } from '@breatic/shared';
import { useTranslation } from '@web/i18n/use-translation';
import { ThreadStoreCard } from '@web/spaces/document/ThreadStoreCard';
import { formatMotionTime } from '@web/spaces/web-animation/motion-parts';

/** The open thread's card. */
interface MotionThreadCardProps {
  thread: ThreadData;
  timeSeconds: number;
  store: YjsThreadStore;
  myRole: ProjectRole;
  viewerId: string | undefined;
  /** Whether this connection may write annotations now. */
  canWrite: boolean;
  /** What has been written in its reply box and not sent, kept outside the card so it outlives the card. */
  draft: string;
  onDraft: (threadId: string, body: string) => void;
}

/**
 * One annotation thread open over the frame (#1490 design §7.1, §10.1): the thread store card, with the time it is at
 * where a Document card quotes its words.
 * @param props - The thread and the store it writes through.
 * @param props.thread - The thread.
 * @param props.timeSeconds - Its time in the result.
 * @param props.store - The Space's thread store.
 * @param props.myRole - The user's role.
 * @param props.viewerId - The user's id.
 * @param props.canWrite - Whether annotations may be written now.
 * @param props.draft - Its unsent reply.
 * @param props.onDraft - Keeps its unsent reply.
 * @returns The card.
 * @throws {never} Never.
 */
export function MotionThreadCard({ thread, timeSeconds, store, myRole, viewerId, canWrite, draft, onDraft }: MotionThreadCardProps): React.JSX.Element {
  const t = useTranslation();
  return <div data-testid='motion-thread-card' className='w-72'>
    <ThreadStoreCard thread={thread} quote={formatMotionTime(timeSeconds)} store={store} myRole={myRole} viewerId={viewerId} canWrite={canWrite}
      draft={draft} onDraft={onDraft} failedMessage={t('spaces.webAnimation.annotationFailed')} />
  </div>;
}
