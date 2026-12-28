// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';

/**
 * That a block of a page could not be read, with a button that reads it again.
 * @param props - The block.
 * @param props.message - What could not be read.
 * @param props.retrying - Whether a read is on its way.
 * @param props.onRetry - Reads again.
 * @param props.testId - What a test reaches it by.
 * @returns The block.
 */
export function LoadFailed({ message, retrying, onRetry, testId }: { message: string; retrying: boolean; onRetry: () => void; testId?: string }): React.JSX.Element {
  const t = useTranslation();
  return (
    <div role='alert' data-testid={testId} className='flex items-center justify-between gap-4 rounded-content-md border border-border p-4 text-sm text-muted-foreground'>
      {message}
      <Button variant='outline' loading={retrying} onClick={onRetry}>{t('pageLoadError.retry')}</Button>
    </div>
  );
}
