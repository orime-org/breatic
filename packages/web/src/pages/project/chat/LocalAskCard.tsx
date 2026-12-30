// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { LocalAskOption } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { localAgentApi } from '@web/data/api/local-agent';
import { serverMessage } from '@web/data/api/server-message';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { LocalHomeContext } from '@web/pages/project/chat/local-home';
import type { ChatLocalAsk } from '@web/pages/project/chat/types';
import { runNamedIn } from '@web/stores/chat-sessions';

/**
 * What a local Agent's program asks before it touches a file outside the
 * Project's folder or runs a command (inner#2487). It waits until it is answered, from whichever
 * page answers first; the card goes once the reply says that it was.
 * @param root0 - The component props.
 * @param root0.ask - What it asks.
 * @param root0.conversationId - The Agent's conversation.
 * @returns The card.
 */
export function LocalAskCard({ ask, conversationId }: { ask: ChatLocalAsk; conversationId: string }): React.JSX.Element {
  const t = useTranslation();
  const program = React.useContext(LocalHomeContext)?.program?.name ?? t('chat.local.itsProgram');
  const [sent, setSent] = React.useState<LocalAskOption | null>(null);
  /**
   * Send the answer.
   * @param option - The answer.
   */
  const answer = async (option: LocalAskOption): Promise<void> => {
    const runId = runNamedIn(conversationId);
    if (runId === undefined) return;
    setSent(option);
    try {
      await localAgentApi.answer(runId, ask.id, option);
    } catch (err) {
      toast.error(serverMessage(err, t('chat.error.network')));
      setSent(null);
    }
  };
  return (
    <div data-testid='local-ask' className='mx-[var(--space-5)] mt-2 flex flex-col gap-2 rounded-overlay border border-border bg-popover p-3 text-xs'>
      <span className='text-sm font-semibold'>{withNames(t, 'chat.local.ask.heading', { name: program })}</span>
      <ScrollArea viewportClassName='max-h-24' className='rounded-chrome-sm bg-muted'>
        <code dir='auto' className='block whitespace-pre-wrap break-all px-2 py-1'>{ask.title}</code>
      </ScrollArea>
      <div className='flex flex-wrap gap-1.5'>
        {ask.options.map((option, at) => (
          <Button
            key={option}
            type='button'
            size='sm'
            className='px-2'
            variant={at === 0 ? 'default' : 'outline'}
            loading={sent === option}
            disabled={sent !== null}
            onClick={() => void answer(option)}
          >
            {t(`chat.local.ask.${option}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}
