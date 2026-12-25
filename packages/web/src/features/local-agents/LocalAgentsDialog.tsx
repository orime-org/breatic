// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { GetClientCard } from '@web/features/local-agents/GetClientCard';
import { getLocalAgents, useChosenProgram, useLocalPrograms } from '@web/features/local-agents/local-agents-query';
import { ProgramRow } from '@web/features/local-agents/ProgramRow';
import { useTranslation } from '@web/i18n/use-translation';
import { includesIgnoringCase } from '@web/lib/text-case';

/** The programs listed first, ahead of everything else that speaks the open protocol. */
const MAIN: readonly string[] = ['claude', 'codex', 'opencode'];

interface LocalAgentsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The local Agents settings (inner#2487, design 5): which of the programs on
 * this computer runs the local Agents here, with installing and signing in to
 * each. A browser is offered the client instead.
 * @param root0 - The component props.
 * @param root0.open - Whether it is open.
 * @param root0.onOpenChange - Called to open or close it.
 * @returns The dialog.
 */
export function LocalAgentsDialog({ open, onOpenChange }: LocalAgentsDialogProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-[560px]' aria-describedby={undefined} data-testid='local-agents-dialog'>
        <DialogHeader>
          <DialogTitle>{t('localAgents.heading')}</DialogTitle>
        </DialogHeader>
        <ScrollArea viewportClassName='max-h-[calc(100dvh-200px)]'>
          <DialogBody>{getLocalAgents() === null ? <GetClientCard /> : <Programs />}</DialogBody>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The programs, the main ones first and the others searchable.
 * @returns The list.
 */
function Programs(): React.JSX.Element {
  const t = useTranslation();
  const [query, setQuery] = React.useState('');
  const programs = useLocalPrograms();
  const chosen = useChosenProgram();
  if (programs.isError) {
    return (
      <div className='flex items-center justify-between rounded-content-sm border border-border px-4 py-3 text-sm'>
        <span className='text-status-error'>{t('localAgents.loadFailed')}</span>
        <Button type='button' variant='outline' size='sm' onClick={() => void programs.refetch()}>
          {t('localAgents.retry')}
        </Button>
      </div>
    );
  }
  if (programs.data === undefined || chosen.data === undefined) return <Skeleton className='h-48 rounded-content-sm' />;
  const main = MAIN.flatMap((id) => programs.data.filter((one) => one.id === id));
  const others = programs.data.filter((one) => !MAIN.includes(one.id));
  const found = others.filter((one) => includesIgnoringCase(one.name, query.trim()));
  return (
    <div className='flex flex-col'>
      <p className='mb-3 text-sm text-muted-foreground'>{t('localAgents.intro')}</p>
      <div className='flex flex-col gap-2'>
        {main.map((one) => (
          <ProgramRow key={one.id} program={one} chosen={chosen.data?.id === one.id} />
        ))}
      </div>
      {others.length === 0 ? null : (
        <>
          <div className='mb-2 mt-5 flex items-center justify-between gap-3'>
            <span className='text-sm font-medium'>{t('localAgents.others')}</span>
            <Input className='h-8 w-52' autoComplete='off' value={query} placeholder={t('localAgents.search')} onChange={(event) => setQuery(event.target.value)} />
          </div>
          <div className='flex flex-col gap-2'>
            {found.map((one) => (
              <ProgramRow key={one.id} program={one} chosen={chosen.data?.id === one.id} />
            ))}
            {found.length === 0 ? <p className='py-4 text-center text-sm text-muted-foreground'>{t('localAgents.noMatch')}</p> : null}
          </div>
        </>
      )}
    </div>
  );
}
