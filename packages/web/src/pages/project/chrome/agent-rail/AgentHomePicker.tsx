// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Cloud, Laptop } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { Label } from '@web/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@web/components/ui/radio-group';
import { GetClientCard } from '@web/features/local-agents/GetClientCard';
import { getLocalAgents, useChosenProgram } from '@web/features/local-agents/local-agents-query';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { cn } from '@web/lib/utils';

/** Where an Agent can run, as the cards show it. */
const HOMES = [
  { home: 'online', icon: Cloud, titleKey: 'chat.agent.home.online', descKey: 'chat.agent.home.onlineDesc' },
  { home: 'local', icon: Laptop, titleKey: 'chat.agent.home.local', descKey: 'chat.agent.home.localDesc' },
] as const;

interface AgentHomePickerProps {
  local: boolean;
  onChange: (local: boolean) => void;
  /** Open the local Agents settings, where the program is chosen. */
  onSettings: () => void;
}

/**
 * Where a new Agent runs (inner#2487, design 5): online, or on this computer.
 * Under a local one stands the program that will run it, or, in a browser, the
 * way to the client.
 * @param root0 - The component props.
 * @param root0.local - Whether it runs on this computer.
 * @param root0.onChange - Called when the user picks the other.
 * @param root0.onSettings - Called to choose or change the program.
 * @returns The picker.
 */
export function AgentHomePicker({ local, onChange, onSettings }: AgentHomePickerProps): React.JSX.Element {
  const t = useTranslation();
  const program = useChosenProgram().data;
  return (
    <div className='flex flex-col gap-1.5'>
      <Label>{t('chat.agent.home.label')}</Label>
      <RadioGroup value={local ? 'local' : 'online'} onValueChange={(next) => onChange(next === 'local')} className='grid grid-cols-2 gap-2'>
        {HOMES.map(({ home, icon: Icon, titleKey, descKey }) => (
          <Label
            key={home}
            className={cn(
              'flex cursor-pointer items-start gap-2 rounded-chrome border px-3 py-2 transition-colors',
              (home === 'local') === local ? 'border-active-border' : 'border-border hover:bg-accent',
            )}
          >
            <RadioGroupItem value={home} data-testid={`home-${home}-radio`} className='mt-0.5' />
            <span data-testid={`home-${home}`} className='flex min-w-0 flex-col gap-0.5'>
              <span className='flex items-center gap-1.5 text-sm font-medium'>
                <Icon className='size-4' />
                {t(titleKey)}
              </span>
              <span className='text-xs font-normal text-muted-foreground'>{t(descKey)}</span>
            </span>
          </Label>
        ))}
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
    </div>
  );
}
