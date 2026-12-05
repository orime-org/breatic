// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { RotateCcw, Shuffle, Upload } from 'lucide-react';
import type * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Separator } from '@web/components/ui/separator';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';

/** The emoji an Agent's avatar can be picked from, in grid order. */
export const AGENT_EMOJIS = [
  '🎬', '🎞️', '🎥', '📽️', '🎭', '🎨', '🖌️', '✏️',
  '📝', '📖', '🎤', '🎧', '🎵', '🎹', '📷', '💡',
  '🌟', '🔥', '🌈', '🌙', '🌊', '🌸', '🍀', '🦊',
  '🐱', '🐼', '🦉', '🐙', '🤖', '👾', '🚀', '🧠',
] as const;

/**
 * An emoji from the grid other than the one shown now.
 * @param current - The emoji shown now, if any.
 * @returns Another emoji.
 */
export function randomEmoji(current: string | undefined): string {
  const others = AGENT_EMOJIS.filter((e) => e !== current);
  return others[Math.floor(Math.random() * others.length)] ?? AGENT_EMOJIS[0];
}

interface AvatarPickerProps {
  /** The emoji the avatar shows now, highlighted in the grid. */
  current: string | undefined;
  onEmoji: (emoji: string) => void;
  onRandom: () => void;
  onUpload: () => void;
  onReset: () => void;
}

/**
 * What a popover offers to change an Agent's avatar (inner#2250, design 3): an
 * emoji grid, a random one, an uploaded picture, or the default back.
 * @param root0 - The component props.
 * @param root0.current - The emoji shown now.
 * @param root0.onEmoji - Called with a picked emoji.
 * @param root0.onRandom - Called for a random emoji.
 * @param root0.onUpload - Called to pick a picture.
 * @param root0.onReset - Called to put the default avatar back.
 * @returns The picker body.
 */
export function AvatarPicker({ current, onEmoji, onRandom, onUpload, onReset }: AvatarPickerProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div data-testid='avatar-picker' className='flex flex-col gap-2 p-1'>
      <span className='px-1 text-xs font-medium text-muted-foreground'>{t('chat.agent.avatar.pickEmoji')}</span>
      <div className='grid grid-cols-8 gap-0.5'>
        {AGENT_EMOJIS.map((emoji) => (
          <Button
            key={emoji}
            variant='ghost'
            size={null}
            data-testid='avatar-emoji'
            data-emoji={emoji}
            onClick={() => onEmoji(emoji)}
            className={cn('size-[var(--btn-default)] text-lg', current === emoji && 'bg-accent-strong')}
          >
            {emoji}
          </Button>
        ))}
      </div>
      <Separator />
      <div className='flex flex-col'>
        <Button variant='ghost' size='menu-item' className='justify-start' data-testid='avatar-random' icon={<Shuffle className='size-4' />} onClick={onRandom}>
          {t('chat.agent.avatar.random')}
        </Button>
        <Button variant='ghost' size='menu-item' className='justify-start' data-testid='avatar-upload' icon={<Upload className='size-4' />} onClick={onUpload}>
          {t('chat.agent.avatar.upload')}
        </Button>
        <Button variant='ghost' size='menu-item' className='justify-start' data-testid='avatar-reset' icon={<RotateCcw className='size-4' />} onClick={onReset}>
          {t('chat.agent.avatar.reset')}
        </Button>
      </div>
    </div>
  );
}
