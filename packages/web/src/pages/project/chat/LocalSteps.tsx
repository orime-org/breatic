// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Ban, CircleAlert, Eye, Image, Pencil, Sparkles, Terminal, TriangleAlert } from 'lucide-react';
import { formatCredits, getLocale } from '@breatic/shared';

import { CutText } from '@web/components/CutText';
import { Button } from '@web/components/ui/button';
import { LocalAgentsDialog } from '@web/features/local-agents/LocalAgentsDialog';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { chooseProjectFolder } from '@web/pages/project/chat/choose-project-folder';
import { LocalHomeContext } from '@web/pages/project/chat/local-home';
import { startedTotal } from '@web/pages/project/chat/proposal-total';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import type { ChatLocalStep, ChatMessage } from '@web/pages/project/chat/types';
import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { useCanvasRevealStore } from '@web/stores/canvas-reveal';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';

const MARKS = { read: Eye, run: Terminal, edit: Pencil, generate: Sparkles, canvas: Image, no: CircleAlert, refused: Ban } as const;

/** The way to what a step changed: a word in the line, with a press area of 24px around it. */
const SHOW_CLASS = 'relative shrink-0 text-xs font-medium text-foreground underline underline-offset-2 after:absolute after:-inset-1 after:content-[""]';

/**
 * One thing a local Agent did, where it did it in the reply (inner#2487).
 * @param root0 - The component props.
 * @param root0.step - What it did.
 * @returns The line, with the way to the Space it changed; what it only looked at has none.
 */
export function LocalStepLine({ step }: { step: ChatLocalStep }): React.JSX.Element {
  const t = useTranslation();
  const locale = getLocale();
  const { spaces } = React.useContext(ProposalSurroundingsContext);
  const Icon = MARKS[step.mark];
  const { landed, credits } = step;
  const space = landed === undefined ? undefined : spaces.find((one) => one.id === landed.spaceId);
  const total = React.useMemo(
    () => (credits === undefined ? startedTotal(landed?.generating, locale) : t('canvas.miniTool.videoUI.trackingActual', { credits: formatCredits(credits, locale) })),
    [credits, landed, locale, t],
  );
  /** Bring the Space forward, and on a canvas the node. */
  const show = (): void => {
    if (space === undefined) return;
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: space.type, spaceId: space.id } });
    const node = landed?.nodeIds?.[0];
    if (space.type === 'canvas' && node !== undefined) useCanvasRevealStore.getState().reveal(space.id, node);
  };
  return (
    <div data-testid='local-step' className='mt-[0.85em] flex items-start gap-1.5 text-xs text-muted-foreground'>
      <Icon className='mt-px size-3.5 shrink-0' aria-hidden='true' />
      {/* What it cost and the way there move to a line of their own when the words need the width. */}
      <div className='flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5'>
        <CutText dir='auto' className='line-clamp-3 min-w-0 break-words'>
          {withNames(t, step.key, { ...step.params, ...(landed === undefined ? {} : { space: space?.name ?? t('chat.local.goneSpace') }) })}
        </CutText>
        {total === null ? null : <CreditLine text={total} testId='local-step-cost' className='shrink-0' />}
        {space === undefined || step.mark === 'read' ? null : (
          <Button type='button' variant='link' size={null} className={SHOW_CLASS} onClick={show}>
            {t('chat.local.show')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** What each ending's button does. */
const REMEDIES = {
  local_signed_out: 'settings',
  local_quota: 'settings',
  local_program_failed: 'settings',
  local_no_program: 'settings',
  local_folder_missing: 'folder',
  client_gone: null,
} as const;

/**
 * Why a local Agent stopped by itself, and what the user can do about it
 * (inner#2487, design 6.1). The button shows on the Agent's own computer,
 * the only place it can be done.
 * @param root0 - The component props.
 * @param root0.ending - Why it stopped.
 * @returns The card.
 */
export function LocalEnding({ ending: { reason, said, program } }: { ending: NonNullable<ChatMessage['localEnding']> }): React.JSX.Element {
  const t = useTranslation();
  const home = React.useContext(LocalHomeContext);
  const [settings, setSettings] = React.useState(false);
  const remedy = REMEDIES[reason];
  return (
    <div data-testid='local-ending' data-reason={reason} className='mt-[0.85em] flex flex-col items-start gap-2 rounded-overlay border border-border bg-popover px-3 py-2.5 text-xs'>
      <span className='flex items-start gap-1.5'>
        <TriangleAlert className='mt-px size-3.5 shrink-0 text-status-warning-foreground' aria-hidden='true' />
        <span className='min-w-0 break-words'>{withNames(t, `chat.local.ending.${reason}`, { name: program ?? t('chat.local.itsProgram') })}</span>
      </span>
      {said === undefined ? null : <CutText dir='auto' className='line-clamp-3 min-w-0 break-words text-muted-foreground'>{said}</CutText>}
      {remedy === null || home?.here !== true ? null : (
        <Button type='button' variant='outline' size='sm' onClick={() => (remedy === 'folder' ? void chooseProjectFolder(home.project) : setSettings(true))}>
          {t(`chat.local.remedy.${reason}`)}
        </Button>
      )}
      {settings ? <LocalAgentsDialog open onOpenChange={setSettings} /> : null}
    </div>
  );
}
