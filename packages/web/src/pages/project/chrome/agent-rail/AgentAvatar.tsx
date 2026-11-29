// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Bot, Loader2 } from 'lucide-react';
import * as React from 'react';
import type { AgentAvatar as AgentAvatarValue, AgentAvatarColor } from '@breatic/shared';

import { Avatar } from '@web/components/ui/avatar';
import { cn } from '@web/lib/utils';

/** The avatar token steps an Agent's avatar comes in. */
export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

/** Splits a name into user-perceived characters, so a joined emoji stays whole. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The first character of a name, the way the default avatar shows it.
 * @param name - The Agent's name, or null while it has none.
 * @returns The character, or null when there is no name to take it from.
 */
function initialOf(name: string | null): string | null {
  const first = GRAPHEMES.segment((name ?? '').trim())[Symbol.iterator]().next();
  return first.done === true ? null : first.value.segment;
}

interface AgentAvatarProps {
  /** The picture, the emoji or the default. */
  avatar: AgentAvatarValue;
  /** The Agent's name; its first character is drawn on the default avatar. */
  name: string | null;
  /** The palette hue the default avatar is drawn on, stored with the Agent. */
  color: AgentAvatarColor;
  size: AgentAvatarSize;
  /** A picture is being uploaded; a spinner covers what is shown now. */
  uploading?: boolean;
}

/**
 * An Agent's avatar (inner#2250): the uploaded picture, else the chosen emoji,
 * else the default avatar on the Agent's own colour, carrying the first
 * character of its name or the generic Agent icon while it has none.
 * @param root0 - The component props.
 * @param root0.avatar - The picture, the emoji or the default.
 * @param root0.name - The Agent's name.
 * @param root0.color - The default avatar's hue.
 * @param root0.size - The avatar token step.
 * @param root0.uploading - Whether a picture is being uploaded.
 * @returns The avatar.
 */
function AgentAvatarInner({ avatar, name, color, size, uploading = false }: AgentAvatarProps): React.JSX.Element {
  const px = `var(--avatar-${size})`;
  const initial = avatar.kind === 'default' ? initialOf(name) : null;
  const kind = avatar.kind === 'default' ? (initial === null ? 'generic' : 'initial') : avatar.kind;
  return (
    <Avatar
      data-testid='agent-avatar'
      data-kind={kind}
      data-color={color}
      className={cn('items-center justify-center', avatar.kind === 'emoji' && 'bg-muted')}
      style={{
        width: px,
        height: px,
        ...(avatar.kind === 'default' && {
          background: `var(--color-palette-${color})`,
          color: 'var(--color-on-palette)',
        }),
      }}
    >
      {avatar.kind === 'image' ? (
        <img src={avatar.url} alt='' draggable={false} className='size-full object-cover' />
      ) : avatar.kind === 'emoji' ? (
        <span className='leading-none' style={{ fontSize: `calc(${px} * 0.55)` }}>{avatar.emoji}</span>
      ) : initial === null ? (
        <Bot data-testid='avatar-bot' style={{ width: `calc(${px} * 0.55)`, height: `calc(${px} * 0.55)` }} />
      ) : (
        <span className='font-medium leading-none' style={{ fontSize: `calc(${px} * 0.42)` }}>{initial}</span>
      )}
      {uploading ? (
        // Black over a picture reads the same in both themes, as the crop
        // dialog's dimming does.
        <span data-testid='avatar-uploading' className='absolute inset-0 flex items-center justify-center bg-black/40'>
          <Loader2 aria-hidden className='size-1/2 animate-spin text-white' />
        </span>
      ) : null}
    </Avatar>
  );
}

export const AgentAvatar = React.memo(AgentAvatarInner);
