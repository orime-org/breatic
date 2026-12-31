// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { cn } from '@web/lib/utils';
import { useTranslation } from '@web/i18n/use-translation';

import { MarkdownMessage } from '@web/pages/project/chat/MarkdownMessage';
import { DocumentProposalCard } from '@web/pages/project/chat/DocumentProposalCard';
import { ProposalCard } from '@web/pages/project/chat/ProposalCard';
import { SceneGenerationProposalCard } from '@web/pages/project/chat/SceneGenerationProposalCard';
import { QuestionnaireCard } from '@web/pages/project/chat/QuestionnaireCard';
import { ThinkingFold } from '@web/pages/project/chat/ThinkingFold';
import { AssetRow } from '@web/pages/project/chat/AssetRow';
import { AttachmentChip } from '@web/pages/project/chat/AttachmentChip';
import { ToolRunLine } from '@web/pages/project/chat/ToolRunLine';
import { TurnActions } from '@web/pages/project/chat/TurnActions';
import { UserWords } from '@web/pages/project/chat/UserWords';
import { wordsWithLabels } from '@web/pages/project/chat/attachment-label';
import { ReadGaveUpLine, TurnEnding } from '@web/pages/project/chat/TurnEnding';
import { spaceReadWatcher } from '@web/stores/space-read-watcher';
import { WaitingDot } from '@web/components/WaitingDot';
import type { ChatMessage } from '@web/pages/project/chat/types';
import { pendingCall, REQUEST_SPACE_TOOL } from '@web/pages/project/chat/to-chat-message';

interface MessageBubbleProps {
  message: ChatMessage;
  /** The conversation the message is in, which a read of Spaces is known by. */
  conversationId?: string;
  /**
   * Whether this turn stopped to fold its memory before answering.
   *
   * A property of the turn rather than of the message: nothing about it is
   * stored, and it is true of the reply that has not started yet.
   */
  consolidating?: boolean;
  /**
   * Called as this bubble's thinking block opens, before the column grows.
   *
   * Passed straight through: the column is the one that follows growth, and
   * this is the only press inside a bubble that causes any.
   */
  onThinkingOpen?: () => void;
  /**
   * A message the run took in, drawn right under the part of the reply it
   * cut into. That part shows no action line, so the message gets the room
   * one leaves (`TurnActions`: `mt-3` and a `--btn-compact` row) to read as
   * a message of its own rather than the end of the paragraph above.
   */
  afterReply?: boolean;
}

/**
 * Renders one message in the chat list. Layout flips left/right based on
 * role; thinking + tool calls nest inside the bubble so they share the
 * bubble's column.
 *
 * Memoised, and the hook above keeps the object for a settled message the
 * same one from render to render — the two together are what stop a reply
 * arriving one token at a time from redrawing the whole conversation behind
 * it, several dozen bubbles at a time.
 * @param root0 - The component props.
 * @param root0.message - The chat message to render.
 * @param root0.conversationId - The conversation the message is in.
 * @param root0.consolidating - Whether this turn stopped to fold memory.
 * @param root0.onThinkingOpen - Called as the thinking block opens.
 * @param root0.afterReply - A message taken in right under a part of the reply.
 * @returns The message bubble with optional thinking fold and tool-call cards.
 */
export const MessageBubble = React.memo(function MessageBubble({
  message,
  conversationId,
  consolidating,
  onThinkingOpen,
  afterReply,
}: MessageBubbleProps): React.JSX.Element {
  const t = useTranslation();
  const isUser = message.role === 'user';
  // The newest call still running, which is the one the line names. Several
  // can run at once -- nothing disables parallel tool calls -- and one line
  // for the turn is what was settled; a stack of them is a log.
  const runningCall = React.useMemo(() => pendingCall(message), [message]);
  const running = message.streaming === true;
  // A read of Spaces waits with no turn running while the page reads by
  // itself (inner#2258), and is drawn as the step it is, like a page read.
  const reading = runningCall?.name === REQUEST_SPACE_TOOL && message.local !== true;
  // A read this page gave up on waits for the user's next message.
  const gaveUp = React.useSyncExternalStore(
    spaceReadWatcher.onGivenUp,
    // A call the turn is still streaming has not been handed to the page yet.
    () => reading && !running && conversationId !== undefined && spaceReadWatcher.hasGivenUp(conversationId, runningCall.id),
  );
  // A turn drawn as several replies offers one copy, of all of it, at its end;
  // a reply the turn goes on after keeps only where its answer came from.
  const copied = isUser
    ? message.content === ''
      ? ''
      : wordsWithLabels(t, message.content, message.attachments)
    : message.continued === true
      ? ''
      : (message.copyText ?? message.content);
  return (
    <div
      data-testid='message-bubble'
      data-role={message.role}
      className={cn(
        'flex w-full',
        isUser ? 'justify-end' : 'justify-start',
        afterReply === true && 'mt-[calc(--spacing(3)+var(--btn-compact))]',
      )}
    >
      <div
        className={cn(
          // `group` covers the bubble and the line under it together: the
          // pointer travelling from one to the other never leaves the thing
          // that reveals the copy, so the copy does not go away as it is
          // reached. It is as wide as the words in it, so hovering the blank
          // beside a short message is not hovering the message.
          'group flex flex-col text-sm',
          // Only what a person says gets a container. The agent is not one
          // side of a conversation -- it is the panel talking -- so its words
          // sit directly on the surface, with nothing drawn around them.
          //
          // The user's own words keep theirs, held back from the far edge:
          // that gap is what makes a message read as one side of an exchange.
          // `bg-accent` because it has to lift off the surface in both
          // themes, and it is the only neutral fill that does -- `bg-muted`
          // is a recess and goes darker than the surface in dark mode.
          isUser ? 'max-w-[80%] items-end text-foreground' : 'w-full text-foreground',
        )}
      >
        {/* What the user attached, above their words and outside their
            container: it is what the words are about, not part of them. */}
        {message.attachments ? (
          <div
            role='list'
            data-testid='message-attachments'
            className='mb-1 flex max-w-full flex-wrap justify-end gap-1'
          >
            {message.attachments.map((chip) => (
              <AttachmentChip
                key={chip.id}
                id={chip.id}
                type={chip.type}
                name={chip.name}
                chip={chip}
              />
            ))}
          </div>
        ) : null}
        {/* The user's own words keep their container; the line under it is
            outside that container, on the surface. */}
        {/* Held to the width the row gives it. `items-end` above leaves the
          user's bubble to take its content's width -- which for an address
          with nothing to break on is the whole of it -- and `overflow-wrap`
          does not enter into how wide an element wants to be, so without this
          the box is never short of room and the rule that would break the line
          never fires: measured in the running app, a 159-character URL drew a
          bubble 783px wide inside a 496px column whose limit was 378. The
          reply's side stretches to `w-full` and has no intrinsic width to
          hold; `.chat-markdown` breaks its long words. */}
        <div className={cn(isUser && 'max-w-full rounded-lg bg-accent px-3 py-2')}>
          {message.thinking ? (
            <ThinkingFold
              thinking={message.thinking}
              {...(message.thinkingMs === undefined ? {} : { ms: message.thinkingMs })}
              running={message.thinkingNow === true}
              onOpen={onThinkingOpen}
            />
          ) : null}
          {message.content || message.stepLines || message.streaming ? (
            <div data-testid='message-bubble-content'>
              {/* What the user typed means the characters they typed: markdown
                is what the model writes in, not what the composer accepts. */}
              {/* `break-words` because `pre-wrap` breaks lines at spaces and a
                pasted address has none: the whole of it is one unbreakable
                word, and `overflow-wrap` is `normal` unless something says
                otherwise. Measured in a browser: a 159-character URL in a
                300px column drew 787px wide, 487 of them outside the bubble.
                `.chat-markdown` answers the same thing on the reply's side. */}
              {isUser ? <UserWords content={message.content} attachments={message.attachments} /> : null}
              {/* A step that did not finish is drawn where it happened, inside
                the one parse of the prose (inner#1620). */}
              {!isUser && (message.body ?? message.content) ? (
                <MarkdownMessage
                  content={message.body ?? message.content}
                  streaming={message.streaming === true}
                  {...(message.citations ? { citations: message.citations } : {})}
                  {...(message.stepLines ? { stepLines: message.stepLines } : {})}
                />
              ) : null}
              {/* One mark for the whole turn, after everything said so far. It
                says the answer is still coming, which makes it this turn's
                state rather than part of the answer — so it goes after the
                rendering, and what the reply is made of never enters into it
                (user 2026-08-25). The space between the two is in the
                stylesheet, beside the mark's own figures. */}
              {running && runningCall === undefined && message.localAsks === undefined ? (
                <WaitingDot consolidating={consolidating} />
              ) : null}
            </div>
          ) : null}
          {/* What the turn is doing, at the end of whatever it has said so far.
            It is gone the moment the turn ends and nothing about it is
            stored, so a reload shows the answer and no trace of how it was
            assembled (A5); what a local Agent did has lines of its own in the
            reply (inner#2487). A read of Spaces the turn paused at (inner#2258)
            stays as its step until it is answered, or becomes the ending
            line if this page gave up on it. */}
          {gaveUp ? (
            <ReadGaveUpLine />
          ) : (running || reading) && runningCall !== undefined && message.localAsks === undefined ? (
            <ToolRunLine call={runningCall} {...(message.local ? { local: true } : {})} />
          ) : null}
          {/* What the turn found, before where it came from: these are the
            thing itself, and the sources are the account of it. */}
          {running || message.assets === undefined ? null : (
            <AssetRow assets={message.assets} />
          )}
          {/* What the turn offers to build, after what it found: a card is a
            thing to act on, and nothing should sit between it and the end of
            the turn. Offered only once the turn has settled — a proposal is
            still arriving while the call runs, and half of one is not
            something to press. */}
          {running || message.proposals === undefined
            ? null
            : message.proposals.map(({ proposal, toolCallId }) => (
              <ProposalCard key={toolCallId} proposal={proposal} toolCallId={toolCallId} />
            ))}
          {running || message.documentProposals === undefined
            ? null
            : message.documentProposals.map((proposal) => (
              <DocumentProposalCard key={proposal.proposalId} proposal={proposal} />
            ))}
          {running || message.sceneProposals === undefined
            ? null
            : message.sceneProposals.map((proposal) => (
              <SceneGenerationProposalCard key={proposal.proposalId} proposal={proposal} />
            ))}
          {/* What the turn asked the user, after everything it offered: the
            turn stopped there and waits on it (inner#1542). Drawn while the
            turn runs too: a waiting card exists only once the server named
            it, last in its segment, and an answered one stays above the
            reply it resumed. */}
          {message.questionnaires === undefined
            ? null
            : message.questionnaires.map((questionnaire) => (
              <QuestionnaireCard key={questionnaire.toolCallId} questionnaire={questionnaire} />
            ))}
          {/* A proposal stored in a shape this build can no longer place is
            named where its card would be, so the user knows to ask again
            rather than meeting a button that cannot work (inner#1499). */}
          {running || message.hasExpiredProposal !== true ? null : (
            <div
              data-testid='proposal-expired'
              className='mt-2 rounded-overlay border border-border bg-popover px-3 py-2.5 text-xs text-muted-foreground'
            >
              {t('chat.proposal.expired')}
            </div>
          )}
          {/* How the turn ended goes last, after everything it produced: this
            is the line that says there is no more, so nothing may follow it.
            Each is a paragraph's distance from what it follows, which is what
            separates any two blocks in this scope. */}
          {isUser ? null : <TurnEnding message={message} />}
        </div>
        {/* Offered on a settled message only. A reply still arriving has
            nothing to copy yet and asking for it again mid-flight would race
            the turn that is running. Where the answer came from is on this
            line too, so a turn that searched and said nothing still has one. */}
        {running || (copied === '' && message.sources === undefined) ? null : (
          <TurnActions
            text={copied}
            {...(isUser ? { own: true } : {})}
            {...(isUser && message.sentAt !== undefined ? { sentAt: message.sentAt } : {})}
            {...(!isUser && message.sources !== undefined ? { sources: message.sources } : {})}
          />
        )}
      </div>
    </div>
  );
});
