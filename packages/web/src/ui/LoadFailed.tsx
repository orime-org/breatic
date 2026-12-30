// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';

/**
 * That a block of a page could not be read, with a button that reads it again.
 * @param props - The block.
 * @param props.message - What could not be read.
 * @param props.onRetry - Reads again.
 * @param props.framed - Whether it draws a frame of its own, for a place that has none around it.
 * @param props.testId - What a test reaches it by.
 * @returns The block.
 */
export function LoadFailed({ message, onRetry, framed = false, testId }: { message: string; onRetry: () => void; framed?: boolean; testId?: string }): React.JSX.Element {
  const t = useTranslation();
  return (
    <div role='alert' data-testid={testId} className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-3 text-sm text-muted-foreground', framed && 'rounded-content-md border border-border p-4')}>
      {message}
      <Button variant='outline' className='text-foreground' onClick={onRetry}>{t('pageLoadError.retry')}</Button>
    </div>
  );
}
