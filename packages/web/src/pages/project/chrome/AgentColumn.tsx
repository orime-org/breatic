// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { ChatPanel } from '@web/pages/project/chat/ChatPanel';
import { AgentColHeader } from '@web/pages/project/chrome/agent-header/AgentColHeader';
import { AgentRail } from '@web/pages/project/chrome/agent-rail/AgentRail';

interface AgentColumnProps {
  /** The Project's name. */
  projectName: string;
  /** Project whose chat this column shows. */
  projectId: string;
  /** The Space whose tab is active, if any. */
  activeSpace: ProjectSpace | undefined;
  /** Every Space in the project. */
  spaces: readonly ProjectSpace[];
}

/**
 * The agent column: the Agent icon rail on its left (inner#2250), the header
 * and the chat beside it, and the scrim over all of them.
 *
 * All of them read the same thing -- which Agents this project has, and
 * which one is on screen -- so they are assembled here rather than in the page.
 * @param root0 - The component props.
 * @param root0.projectId - Project whose chat this column shows.
 * @param root0.projectName - Its name.
 * @param root0.activeSpace - The Space whose tab is active, if any.
 * @param root0.spaces - Every Space in the project.
 * @returns The column.
 */
export function AgentColumn({ projectId, projectName, activeSpace, spaces }: AgentColumnProps): React.JSX.Element {
  const t = useTranslation();

  const status = useConversationRuntime((s) => s.openStatus[projectId] ?? 'idle');
  const currentId = useConversationRuntime((s) => s.currentByProject[projectId]);
  // From the conversation, not from its row in the list. The list holds the
  // pages read so far, in the order the user arranged, so the Agent on screen
  // need not be on it, and a name or avatar read from there would disappear
  // with the page while the Agent is still on screen.
  const currentTitle = useConversationRuntime((s) =>
    currentId === undefined ? null : (s.conversations[currentId]?.title ?? null),
  );
  const currentProfile = useConversationRuntime((s) =>
    currentId === undefined ? undefined : s.conversations[currentId]?.profile,
  );
  const unreachable = status === 'failed';
  const arrived = currentId !== undefined;
  // What the server said, when it said anything. The scrim covers the line
  // that would otherwise carry it, so it has to say it itself -- otherwise a
  // user who was removed from the project reads "network error" while their
  // network is fine, and the sentence that would have told them is underneath.
  const why = useConversationRuntime((s) => s.openFailure[projectId]);

  /** Ask for this project's chat again, after it could not be read. */
  const reload = React.useCallback((): void => {
    void conversationRuntime.ensureLoaded(projectId);
  }, [projectId]);

  const renameCurrent = React.useCallback(
    (next: string): Promise<void> | undefined =>
      currentId ? conversationRuntime.updateProfile(projectId, currentId, { title: next }) : undefined,
    [projectId, currentId],
  );

  return (
    <aside
      data-testid='agent-column'
      // One of the two regions a keyboard or clipboard event can belong to;
      // `regionOwnsKeyboard` and `useTrackActiveRegion` both read this.
      data-region='agent'
      // `relative` so the scrim below covers this column and nothing else.
      // Without it the nearest positioned ancestor is the one wrapping the
      // TopBar and the whole canvas, and an `absolute inset-0` scrim would
      // black out the entire workspace.
      //
      // `bg-background` rather than `bg-card`: the chat surface is the same
      // one a document space uses, in both themes.
      //
      // `w-full` because the panel around this column is what decides how wide
      // it is now. The line down its right edge is the drag handle's, so this
      // column draws none of its own — two 1px borders side by side read as a
      // 2px line.
      className='relative flex w-full bg-background'
    >
      {/* Everything under the scrim leaves the tab order with it. A scrim
          that only covers pixels still lets Tab walk into the buttons behind
          it, the rail's included. `inert` is what makes "cannot be operated"
          true rather than merely looking true. */}
      {/* A boolean, not an empty string. React 19 treats `inert=""` as false
          and removes the attribute outright, which leaves a scrim that stops
          the mouse and nothing else: Tab still walks into the header beneath
          it. */}
      <div className='flex min-w-0 flex-1' inert={unreachable}>
        <AgentRail projectId={projectId} projectName={projectName} />
        <div className='flex min-w-0 flex-1 flex-col'>
          <AgentColHeader
            projectId={projectId}
            conversationName={currentTitle ?? ''}
            profile={currentProfile}
            // The stand-in says "this one has no name", and that is something
            // only a conversation in hand can be said about. Until one arrives
            // the header says nothing -- the same silence the message column
            // keeps, for the same reason: a conversation still on its way may
            // well have a name, and guessing it has none is a guess the user
            // reads as fact.
            conversationNamePlaceholder={arrived ? t('chat.agent.untitled') : ''}
            onRenameConversation={renameCurrent}
          />
          <ChatPanel projectId={projectId} projectName={projectName} activeSpace={activeSpace} spaces={spaces} roleTemplate={currentProfile?.role.template} />
        </div>
      </div>
      {unreachable ? <ChatUnreachable onReload={reload} reason={why} /> : null}
    </aside>
  );
}

interface ChatUnreachableProps {
  onReload: () => void;
  /** What the server said, if it said anything. */
  reason?: string;
}

/**
 * The column when its conversations could not be read.
 *
 * Covers the header as well as the chat, on purpose: with no list, the entries
 * up there -- pick a conversation, start one, rename this one -- have nothing
 * to act on, and leaving them would be putting up buttons whose only outcome
 * is to fail again. One layer over the lot, and one thing to do.
 *
 * Hand-written rather than a primitive: every overlay in `components/ui` is
 * `fixed inset-0`, a viewport-level scrim, and what is wanted here covers one
 * column. The look is this column's own -- a wash off `--background` rather
 * than the dim used behind a dialog -- because the two say different things.
 * A dialog's scrim says something is in front; this says this column is
 * broken.
 * @param root0 - The component props.
 * @param root0.onReload - Called when the user asks to try again.
 * @param root0.reason - What the server said, if it said anything.
 * @returns The scrim.
 */
function ChatUnreachable({ onReload, reason }: ChatUnreachableProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div
      data-testid='chat-unreachable'
      role='alert'
      className='absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-6 text-center'
      style={{
        background: 'color-mix(in srgb, var(--color-background) 86%, transparent)',
        backdropFilter: 'blur(2px)',
      }}
    >
      <span className='text-sm font-semibold text-status-error-foreground'>
        {reason === undefined ? t('chat.load.failedTitle') : t('chat.load.refusedTitle')}
      </span>
      <span className='text-xs text-muted-foreground'>{reason ?? t('chat.load.failedBody')}</span>
      <Button variant='outline' size='sm' onClick={onReload} data-testid='chat-reload'>
        {t('chat.load.retry')}
      </Button>
    </div>
  );
}
