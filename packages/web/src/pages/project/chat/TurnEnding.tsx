// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { encodeTaskFailure, getLocale, isolate } from '@breatic/shared';

import { cn } from '@web/lib/utils';
import { useTranslation } from '@web/i18n/use-translation';
import { useKeyFailureWords } from '@web/features/byok/key-failure-words';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';

import { LocalEnding } from '@web/pages/project/chat/LocalSteps';
import type { ChatFailureLine, ChatMessage } from '@web/pages/project/chat/types';
import { REQUEST_SPACE_TOOL } from '@web/pages/project/chat/to-chat-message';

/** How an ending reads: a fault, a ceiling, or neither. */
type Tone = 'neutral' | 'error' | 'warning';

/** The mark each tone carries, and the colour it and the words both take. */
const TONES = {
  error: { Icon: CircleAlert, colour: 'text-status-error-foreground' },
  warning: { Icon: TriangleAlert, colour: 'text-status-warning-foreground' },
  neutral: { Icon: Info, colour: 'text-muted-foreground' },
} as const;

/**
 * One ending line: a mark and a sentence, on the surface the reply sits on.
 *
 * Nothing is drawn around it. A bordered, filled bar reads as a thing of its
 * own sitting under the reply, and what this is is a note about the reply --
 * the colour of the mark and of the words is what says how to take it.
 *
 * The mark is centred against the first line rather than against the block:
 * the two are the same while there is one line, and a failure line naming its
 * step and cause often takes two.
 * @param root0 - What to draw.
 * @param root0.testId - What the test looks it up by.
 * @param root0.text - The line itself.
 * @param root0.tone - How it reads.
 * @param root0.alert - Announce it, for a failure happening right now.
 * @returns The line.
 */
function EndingLine({
  testId,
  text,
  tone,
  alert,
}: {
  testId: string;
  text: string;
  tone: Tone;
  alert?: boolean;
}): React.JSX.Element {
  const { Icon, colour } = TONES[tone];
  return (
    <div
      data-testid={testId}
      {...(alert === true ? { role: 'alert' } : {})}
      className={cn('mt-[0.85em] flex items-start gap-1.5 text-xs', colour)}
    >
      <Icon className='mt-px size-3.5 shrink-0' aria-hidden='true' />
      <span className='min-w-0 break-words text-pretty'>{text}</span>
    </div>
  );
}

interface TurnEndingProps {
  /** The message this ending belongs to. */
  message: ChatMessage;
}

/**
 * Why a turn failed, in the user's language: the reply says it under its words, and the toast says it without the
 * model's own words.
 * @param message - The reply that failed.
 * @param t - The translator.
 * @param keys - The words a key failure is said with.
 * @returns The sentence.
 */
export function turnFailureLine(message: ChatMessage, t: ReturnType<typeof useTranslation>, keys: ReturnType<typeof useKeyFailureWords>): string {
  const { callFailure, localEnding } = message;
  if (localEnding !== undefined) return t(`chat.local.ending.${localEnding.reason}`, { name: localEnding.program ?? t('chat.local.itsProgram') });
  // Refused content has a sentence of its own here: the turn is also gone from what the Agent reads (inner#2472).
  if (callFailure?.reason === 'content_blocked') return t('chat.error.turnContentBlocked', { said: callFailure.said === undefined ? 'none' : isolate(callFailure.said, getLocale()) });
  // A turn on the payer's own key says which upstream and whose key failed (inner#1953), as a node's task does.
  if (callFailure !== undefined) return failureSentence(encodeTaskFailure(callFailure.reason, callFailure), t, undefined, keys);
  // A turn too long to fit hit a ceiling, like a reply cut off at the length limit; sending it again would not change it.
  return t(message.failedReason === 'too_long' ? 'chat.error.turnTooLong' : 'chat.error.turnFailed');
}

/**
 * A line saying how a turn ended.
 *
 * It says what happened and, for a failed turn, what the user can do next. It
 * draws no button: asking for another answer is typing another message, which
 * the composer below is already for, and this panel is built around that one
 * move.
 *
 * A reply with nothing in it is told apart from a turn waiting on an answer
 * by what the server put on it, never by reading the tool names -- which
 * tools stop a turn is a list in a package this one may not import. A turn
 * waiting at a questionnaire is drawn by its card; `blocked` is the mark rows
 * stored before inner#1542 carry.
 * @param root0 - The component props.
 * @param root0.message - The message this ending belongs to.
 * @returns The line, or nothing for a turn that ended with an answer.
 */
export function TurnEnding({ message }: TurnEndingProps): React.JSX.Element | null {
  const t = useTranslation();
  const keys = useKeyFailureWords();

  // Nothing is said about how a turn ended while it is still going.
  if (message.streaming === true) return null;

  if (message.localEnding !== undefined) return <LocalEnding ending={message.localEnding} />;

  if (message.failed === true) {
    const tooLong = message.failedReason === 'too_long';
    return (
      <EndingLine
        testId='message-bubble-error'
        text={turnFailureLine(message, t, keys)}
        tone={tooLong ? 'warning' : 'error'}
        {...(message.failedJustNow === true ? { alert: true } : {})}
      />
    );
  }

  if (message.truncated === true) {
    return (
      <EndingLine
        testId='message-bubble-truncated'
        text={t('chat.message.truncated')}
        tone='warning'
      />
    );
  }

  if (message.interrupted === true) {
    return (
      <EndingLine
        testId='message-bubble-interrupted'
        text={t('chat.message.interrupted')}
        tone='neutral'
      />
    );
  }

  if (message.blocked === true) {
    return (
      <EndingLine
        testId='message-bubble-blocked'
        text={t('chat.message.blocked')}
        tone='neutral'
      />
    );
  }

  // "Produced nothing", not "wrote no prose": a turn that searched and drew a
  // row of thumbnails, or proposed a card to press, has produced something,
  // and saying nothing came back directly under it contradicts what is on
  // screen. Only what survives the
  // end of the turn counts -- the tool line is drawn while a call runs and
  // gone once it has, so a turn whose only act was a call that came back
  // empty leaves nothing behind and is exactly what this line is for.
  const producedSomething =
    message.assets !== undefined ||
    message.sources !== undefined ||
    message.proposals !== undefined ||
    message.documentProposals !== undefined ||
    message.sceneProposals !== undefined ||
    message.questionnaires !== undefined ||
    message.stepLines?.some((line) => 'mark' in line) === true ||
    // A read of Spaces is a step the turn took and goes on from (inner#2258).
    message.toolCalls?.some((call) => call.name === REQUEST_SPACE_TOOL) === true;
  // The reply goes on below a message it took in, so nothing has ended here.
  if (message.content === '' && !producedSomething && message.role === 'assistant' && message.continued !== true) {
    return (
      <EndingLine testId='message-bubble-empty' text={t('chat.message.empty')} tone='neutral' />
    );
  }

  return null;
}

/**
 * One tool step that did not finish, where it happened in the reply
 * (inner#1620): which step, and why, in one red line.
 * @param root0 - The component props.
 * @param root0.line - The step and its cause.
 * @returns The line.
 */
export function ToolFailureLine({ line }: { line: ChatFailureLine }): React.JSX.Element {
  const t = useTranslation();
  const step = t(line.step.key, Object.fromEntries(Object.entries(line.step.params ?? {}).map(([name, value]) => [name, isolate(value, getLocale())])));
  const said =
    line.reason === null ? t('chat.tool.failedStep', { step }) : t('chat.tool.failedLine', { step, reason: t(line.reason) });
  return (
    <EndingLine
      testId='message-bubble-tool-failed'
      text={line.count === 1 ? said : t('chat.tool.failureTimes', { line: said, count: line.count })}
      tone='error'
    />
  );
}

/**
 * A read of Spaces this page will not act on (inner#2258 design 5.5): its
 * answer was refused or failed and is not sent again, or the page could not
 * learn which read waits and does not until the read is announced anew. The
 * reading line gives way to what the user can do; why the answer failed was
 * told then, to a panel that was showing this conversation.
 * @returns The line.
 */
export function ReadGaveUpLine(): React.JSX.Element {
  const t = useTranslation();
  return <EndingLine testId='space-read-gave-up' text={t('chat.tool.readGaveUp')} tone='warning' />;
}
