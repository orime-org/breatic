// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Download, Laptop } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { useDesktopDownloadUrl } from '@web/features/local-agents/local-agents-query';
import { useTranslation } from '@web/i18n/use-translation';

/**
 * What a browser shows where the client would show local Agents: they need the
 * client, and where to get it, or that it is coming (inner#2487).
 * @returns The card.
 */
export function GetClientCard(): React.JSX.Element {
  const t = useTranslation();
  const downloadUrl = useDesktopDownloadUrl();
  return (
    <div data-testid='local-get-client' className='flex flex-col items-start gap-2 rounded-chrome border border-border px-3 py-2 text-sm'>
      <span className='flex items-center gap-2 font-medium'>
        <Laptop className='size-4' />
        {t('localAgents.getClient.title')}
      </span>
      <p className='text-xs text-muted-foreground'>{t('localAgents.getClient.body')}</p>
      {downloadUrl === null ? (
        <Button size='sm' disabled>{t('localAgents.getClient.comingSoon')}</Button>
      ) : (
        <Button asChild size='sm' className='gap-1.5'>
          <a href={downloadUrl} target='_blank' rel='noopener noreferrer'>
            <Download className='size-3.5' />
            {t('localAgents.getClient.action')}
          </a>
        </Button>
      )}
    </div>
  );
}
