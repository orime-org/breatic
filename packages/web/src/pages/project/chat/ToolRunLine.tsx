// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Loader2 } from 'lucide-react';

import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';

import { detailOf } from '@web/pages/project/chat/local-steps';
import type { ToolCall } from '@web/pages/project/chat/types';

/**
 * The site and how many pages a page read names, for its running line
 * (inner#1664). The arguments arrive as a half-built object while the model
 * writes them, so the site shows as its address arrives; until a first
 * address parses, the host is empty and the count 0.
 * @param args - The call's arguments so far.
 * @returns The first page's host and the page count, or an empty host and 0.
 */
function pagesOf(args: ToolCall['args']): { host: string; count: number } {
  const pages = typeof args === 'object' ? args.pages : undefined;
  if (!Array.isArray(pages) || pages.length === 0) return { host: '', count: 0 };
  const first: unknown = pages[0];
  const url = first !== null && typeof first === 'object' ? (first as { url?: unknown }).url : undefined;
  if (typeof url !== 'string') return { host: '', count: 0 };
  try {
    return { host: new URL(url).hostname, count: pages.length };
  } catch {
    return { host: '', count: 0 };
  }
}

/**
 * The sentence shown while a tool runs, when the tool has one to give.
 *
 * The key travels on the call itself: the tool declares it in the SDK's
 * `metadata`, which reaches the panel as `toolMetadata` on the part. A table
 * of tool names kept here instead would be a second list to hold true as
 * tools are added, and this package cannot import the one they are declared
 * in.
 * @param call - The call in flight.
 * @param t - The translator.
 * @param local - A local Agent's: its tools' names say nothing to the user.
 * @returns The sentence.
 */
function sentenceFor(
  call: ToolCall,
  t: ReturnType<typeof useTranslation>,
  local: boolean,
): React.ReactNode {
  if (local) {
    const detail = detailOf(call.args);
    return detail === '' ? t('chat.local.working') : withNames(t, 'chat.local.workingOn', { detail });
  }
  const query =
    typeof call.args === 'object' && typeof call.args.query === 'string' ? call.args.query : '';
  if (call.runningLine !== undefined) return withNames(t, call.runningLine, { query, ...pagesOf(call.args) });
  // Nothing declared, so the tool's own identifier is what there is to say.
  // It stays English in every language: it is a name in the code, and
  // translating it would name something no log or error message mentions.
  return t('chat.tool.running', { tool: call.name });
}

interface ToolRunLineProps {
  /** The call whose sentence is showing. */
  call: ToolCall;
  /** A local Agent makes it. */
  local?: true;
}

/**
 * What a turn is doing right now, on one line with the waiting mark.
 *
 * One line for the whole turn, however many tools are running: it says the
 * turn is busy, and a stack of them would turn that into a log. Which call it
 * names is settled by the caller -- the newest one that has not finished.
 *
 * It lives only while the turn runs. Nothing about it is stored, so a reload
 * shows the answer and no trace of how it was assembled; what a local Agent
 * did has lines of its own in the reply (`LocalStepLine`).
 * @param root0 - The component props.
 * @param root0.call - The call whose sentence is showing.
 * @param root0.local - A local Agent makes it.
 * @returns The line.
 */
export const ToolRunLine = React.memo(function ToolRunLine({
  call,
  local,
}: ToolRunLineProps): React.JSX.Element {
  const t = useTranslation();
  if (local === true) {
    // In the column its finished steps have their marks in (`LocalStepLine`).
    return (
      <div data-testid='tool-run-line' className='mt-[0.85em] flex items-start gap-1.5 text-xs text-muted-foreground'>
        <Loader2 aria-label={t('chat.message.waiting')} role='status' className='mt-px size-3.5 shrink-0 animate-spin' />
        <span dir='auto' className='line-clamp-2 min-w-0 break-words'>{sentenceFor(call, t, true)}</span>
      </div>
    );
  }
  return (
    <div
      data-testid='tool-run-line'
      className='mt-[0.85em] flex items-center gap-2 text-xs text-muted-foreground'
    >
      <span dir='auto' className='line-clamp-2 min-w-0 break-words'>{sentenceFor(call, t, false)}</span>
      <span aria-label={t('chat.message.waiting')} className='chat-waiting-dot shrink-0' role='status' />
    </div>
  );
});
