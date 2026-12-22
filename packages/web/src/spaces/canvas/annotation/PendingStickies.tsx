// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The new stickies sent and not yet written (inner#2291 design 7.1): a pin where each was placed, which opens onto its
 * words, and on Retry and Discard when it failed. They are not canvas nodes yet, so nothing selects or moves them.
 */

import * as React from 'react';
import { ViewportPortal } from '@xyflow/react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { AnnotationSendEntry } from '@web/features/annotation-send/AnnotationSendEntries';
import { cn } from '@web/lib/utils';
import { AnnotationPin } from '@web/spaces/canvas/annotation/AnnotationPin';
import { NOTE_MENTION_CLASS } from '@web/spaces/canvas/annotation/caps';
import { PIN_SCREEN_SIZE } from '@web/spaces/canvas/annotation/pin-geometry';
import { useEscapeInSpace } from '@web/spaces/canvas/use-escape-in-space';
import { VIEWPORT_TOP_Z } from '@web/spaces/canvas/viewport-layers';
import { useQueuedAnnotations } from '@web/stores/annotation-send-queue';
import { useCurrentUserStore } from '@web/stores/current-user';

/** Between a pin and the sticky beside it, as a written one's (`AnnotationPanelContainer`). */
const STICKY_STYLE: React.CSSProperties = { left: PIN_SCREEN_SIZE + 8, bottom: 0, transform: `translateY(calc(100% - ${PIN_SCREEN_SIZE}px))` };

interface PendingStickiesProps {
  /** The send-queue group this canvas's new stickies wait in. */
  group: string;
  /** The canvas zoom, which pins and stickies keep their screen size against. */
  zoom: number;
  /** The one whose sticky is open. */
  openId: string | null;
  onOpen: (id: string | null) => void;
}

/**
 * Draw the new stickies on their way.
 * @param props - Where they wait and which is open.
 * @param props.group - The send-queue group.
 * @param props.zoom - The canvas zoom.
 * @param props.openId - The one whose sticky is open.
 * @param props.onOpen - Opens one, or none.
 * @returns The pins and the open sticky, or nothing while none wait.
 */
export const PendingStickies = React.memo(function PendingStickies({ group, zoom, openId, onOpen }: PendingStickiesProps): React.JSX.Element | null {
  const entries = useQueuedAnnotations(group);
  const me = useCurrentUserStore((s) => s.user);
  const name = me?.name ?? '';
  const lead = React.useCallback(() => <span dir='auto' className='truncate font-medium'>{name}</span>, [name]);
  const close = React.useCallback((): void => onOpen(null), [onOpen]);
  useEscapeInSpace(entries.some((entry) => entry.id === openId), close);
  if (entries.length === 0) return null;
  return (
    <ViewportPortal>
      {entries.map((entry) => {
        if (entry.write.type !== 'annotation:sticky:create') return null;
        const { x, y } = entry.write.payload.position;
        const open = entry.id === openId;
        return (
          // Takes the pointer the viewport does not, and keeps its size at any zoom, as the box it was written in did.
          <div
            key={entry.id}
            className='nopan pointer-events-auto absolute inset-s-0 top-0'
            style={{ transform: `translate(${x}px, ${y}px) scale(${1 / zoom})`, transformOrigin: 'top left', zIndex: VIEWPORT_TOP_Z + (open ? 1 : 0) }}
          >
            <div className='absolute bottom-0 inset-s-0'>
              <AnnotationPin
                authorName={name}
                avatarUrl={me?.personalStudio?.avatarUrl ?? null}
                replyCount={0}
                zoom={1}
                selected={open}
                sending={entry.status}
                onToggle={() => onOpen(open ? null : entry.id)}
              />
              {open ? (
                <DirectionRegion
                  dir='interface'
                  data-testid='annotation-pending-sticky'
                  className={cn('absolute w-[200px] rounded-chrome border border-note-border bg-note px-2 py-1.5 text-note-foreground shadow-md', NOTE_MENTION_CLASS)}
                  style={STICKY_STYLE}
                >
                  <AnnotationSendEntry entry={entry} lead={lead} statusAtEnd statusClassName='text-note-foreground-muted' textClassName='text-xs' />
                </DirectionRegion>
              ) : null}
            </div>
          </div>
        );
      })}
    </ViewportPortal>
  );
});
