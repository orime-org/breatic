// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The list of the user's Agents an annotation's "Assign to Agent" entry opens
 * (inner#2413 design 1.4): each Agent's picture, name and role, as the Agent
 * rail shows them.
 */
import { Loader2 } from 'lucide-react';
import * as React from 'react';

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { AgentAvatar } from '@web/features/agent-profile/AgentAvatar';
import { ROLE_NAME_KEY } from '@web/features/agent-profile/agent-role';
import { useAssignProject } from '@web/features/annotation-assign/assign-host';
import { useTranslation } from '@web/i18n/use-translation';
import { useScrolledToEnd } from '@web/lib/use-scrolled-to-end';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';

/**
 * The Agent list of one project, read when it is not held yet. Opening the menu after a read failed reads it again.
 * @param root0 - The props.
 * @param root0.projectId - The project.
 * @param root0.onPick - Takes the picked Agent's conversation.
 * @returns The list.
 */
function AgentItems({ projectId, onPick }: { projectId: string; onPick: (conversationId: string) => void }): React.JSX.Element {
  const t = useTranslation();
  const rows = useConversationRuntime((s) => s.listByProject[projectId]);
  const failed = useConversationRuntime((s) => s.openStatus[projectId] === 'failed');
  React.useEffect(() => {
    if (rows === undefined) void conversationRuntime.ensureLoaded(projectId);
  }, [projectId, rows]);
  if (rows === undefined && failed) {
    return <div data-testid='annotation-assign-failed' className='px-2 py-1.5 text-xs text-muted-foreground'>{t('chat.load.failedTitle')}</div>;
  }
  if (rows === undefined) {
    return (
      <div className='flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground'>
        <Loader2 className='size-3.5 animate-spin' />
        {t('annotation.assign.loading')}
      </div>
    );
  }
  return (
    <>
      {rows.map((row) => (
        <DropdownMenuItem key={row.id} data-testid='annotation-assign-agent' onSelect={() => onPick(row.id)}>
          <AgentAvatar avatar={row.avatar} name={row.title} color={row.avatarColor} size='sm' uploading={row.uploadingAvatar} />
          <span dir='auto' className='min-w-0 flex-1 truncate'>{row.title ?? t('chat.agent.untitled')}</span>
          <span className='text-xs text-muted-foreground'>{t(ROLE_NAME_KEY[row.role.template])}</span>
        </DropdownMenuItem>
      ))}
    </>
  );
}

/**
 * The entry's menu: its trigger opens the user's Agents, and picking one assigns.
 * @param root0 - The props.
 * @param root0.onPick - Takes the picked Agent's conversation.
 * @param root0.tooltip - Whether an icon trigger names itself on hover; portalled, as it may sit on the canvas.
 * @param root0.children - The trigger.
 * @returns The menu.
 */
export function AssignToAgentMenu({ onPick, tooltip = false, children }: { onPick: (conversationId: string) => void; tooltip?: boolean; children: React.ReactElement }): React.JSX.Element {
  const t = useTranslation();
  const projectId = useAssignProject();
  const itemCount = useConversationRuntime((s) => (projectId === null ? 0 : s.listByProject[projectId]?.length ?? 0));
  const hasMore = useConversationRuntime((s) => projectId !== null && s.listHasMore[projectId] === true);
  const moreFailed = useConversationRuntime((s) => projectId !== null && s.listMoreFailed[projectId] === true);
  const loadMore = React.useCallback((): void => {
    if (projectId !== null) void conversationRuntime.loadMoreConversations(projectId);
  }, [projectId]);
  const { scrollerRef, sentinelRef } = useScrolledToEnd({ enabled: hasMore, onReachEnd: loadMore, itemCount, failed: moreFailed });
  const trigger = <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>;
  return (
    <DropdownMenu modal={false}>
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger asChild onFocusCapture={suppressTooltipFocusOpen}>{trigger}</TooltipTrigger>
          <TooltipContent portal>{t('annotation.assign.entry')}</TooltipContent>
        </Tooltip>
      ) : trigger}
      <DropdownMenuContent ref={scrollerRef} align='start' className='min-w-56 max-w-80'>
        <DropdownMenuLabel>{t('annotation.assign.menuTitle')}</DropdownMenuLabel>
        {projectId === null ? null : <AgentItems projectId={projectId} onPick={onPick} />}
        <div ref={sentinelRef} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
