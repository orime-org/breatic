// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Cloud, Folder, Laptop } from 'lucide-react';
import type { DesktopProject } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Label } from '@web/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@web/components/ui/radio-group';
import { GetClientCard } from '@web/features/local-agents/GetClientCard';
import { getLocalAgents, useChosenProgram, useDesktopDownloadUrl, useProjectFolder, useThisComputer } from '@web/features/local-agents/local-agents-query';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { cn } from '@web/lib/utils';
import { chooseProjectFolder } from '@web/pages/project/chat/choose-project-folder';
import { useConversationRuntime } from '@web/stores/conversation-runtime';

/** Where an Agent can run, as the cards show it. */
const HOMES = [
  { home: 'online', icon: Cloud, titleKey: 'chat.agent.home.online', descKey: 'chat.agent.home.onlineDesc' },
  { home: 'local', icon: Laptop, titleKey: 'chat.agent.home.local', descKey: 'chat.agent.home.localDesc' },
] as const;

interface AgentHomePickerProps {
  local: boolean;
  project: DesktopProject;
  onChange: (local: boolean) => void;
  /** Open the local Agents settings, where the program is chosen. */
  onSettings: () => void;
}

/**
 * Where a new Agent runs (inner#2487, design 5): online, or on this computer.
 * Under a local one stand the program that will run it and the folder it works
 * in, or, in a browser, the way to the client; while the deployment has no
 * client to download, a browser greys the local one out.
 * @param root0 - The component props.
 * @param root0.local - Whether it runs on this computer.
 * @param root0.project - The Project, whose folder on this computer it works in.
 * @param root0.onChange - Called when the user picks the other.
 * @param root0.onSettings - Called to choose or change the program.
 * @returns The picker.
 */
export function AgentHomePicker({ local, project, onChange, onSettings }: AgentHomePickerProps): React.JSX.Element {
  const t = useTranslation();
  const program = useChosenProgram().data;
  const downloadUrl = useDesktopDownloadUrl();
  return (
    <div className='flex flex-col gap-2'>
      <Label>{t('chat.agent.home.label')}</Label>
      <RadioGroup value={local ? 'local' : 'online'} onValueChange={(next) => onChange(next === 'local')} className='grid grid-cols-2 gap-2'>
        {HOMES.map(({ home, icon: Icon, titleKey, descKey }) => {
          const coming = home === 'local' && downloadUrl === null && getLocalAgents() === null;
          return (
            <Label
              key={home}
              className={cn(
                'flex items-start gap-2 rounded-chrome border px-3 py-2 transition-colors',
                coming ? 'cursor-not-allowed' : 'cursor-pointer',
                (home === 'local') === local ? 'border-active-border' : cn('border-border', !coming && 'hover:bg-accent'),
              )}
            >
              <RadioGroupItem value={home} disabled={coming} data-testid={`home-${home}-radio`} className='mt-0.5' />
              <span data-testid={`home-${home}`} className='flex min-w-0 flex-col gap-0.5'>
                <span className={cn('flex items-center gap-1.5 text-sm font-medium', coming && 'opacity-50')}>
                  <Icon className='size-4' />
                  {t(titleKey)}
                </span>
                <span className='text-xs font-normal text-muted-foreground'>{t(coming ? 'localAgents.getClient.comingSoon' : descKey)}</span>
              </span>
            </Label>
          );
        })}
      </RadioGroup>
      {!local ? null : getLocalAgents() === null ? (
        <GetClientCard />
      ) : program === undefined ? null : (
        <div className='flex items-center justify-between gap-2 rounded-chrome border border-border px-3 py-2 text-sm'>
          <span className='min-w-0'>
            {program === null ? t('chat.agent.home.noProgram') : withNames(t, 'chat.agent.home.program', { name: program.name })}
          </span>
          <Button type='button' variant={program === null ? 'default' : 'outline'} size='sm' onClick={onSettings}>
            {program === null ? t('chat.agent.home.choose') : t('chat.agent.home.change')}
          </Button>
        </div>
      )}
      {local ? <FolderRow project={project} /> : null}
    </div>
  );
}

/**
 * The folder the new Agent works in. The user can pick another until local
 * Agents of the Project use it: from then on changing it is theirs too, so it
 * is done over their chat.
 * @param root0 - The component props.
 * @param root0.project - The Project.
 * @returns The row, or null in a browser.
 */
function FolderRow({ project }: { project: DesktopProject }): React.JSX.Element | null {
  const t = useTranslation();
  const folder = useProjectFolder(project).data;
  const computer = useThisComputer().data;
  const [picked, setPicked] = React.useState(false);
  // Of the Agents the rail has loaded; one further down leaves the button in place, which does no more than the chat's own.
  const shared = useConversationRuntime((s) => s.listByProject[project.projectId]?.some((one) => one.runsOn === 'local' && one.computerId === computer?.id) === true);
  if (folder === undefined) return null;
  const hint = folder.missing ? 'folderMissing' : !folder.made ? 'folderToMake' : shared ? 'folderShared' : 'folderUse';
  return (
    <div data-testid='home-folder' className='flex items-center justify-between gap-3 rounded-chrome border border-border px-3 py-2 text-sm'>
      <div className='flex min-w-0 flex-col gap-0.5'>
        <span className='flex min-w-0 items-start gap-1.5'>
          <Folder className='mt-px size-4 shrink-0' />
          <span className='shrink-0'>{t('chat.local.folder')}</span>
          <bdi dir='ltr' className='min-w-0 text-muted-foreground [overflow-wrap:anywhere]'>{folder.shown}</bdi>
        </span>
        <span className={cn('text-xs', folder.missing ? 'text-status-error' : 'text-muted-foreground')}>{t(`chat.agent.home.${hint}`)}</span>
      </div>
      {hint === 'folderShared' && !picked ? null : (
        <Button
          type='button'
          variant={folder.missing ? 'default' : 'outline'}
          size='sm'
          onClick={() => {
            setPicked(true);
            void chooseProjectFolder(project);
          }}
        >
          {folder.missing ? t('chat.local.remedy.local_folder_missing') : t('chat.agent.home.chooseFolder')}
        </Button>
      )}
    </div>
  );
}
