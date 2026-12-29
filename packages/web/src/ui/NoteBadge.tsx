// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

import { Badge } from '@web/components/ui/badge';

/**
 * A quiet note after a name in a table, such as that the Project is archived.
 * It is no taller than the line it stands on.
 * @param props - The note.
 * @param props.children - Its words.
 * @returns The badge.
 */
export function NoteBadge({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <Badge variant='secondary' className='shrink-0 px-1.5 py-0 text-2xs font-normal text-muted-foreground'>{children}</Badge>;
}
