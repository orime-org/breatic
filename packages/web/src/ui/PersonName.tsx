// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { StudioAvatar } from '@web/ui/StudioAvatar';

/**
 * A name in a narrow column: cut at its own end, whole under the pointer.
 * It goes in a flex row, which keeps it on the side its neighbours stand on.
 * @param props - The name.
 * @param props.name - The name.
 * @returns The name.
 */
export function CutName({ name }: { name: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild><span dir='auto' className='truncate'>{name}</span></TooltipTrigger>
      <TooltipContent dir='auto' className='max-w-sm break-words'>{name}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A person in a table's cell: their picture and their name.
 * @param props - The person.
 * @param props.name - Their name, or null when it is gone.
 * @param props.avatarUrl - Their picture, or null for their initial.
 * @param props.children - What stands after the name, such as a badge.
 * @returns The cell's content.
 */
export function PersonName({ name, avatarUrl, children }: { name: string | null; avatarUrl: string | null; children?: React.ReactNode }): React.JSX.Element {
  return (
    <span className='flex min-w-0 items-center gap-2'>
      <StudioAvatar name={name ?? '—'} type='personal' avatarUrl={avatarUrl} size='xs' />
      <CutName name={name ?? '—'} />
      {children}
    </span>
  );
}
