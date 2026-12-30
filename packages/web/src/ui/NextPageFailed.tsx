// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';

/**
 * The end of a list whose next page did not arrive, with a button that asks for it again.
 * @param props - The end.
 * @param props.onRetry - Asks for the page again.
 * @param props.testId - What a test reaches it by.
 * @returns The line.
 */
export function NextPageFailed({ onRetry, testId }: { onRetry: () => void; testId: string }): React.JSX.Element {
  const t = useTranslation();
  return (
    <span role='status' data-testid={testId} className='flex flex-wrap items-center justify-center gap-x-3 gap-y-1'>
      {t('common.nextPageError')}
      <Button size='compact' variant='outline' className='text-foreground' onClick={onRetry}>{t('pageLoadError.retry')}</Button>
    </span>
  );
}
