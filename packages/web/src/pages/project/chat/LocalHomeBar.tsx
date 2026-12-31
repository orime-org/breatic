// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { ChevronDown, Folder, FolderInput, FolderOpen, Laptop } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { LocalAgentsDialog } from '@web/features/local-agents/LocalAgentsDialog';
import { getLocalAgents, useProjectFolder } from '@web/features/local-agents/local-agents-query';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import type { LocalHome } from '@web/pages/project/chat/local-home';
import { chooseProjectFolder } from '@web/pages/project/chat/choose-project-folder';
import { chatLive } from '@web/stores/chat-live';
import { conversationRuntime } from '@web/stores/conversation-runtime';

/**
 * The line over a local Agent's messages (inner#2487, design 5): the computer
 * it runs on and the Project's folder there. The program is by the send button.
 * @param root0 - The component props.
 * @param root0.home - Where it runs.
 * @returns The line.
 */
export function LocalHomeBar({ home }: { home: LocalHome }): React.JSX.Element {
  const t = useTranslation();
  return (
    <div data-testid='local-home' className='flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-xs'>
      <Laptop className='size-3.5 shrink-0' aria-hidden='true' />
      <span className='max-w-[40%] shrink-0 truncate' dir='auto'>{home.here ? t('chat.local.thisComputer') : home.computerName}</span>
      {home.online === false ? <span className='shrink-0 text-muted-foreground'>{t('chat.local.away')}</span> : null}
      {home.here ? <FolderMenu home={home} /> : null}
    </div>
  );
}

/**
 * The program that runs it, in the model picker's place: on its own computer
 * it opens the settings, where another is chosen.
 * @param root0 - The component props.
 * @param root0.home - Where the Agent runs.
 * @returns The button, or null elsewhere, where the program is not known.
 */
export function LocalProgram({ home: { program } }: { home: LocalHome }): React.JSX.Element | null {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  if (program === undefined) return null;
  return (
    <>
      <Button
        type='button'
        variant='chrome-ghost'
        size={null}
        data-testid='local-program'
        icon={<ChevronDown className='order-last h-3 w-3 shrink-0' />}
        className='h-[var(--btn-inline)] min-w-0 max-w-[11rem] shrink gap-1 bg-transparent px-1.5 text-xs'
        onClick={() => setOpen(true)}
      >
        <span dir='auto' className='truncate'>{program?.name ?? t('chat.local.chooseProgram')}</span>
      </Button>
      {open ? <LocalAgentsDialog open onOpenChange={setOpen} /> : null}
    </>
  );
}

/**
 * The Project's folder on this computer: open it, or take another.
 * @param root0 - The component props.
 * @param root0.home - Where the Agent runs.
 * @returns The menu.
 */
function FolderMenu({ home: { project } }: { home: LocalHome }): React.JSX.Element {
  const t = useTranslation();
  const folder = useProjectFolder(project).data;
  const name = folder?.path.split(/[/\\]/).pop();
  /** Show the folder in the system's file manager. */
  const open = async (): Promise<void> => {
    if (!(await getLocalAgents()!.openFolder(project).catch(() => false))) toast.error(t('chat.local.folderMissing'));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type='button' variant='chrome-ghost' size={null} data-testid='local-folder' className='ms-auto flex h-6 min-w-0 shrink items-center gap-1 rounded-chrome px-1.5 text-xs'>
          <Folder className='size-3.5 shrink-0' />
          <span className='truncate' dir='auto'>{name ?? t('chat.local.folder')}</span>
          <ChevronDown className='size-3 shrink-0' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className='max-w-80'>
        {folder === undefined ? null : (
          <DropdownMenuLabel className='font-normal'>
            <bdi dir='ltr' className='[overflow-wrap:anywhere]'>{folder.shown}</bdi>
          </DropdownMenuLabel>
        )}
        <DropdownMenuItem onSelect={() => void open()}>
          <FolderOpen />
          {t('chat.local.openFolder')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void chooseProjectFolder(project)}>
          <FolderInput />
          {t('chat.local.changeFolder')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Over the box in a client on another computer than the Agent's: where it
 * runs, and the way to move it here.
 * @param root0 - The component props.
 * @param root0.home - Where it runs.
 * @returns The note, or null where nothing can be moved.
 */
export function LocalElsewhere({ home }: { home: LocalHome }): React.JSX.Element | null {
  const t = useTranslation();
  const [moving, setMoving] = React.useState(false);
  const { elsewhereFrom, conversationId, project, computerName } = home;
  if (elsewhereFrom === undefined) return null;
  /** Move it here, and say what came of it. */
  const move = async (): Promise<void> => {
    setMoving(true);
    if (await conversationRuntime.moveToComputer(project.projectId, conversationId, elsewhereFrom)) {
      void chatLive.sync(conversationId);
      toast.success(t('chat.local.moved'));
    }
    setMoving(false);
  };
  return (
    <div data-testid='local-elsewhere' className='mx-[var(--space-5)] mt-2 flex flex-wrap items-center justify-between gap-2 rounded-overlay border border-border bg-popover px-3 py-2 text-xs'>
      <span className='min-w-0'>{withNames(t, 'chat.local.elsewhere', { name: computerName })}</span>
      <Button type='button' variant='outline' size='sm' loading={moving} onClick={() => void move()}>
        {t('chat.local.moveHere')}
      </Button>
    </div>
  );
}
