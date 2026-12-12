// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Volume2, VolumeX } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { Slider } from '@web/components/ui/slider';

/** What the volume control shows and how it changes the volume. */
export interface MediaVolumeControlProps {
  /** Volume, 0..1. */
  volume: number;
  muted: boolean;
  disabled: boolean;
  /** Set the volume, 0..1. */
  onVolume: (volume: number) => void;
  /** The trigger button's look: the player bar draws its own, a toolbar passes a variant. */
  variant?: React.ComponentProps<typeof Button>['variant'];
  size?: React.ComponentProps<typeof Button>['size'];
  className?: string;
}

/**
 * The volume button of a player: it opens a popover holding the volume slider.
 * @param props - The volume, whether it is muted and how to set it.
 * @returns The control.
 */
export function MediaVolumeControl(props: MediaVolumeControlProps): React.JSX.Element {
  const pct = Math.round((props.muted ? 0 : props.volume) * 100);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type='button'
          variant={props.variant ?? null}
          size={props.size ?? null}
          disabled={props.disabled}
          aria-label={props.muted ? 'Unmute' : 'Mute'}
          data-testid='volume-button'
          className={props.className}
        >
          {props.muted ? <VolumeX className='h-4 w-4' /> : <Volume2 className='h-4 w-4' />}
        </Button>
      </PopoverTrigger>
      <PopoverContent side='top' className='nodrag flex w-auto min-w-0 flex-col items-center gap-2 p-2'>
        <span data-testid='volume-pct' className='w-6 text-center text-2xs tabular-nums text-muted-foreground'>
          {pct}
        </span>
        <Slider
          orientation='vertical'
          data-testid='volume'
          aria-label='Volume'
          min={0}
          max={100}
          step={1}
          value={[pct]}
          onValueChange={([v]) => props.onVolume(v / 100)}
          className='nokey h-24 text-foreground'
        />
      </PopoverContent>
    </Popover>
  );
}
