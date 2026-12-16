// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Sending the notices an annotation write calls for (inner#2342). The write is already in the Space document when
 * this runs; a failed request leaves it there and says the notice was not sent.
 */
import * as React from 'react';
import { annotationNoticeExcerpt, type AnnotationTarget } from '@breatic/shared';

import { annotationNoticesApi } from '@web/data/api/annotation-notices';
import { spaceNameOf } from '@web/data/yjs/project-meta';
import { noticeRecipients, type AnnotationWrite } from '@web/features/annotation-mentions/notice-recipients';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';

/** The Space an annotation is written in. */
export interface AnnotationPlace {
  projectId: string;
  spaceId: string;
  spaceType: string;
  /** Its name when it was last read, for a write that lands once the project was left. */
  spaceName?: string;
}

const AnnotationPlaceContext = React.createContext<AnnotationPlace | null>(null);

/**
 * Tells every annotation write below it which Space it is in.
 * @param root0 - The props.
 * @param root0.place - The Space.
 * @param root0.children - What it wraps.
 * @returns The provider.
 */
export function AnnotationPlaceProvider({ place, children }: { place: AnnotationPlace; children: React.ReactNode }): React.JSX.Element {
  return <AnnotationPlaceContext.Provider value={place}>{children}</AnnotationPlaceContext.Provider>;
}

/**
 * The Space the annotations below are written in.
 * @returns It, or null outside a Space.
 */
export function useAnnotationPlace(): AnnotationPlace | null {
  return React.useContext(AnnotationPlaceContext);
}

/** Sends the notices for one write. */
export type NotifyAnnotationWrite = (write: AnnotationWrite, target: AnnotationTarget, text: string) => void;

/**
 * Send the notices one landed write calls for; a failed request says the notice was not sent.
 * @param place - The Space it was written in.
 * @param write - The write.
 * @param target - Where the annotation is.
 * @param text - What was written, for the excerpt.
 * @param failedMessage - What a failed request says.
 */
export function sendAnnotationNotices(place: AnnotationPlace, write: AnnotationWrite, target: AnnotationTarget, text: string, failedMessage: string): void {
  const { mentions, replies } = noticeRecipients(write);
  if (mentions.length === 0 && replies.length === 0) return;
  annotationNoticesApi
    .send(place.projectId, {
      mentions,
      replies,
      space: { id: place.spaceId, name: spaceNameOf(place.projectId, place.spaceId) || (place.spaceName ?? ''), type: place.spaceType },
      target,
      excerpt: annotationNoticeExcerpt(text),
    })
    .catch(() => {
      toast.warning(failedMessage);
    });
}

/**
 * The function that sends a write's notices; it does nothing outside a Space.
 * @returns The function.
 */
export function useAnnotationNotices(): NotifyAnnotationWrite {
  const place = React.useContext(AnnotationPlaceContext);
  const t = useTranslation();
  return React.useCallback<NotifyAnnotationWrite>(
    (write, target, text) => {
      if (place !== null) sendAnnotationNotices(place, write, target, text, t('annotation.mention.noticeFailed'));
    },
    [place, t],
  );
}
