// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { DesktopAgentProgram } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { GetClientCard } from '@web/features/local-agents/GetClientCard';
import { getLocalAgents, useChosenProgram, useLocalPrograms } from '@web/features/local-agents/local-agents-query';
import { ProgramRow } from '@web/features/local-agents/ProgramRow';
import { useTranslation } from '@web/i18n/use-translation';
import { includesIgnoringCase } from '@web/lib/text-case';
import { cn } from '@web/lib/utils';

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
  const inClient = getLocalAgents() !== null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The programs fill it: it pins its own height and scrolls inside, so searching does not resize it. */}
      <DialogContent
        className={cn('max-w-[560px]', inClient && 'h-[min(40rem,85vh)]')}
        {...(inClient ? {} : { 'aria-describedby': undefined })}
        data-testid='local-agents-dialog'
      >
        <DialogHeader className='shrink-0'>
          <DialogTitle>{t('localAgents.heading')}</DialogTitle>
          {inClient ? <DialogDescription>{t('localAgents.intro')}</DialogDescription> : null}
        </DialogHeader>
        {inClient ? (
          <ScrollArea className='min-h-0 flex-1'>
            <DialogBody>
              <Programs />
            </DialogBody>
          </ScrollArea>
        ) : (
          <DialogBody>
            <GetClientCard />
          </DialogBody>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The programs, once the client has said which there are and which is chosen.
 * @returns The list.
 */
function Programs(): React.JSX.Element {
  const t = useTranslation();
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
  return <ProgramList programs={programs.data} chosen={chosen.data?.id} />;
}

/**
 * The chosen program, the main ones, and the others searchable. The one chosen
 * as the settings opened stays first until they are opened again, so choosing
 * another moves nothing under the pointer.
 * @param root0 - The component props.
 * @param root0.programs - The programs.
 * @param root0.chosen - The id of the one local Agents run with, if any.
 * @returns The list.
 */
function ProgramList({ programs, chosen }: { programs: DesktopAgentProgram[]; chosen: string | undefined }): React.JSX.Element {
  const t = useTranslation();
  const [query, setQuery] = React.useState('');
  const [top] = React.useState(() => [...new Set([...(chosen === undefined ? [] : [chosen]), ...MAIN])]);
  const main = top.flatMap((id) => programs.filter((one) => one.id === id));
  const others = programs.filter((one) => !top.includes(one.id));
  const found = others.filter((one) => includesIgnoringCase(one.name, query.trim()));
  return (
    <div className='flex flex-col'>
      <div className='flex flex-col gap-2'>
        {main.map((one) => (
          <ProgramRow key={one.id} program={one} chosen={chosen === one.id} first={chosen === undefined} />
        ))}
      </div>
      {others.length === 0 ? null : (
        <>
          <div className='mb-2 mt-5 flex items-center justify-between gap-3'>
            <span className='flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm font-medium'>
              {t('localAgents.others')}
              <span className='text-xs font-normal text-muted-foreground'>{t('localAgents.untried')}</span>
            </span>
            <Input className='h-8 w-52 shrink-0' autoComplete='off' value={query} placeholder={t('localAgents.search')} onChange={(event) => setQuery(event.target.value)} />
          </div>
          <div className='flex flex-col gap-2'>
            {found.map((one) => (
              <ProgramRow key={one.id} program={one} chosen={chosen === one.id} first={chosen === undefined} />
            ))}
            {found.length === 0 ? <p className='py-4 text-center text-sm text-muted-foreground'>{t('localAgents.noMatch')}</p> : null}
          </div>
        </>
      )}
    </div>
  );
}
