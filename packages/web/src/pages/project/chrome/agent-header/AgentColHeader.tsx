// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { CONVERSATION_TITLE_MAX_CHARS } from '@breatic/shared';
import type { AgentProfile } from '@breatic/shared';

import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useUIStore } from '@web/stores/ui';

import { AgentInstructionsButton } from '@web/pages/project/chrome/agent-header/AgentInstructionsButton';
import { AgentAvatar } from '@web/pages/project/chrome/agent-rail/AgentAvatar';
import { ROLE_NAME_KEY } from '@web/pages/project/chrome/agent-rail/agent-role';
import { chromeBarBox } from '@web/pages/project/chrome/bar-box';
import { TitleEditable } from '@web/pages/project/chrome/top-bar/TitleEditable';

/** Held still so the bar is not handed a fresh object on every render. */
const BAR_BOX = chromeBarBox({ sides: 'var(--space-4)', gap: 'var(--space-2)' });
/** The role tag's padding, as the top bar's read-only role chip has it (RoleTag.tsx). */
const TAG_PADDING = { padding: '2px var(--space-3)' } as const;

interface AgentColHeaderProps {
  /** The Project whose chat the column shows. */
  projectId: string;
  conversationName: string;
  conversationNamePlaceholder: string;
  /** The Agent on screen's avatar and role; absent until it has arrived. */
  profile?: AgentProfile;
  /** Saves a name; a returned promise rejects when it was not saved. */
  onRenameConversation: (next: string) => Promise<void> | undefined;
}

/**
 * Agent column header — sits above the ChatPanel (inner#2250):
 *   [Agent avatar] [Agent name (editable)] [role tag] [Project instructions]
 *
 * Switching and creating Agents is the icon rail's beside it; this row says
 * which Agent is on screen. The role tag names the template the Agent's role
 * was copied from, General included; the role is edited with the rest of the
 * Agent from its rail menu.
 *
 * No count. How many Agents a project holds is not something a user needs to
 * read here -- what they need is which one they are talking to.
 *
 * The name uses `TitleEditable`, the same box as the project title in the top
 * bar, with the length a conversation name may run to.
 *
 * The name and the words shown while there is none travel separately, because
 * they are different things: a conversation with no name holds null, and the
 * sentence on screen is standing in for it. Handing the stand-in over as the
 * name would make "call it exactly that" read as a change to nothing.
 * @param root0 - Component props.
 * @param root0.projectId - The Project whose chat the column shows.
 * @param root0.conversationName - The Agent's own name, empty while it has none.
 * @param root0.conversationNamePlaceholder - What the title reads while the Agent has no name.
 * @param root0.profile - The Agent's avatar and role, once it has arrived.
 * @param root0.onRenameConversation - Commits a new name when the title is edited.
 * @returns The agent column header row.
 */
export function AgentColHeader({
  projectId,
  conversationName,
  conversationNamePlaceholder,
  profile,
  onRenameConversation,
}: AgentColHeaderProps): React.JSX.Element {
  const t = useTranslation();
  // The name stands for this column and takes its colour from here, so this
  // one class is what says whether the column is the region the keyboard
  // belongs to (#168).
  const active = useUIStore((s) => s.activeRegion) === 'agent';
  return (
    <header
      data-testid='agent-col-header'
      className={cn(
        'flex shrink-0 items-center border-b border-border bg-background',
        active ? 'text-foreground' : 'text-muted-foreground',
      )}
      style={BAR_BOX}
    >
      {profile === undefined ? null : (
        <AgentAvatar
          avatar={profile.avatar}
          name={conversationName === '' ? null : conversationName}
          color={profile.avatarColor}
          size='sm'
          uploading={profile.uploadingAvatar}
        />
      )}
      <div className='flex min-w-0 flex-1 items-center gap-2'>
        <TitleEditable
          value={conversationName}
          placeholder={conversationNamePlaceholder}
          onChange={onRenameConversation}
          maxWidth={180}
          maxLength={CONVERSATION_TITLE_MAX_CHARS}
        />
        {profile === undefined ? null : (
          <span
            data-testid='role-tag'
            className='inline-flex shrink-0 items-center whitespace-nowrap rounded-chrome bg-chip text-2xs font-medium text-muted-foreground'
            style={TAG_PADDING}
          >
            {t(ROLE_NAME_KEY[profile.role.template])}
          </span>
        )}
      </div>
      <AgentInstructionsButton projectId={projectId} />
    </header>
  );
}
