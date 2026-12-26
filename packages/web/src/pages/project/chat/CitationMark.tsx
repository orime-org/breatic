// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@web/components/ui/hover-card';

import { cn } from '@web/lib/utils';
import type { ChatSource } from '@web/pages/project/chat/types';

/**
 * The ring a number is drawn in.
 *
 * A marker in a sentence and a line in the list at the foot are the same
 * thing seen twice, so they are drawn from one string rather than two that
 * happen to match today. One size whatever number it carries: in the box the
 * rings stand in a column and the titles are read off their right edge, and
 * a ring that grew with its number pushed that edge along with it.
 */
export const CITATION_RING =
  'inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-border text-2xs leading-none text-muted-foreground';

interface CitationMarkProps {
  /** The page this stands for. */
  source: ChatSource;
  /** The number the reply cited it by. */
  index: number;
}

/**
 * A marker where a claim is written, standing for the page it came from.
 *
 * A ring with the number in it and nothing else. Drawing the site's own icon
 * would mean fetching it from that site, and that fetch hands the user's
 * address to whoever the reply happened to cite; a number owes nobody a
 * request. The card on hover is where the title goes -- a number alone does
 * not say enough to decide whether to follow it.
 * @param root0 - The component props.
 * @param root0.source - The page this stands for.
 * @param root0.index - The number the reply cited it by.
 * @returns The marker.
 */
export const CitationMark = React.memo(function CitationMark({
  source,
  index,
}: CitationMarkProps): React.JSX.Element {
  return (
    <HoverCard openDelay={100}>
      <HoverCardTrigger asChild>
        <a
          data-testid='citation-chip'
          href={source.url}
          target='_blank'
          rel='noreferrer noopener'
          className={cn(
            CITATION_RING,
            // A gap on either side, so the ring is set in the sentence rather
            // than pressed against the character before it and the full stop
            // after it. It is substituted into the text in place, and nothing
            // else puts space around it.
            'ms-[2px] me-px bg-card no-underline',
            'hover:border-muted-foreground hover:bg-accent hover:text-foreground',
            'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          )}
        >
          {index}
        </a>
      </HoverCardTrigger>
      {/* The gap is measured from the edge the user sees. Nothing wraps the
          marker, so the trigger's own edge is that edge. */}
      <HoverCardContent
        data-testid='source-hover-card'
        side='top'
        sideOffset={6}
        className='w-72 p-3'
      >
        <div className='flex flex-col gap-1'>
          <span className='text-2xs text-muted-foreground'><bdi>{source.publisher}</bdi></span>
          <span className='text-xs font-medium leading-snug'><bdi dir={source.title ? 'auto' : 'ltr'}>{source.title || source.url}</bdi></span>
          <span className='break-all text-2xs text-muted-foreground'><bdi dir='ltr'>{source.url}</bdi></span>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
});
