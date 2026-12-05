// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { cn } from '@web/lib/utils';

/** One note's tab on a seek bar or playback strip. */
export interface StripNoteTabProps {
  testId: string;
  /** Where its centre sits along the strip, as a CSS length. */
  left: string;
  /** What the tab is called. */
  label: string;
  /** What its tooltip shows. */
  tip: React.ReactNode;
  resolved: boolean;
  /** Whether its note is selected; leave out where a strip selects nothing. */
  selected?: boolean;
  /** Render the tooltip outside the strip, for a strip that clips what overflows it. */
  portal?: boolean;
  tipTestId?: string;
  onPick: () => void;
  onPointerDown?: (event: React.PointerEvent) => void;
}

/**
 * A note's tab at the top edge of a strip: a 6x10 mark in a 24px-wide hit area above the track, naming its note on
 * hover and picking it on a press. The Motion seek bar and the annotation dialog's playback strip share it.
 * @param props - The note and where it sits.
 * @returns The tab.
 */
export const StripNoteTab = React.memo(function StripNoteTab(props: StripNoteTabProps): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type='button'
          variant={null}
          size={null}
          data-testid={props.testId}
          aria-label={props.label}
          aria-pressed={props.selected}
          onPointerDown={props.onPointerDown}
          onClick={props.onPick}
          className='absolute top-0 flex h-3 w-6 -translate-x-1/2 justify-center'
          style={{ left: props.left }}
        >
          <span className={cn(
            'h-2.5 w-1.5 rounded-sm',
            props.resolved ? 'bg-muted-foreground' : 'bg-comment-outline',
            props.selected === true && 'outline outline-1 outline-offset-1 outline-active-border',
          )} />
        </Button>
      </TooltipTrigger>
      <TooltipContent portal={props.portal} data-testid={props.tipTestId} className='line-clamp-3 max-w-64'>{props.tip}</TooltipContent>
    </Tooltip>
  );
});
