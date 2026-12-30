// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

/**
 * One block of a studio tab: a frame with a title, a short note beside it and
 * its controls at the end of the line.
 * @param props - The block.
 * @param props.title - What it is.
 * @param props.note - A word on what its figures cover.
 * @param props.action - Its controls.
 * @param props.testId - What a test reaches it by.
 * @param props.children - Its content.
 * @returns The block.
 */
export function TabCard({ title, note, action, testId, children }: { title: string; note?: string; action?: React.ReactNode; testId?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section data-testid={testId} className='rounded-content-md border border-border p-4'>
      <div className='mb-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2'>
        <h3 className='text-sm font-semibold'>{title}</h3>
        {note === undefined ? null : <span className='text-xs text-muted-foreground'>{note}</span>}
        {action === undefined ? null : <div className='ms-auto flex items-center gap-2'>{action}</div>}
      </div>
      {children}
    </section>
  );
}
