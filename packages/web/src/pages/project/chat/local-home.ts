// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Where the local Agent on screen runs, and what this page can do about it (inner#2487). */

import * as React from 'react';
import type { DesktopProject, LocalComputer } from '@breatic/shared';

import { useChosenProgram, useThisComputer } from '@web/features/local-agents/local-agents-query';
import { useCurrentUserStore } from '@web/stores';
import { useChatWaiting } from '@web/stores/chat-waiting';
import { useConversationRuntime } from '@web/stores/conversation-runtime';

/** A local Agent's computer, as this page sees it. */
export interface LocalHome {
  conversationId: string;
  /** The Project, as the client is told of it. */
  project: DesktopProject;
  computerName: string;
  /** The client there is connected; undefined until the server said. */
  online: boolean | undefined;
  /** This page is in the client on that computer. */
  here: boolean;
  /** The computer this page's client is on, when it is another one. */
  elsewhereFrom: LocalComputer | undefined;
  /** The program that runs it, known on its own computer only; null when none is chosen. */
  program: { id: string; name: string } | null | undefined;
}

/** Given by the chat panel; null for an online Agent. */
export const LocalHomeContext = React.createContext<LocalHome | null>(null);

/**
 * Where the Agent of a conversation runs.
 * @param projectId - The Project.
 * @param projectName - Its name.
 * @param conversationId - The conversation.
 * @returns It, or null for an online Agent.
 */
export function useLocalHome(projectId: string, projectName: string, conversationId: string | undefined): LocalHome | null {
  const profile = useConversationRuntime((s) => (conversationId === undefined ? undefined : s.conversations[conversationId]?.profile));
  const computer = useChatWaiting((s) => (conversationId === undefined ? undefined : s.byConversation[conversationId]?.computer));
  const userId = useCurrentUserStore((s) => s.user?.id) ?? '';
  const mine = useThisComputer().data;
  const program = useChosenProgram().data;
  const local = profile?.runsOn === 'local';
  // What a sync says is newer than the list: another page may have moved it.
  const computerId = computer?.id ?? profile?.computerId;
  const computerName = computer?.name ?? profile?.computerName ?? '';
  const online = computer?.online;
  return React.useMemo(() => {
    if (!local || conversationId === undefined) return null;
    const here = mine !== undefined && mine.id === computerId;
    return {
      conversationId,
      project: { userId, projectId, name: projectName },
      computerName,
      online,
      here,
      elsewhereFrom: here ? undefined : mine,
      program: here ? program : undefined,
    };
  }, [local, conversationId, userId, projectId, projectName, computerName, online, mine, computerId, program]);
}
