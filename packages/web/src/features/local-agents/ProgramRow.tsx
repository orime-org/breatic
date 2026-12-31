// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Check, Loader2 } from 'lucide-react';
import type { DesktopAgentProgram, DesktopLocalAgents, DesktopProgramState } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { getLocalAgents, useProgramState } from '@web/features/local-agents/local-agents-query';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { cn } from '@web/lib/utils';

/**
 * How a program stands, in words.
 * @param t - The translator.
 * @param state - How it stands.
 * @param chosen - Whether local Agents run with it.
 * @returns The line under its name.
 */
function says(t: ReturnType<typeof useTranslation>, state: DesktopProgramState, chosen: boolean): React.ReactNode {
  switch (state.state) {
    case 'missing':
      return t('localAgents.missing');
    case 'outdated':
      return t('localAgents.outdated');
    case 'installing':
      return state.percent === null ? t('localAgents.installing') : t('localAgents.installingPercent', { percent: state.percent });
    case 'signed_out':
      return t('localAgents.signedOut');
    case 'signing_in':
      return t('localAgents.signingIn');
    case 'ready':
      return chosen ? t('localAgents.readyInUse') : t('localAgents.ready');
    case 'needs_packages':
      return t('localAgents.needsPackages');
    case 'failed':
      return withNames(t, state.step === 'install' ? 'localAgents.installFailed' : 'localAgents.signInFailed', { message: state.said });
  }
}

/**
 * A program's own mark, or the first letter of its name where the mark cannot
 * be had. The list's marks are drawn in one colour, which an image shows black.
 * @param root0 - The component props.
 * @param root0.program - The program.
 * @returns The mark, in its box.
 */
function ProgramMark({ program: { name, icon } }: { program: DesktopAgentProgram }): React.JSX.Element {
  const [failed, setFailed] = React.useState(false);
  return (
    <span aria-hidden className='flex size-8 shrink-0 items-center justify-center rounded-chrome border border-border bg-background font-semibold'>
      {icon === undefined || failed ? name[0] : <img src={icon} alt='' className='size-4.5 in-data-[theme=dark]:invert' onError={() => setFailed(true)} />}
    </span>
  );
}

/**
 * One program in the local Agents settings: how it stands on this computer and
 * the one thing to do next with it (inner#2487, design 5).
 * @param root0 - The component props.
 * @param root0.program - The program.
 * @param root0.chosen - Whether local Agents run with it.
 * @param root0.first - Whether no program is chosen yet, so choosing is the thing to do.
 * @returns The row.
 */
export function ProgramRow({ program, chosen, first }: { program: DesktopAgentProgram; chosen: boolean; first: boolean }): React.JSX.Element {
  const t = useTranslation();
  const { data: state, refetch } = useProgramState(program.id);
  /**
   * Ask the client for something, saying so when it fails.
   * @param what - What to ask.
   */
  const ask = (what: (agents: DesktopLocalAgents) => Promise<unknown>): void => {
    void what(getLocalAgents()!).catch(() => toast.error(t('localAgents.actionFailed')));
  };
  /**
   * Take a step of getting the program ready.
   * @param step - The step.
   * @param method - The way to sign in, when there are several.
   * @returns Nothing.
   */
  const prepare = (step: 'install' | 'sign_in', method?: string): void => ask((agents) => agents.prepare(program.id, step, method));
  const preparing = state?.state === 'installing' || state?.state === 'signing_in';
  const methods = state?.state === 'signed_out' ? state.methods : [];

  return (
    <div
      data-testid={`local-program-${program.id}`}
      className={cn('flex items-center gap-3 rounded-content-sm border px-3 py-2.5 text-sm', chosen ? 'border-active-border' : 'border-border')}
    >
      <ProgramMark program={program} />
      <span className='flex min-w-0 flex-1 flex-col'>
        <span dir='auto' className='truncate font-medium'>{program.name}</span>
        <span className={cn('min-h-4 break-words text-xs', state?.state === 'failed' ? 'text-status-error' : 'text-muted-foreground')}>
          {preparing ? <Loader2 aria-hidden className='me-1 inline size-3 animate-spin align-[-2px]' /> : null}
          {state === undefined ? null : says(t, state, chosen)}
        </span>
        {state?.state === 'needs_packages' ? <code className='mt-1 select-all break-all text-xs'>{state.command}</code> : null}
      </span>
      {state?.state === 'missing' || state?.state === 'outdated' ? (
        <Button type='button' variant='outline' size='sm' onClick={() => prepare('install')}>
          {t(state.state === 'missing' ? 'localAgents.install' : 'localAgents.update')}
        </Button>
      ) : null}
      {state?.state === 'failed' ? (
        <Button type='button' variant='outline' size='sm' onClick={() => prepare(state.step, state.method)}>
          {t('localAgents.retry')}
        </Button>
      ) : null}
      {state?.state === 'needs_packages' ? (
        <Button type='button' variant='outline' size='sm' onClick={() => void refetch()}>
          {t('localAgents.retry')}
        </Button>
      ) : null}
      {preparing ? (
        <Button type='button' variant='outline' size='sm' onClick={() => ask((agents) => agents.cancelPreparing(program.id))}>
          {t('common.cancel')}
        </Button>
      ) : null}
      {state?.state === 'signed_out' && methods.length < 2 ? (
        <Button type='button' variant='outline' size='sm' onClick={() => prepare('sign_in', methods[0]?.id)}>
          {t('localAgents.signIn')}
        </Button>
      ) : null}
      {methods.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type='button' variant='outline' size='sm'>
              {t('localAgents.signIn')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end'>
            {methods.map((method) => (
              <DropdownMenuItem key={method.id} onSelect={() => prepare('sign_in', method.id)}>
                <bdi>{method.name}</bdi>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {state?.state === 'ready' && !chosen ? (
        <Button type='button' variant={first ? 'default' : 'outline'} size='sm' onClick={() => ask((agents) => agents.choose(program.id))}>
          {t('localAgents.use')}
        </Button>
      ) : null}
      {chosen ? (
        <span className='flex shrink-0 items-center gap-1 text-xs font-medium'>
          <Check className='size-3.5' />
          {t('localAgents.inUse')}
        </span>
      ) : null}
    </div>
  );
}
