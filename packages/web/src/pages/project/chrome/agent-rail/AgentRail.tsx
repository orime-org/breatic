// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { agentAvatarColorAbove } from '@breatic/shared';
import type { AgentAvatarColor } from '@breatic/shared';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@web/components/ui/alert-dialog';
import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { usePendingKeys } from '@web/lib/use-pending-keys';
import { useScrolledToEnd } from '@web/lib/use-scrolled-to-end';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { useAgentMarks, useAgentsAway } from '@web/pages/project/chat/use-agent-marks';
import { AgentDialog } from '@web/pages/project/chrome/agent-rail/AgentDialog';
import { AgentRailItem, type AgentMenuAction, type AgentRailActions } from '@web/pages/project/chrome/agent-rail/AgentRailItem';
import { AvatarFilePicker, type AvatarFilePickerHandle } from '@web/pages/project/chrome/agent-rail/AvatarFilePicker';
import { randomEmoji } from '@web/pages/project/chrome/agent-rail/AvatarPicker';
import { chromeBarBox } from '@web/pages/project/chrome/bar-box';
import { resolveListDrop } from '@web/lib/list-drop';

/** Held still so the bar is not handed a fresh object on every render. */
const BAR_BOX = chromeBarBox({ sides: 'var(--space-2)', gap: 'var(--space-2)' });

/** How far the pointer travels before a press becomes a drag, as on the Space tabs. */
const POINTER_ACTIVATION = { activationConstraint: { distance: 4 } };

/** Nothing to tell a screen reader about picking an avatar up, as on the Space tabs. */
const DND_ACCESSIBILITY = { screenReaderInstructions: { draggable: '' } };

/** Which dialog is open: creating, or editing one Agent. */
type DialogFor = { mode: 'create' } | { mode: 'edit'; id: string } | null;

/**
 * The left column of the Agent column (inner#2250): "+" to create an Agent,
 * and one avatar per Agent below it in the order the user arranged.
 *
 * Everything comes from the conversation runtime and the Agent status query
 * (`useAgentMarks`), so this takes nothing but the Project. When the Agent on
 * screen is not among the rows held -- the most recently used one can sit far
 * down a rail arranged by hand -- pages are read until it is, and it is
 * scrolled into view.
 * @param root0 - The component props.
 * @param root0.projectId - The Project whose Agents these are.
 * @param root0.projectName - Its name.
 * @returns The rail.
 */
export function AgentRail({ projectId, projectName }: { projectId: string; projectName: string }): React.JSX.Element {
  const t = useTranslation();
  const rows = useConversationRuntime((s) => s.listByProject[projectId]);
  const currentId = useConversationRuntime((s) => s.currentByProject[projectId]);
  const failed = useConversationRuntime((s) => s.openStatus[projectId] === 'failed');
  const hasMore = useConversationRuntime((s) => s.listHasMore[projectId] === true);
  const loadingMore = useConversationRuntime((s) => s.listLoadingMore[projectId] === true);
  const moreFailed = useConversationRuntime((s) => s.listMoreFailed[projectId] === true);
  const marks = useAgentMarks(projectId, true, currentId);
  const away = useAgentsAway(projectId);
  const [dialog, setDialog] = React.useState<DialogFor>(null);
  const [pickerFor, setPickerFor] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<string | null>(null);
  const deletesOut = usePendingKeys();
  const { track: trackDelete } = deletesOut;
  const filePicker = React.useRef<AvatarFilePickerHandle>(null);
  const uploadFor = React.useRef<string | null>(null);
  const viewport = React.useRef<HTMLDivElement>(null);

  const loadMore = React.useCallback((): void => void conversationRuntime.loadMoreConversations(projectId), [projectId]);
  const held = rows !== undefined && currentId !== undefined && rows.some((r) => r.id === currentId);
  React.useEffect(() => {
    if (rows !== undefined && currentId !== undefined && !held && hasMore && !loadingMore && !moreFailed) loadMore();
  }, [rows, currentId, held, hasMore, loadingMore, moreFailed, loadMore]);
  // Into view once it is held; computed against the rail's own scroller.
  React.useEffect(() => {
    const scroller = viewport.current;
    const item = scroller?.querySelector<HTMLElement>(`[data-testid="rail-item"][data-id="${currentId}"]`);
    if (!scroller || !item || !held) return;
    const box = scroller.getBoundingClientRect();
    const at = item.getBoundingClientRect();
    if (at.top < box.top || at.bottom > box.bottom) {
      scroller.scrollTo({ top: scroller.scrollTop + at.top - box.top - (box.height - at.height) / 2 });
    }
  }, [currentId, held]);

  const { scrollerRef, sentinelRef } = useScrolledToEnd({
    enabled: hasMore,
    onReachEnd: loadMore,
    itemCount: rows?.length ?? 0,
    failed: moreFailed,
  });

  const sensors = useSensors(useSensor(PointerSensor, POINTER_ACTIVATION));
  const ids = React.useMemo(() => (rows ?? []).map((r) => r.id), [rows]);
  const onDragEnd = React.useCallback(
    (event: DragEndEvent): void => {
      const drop = resolveListDrop(ids, String(event.active.id), event.over ? String(event.over.id) : null);
      if (drop) void conversationRuntime.move(projectId, drop);
    },
    [ids, projectId],
  );

  const actions = React.useMemo(
    (): AgentRailActions => ({
      select: (id) => void conversationRuntime.switchTo(projectId, id),
      menu: (action: AgentMenuAction, id) => {
        if (action === 'edit') setDialog({ mode: 'edit', id });
        else if (action === 'avatar') setPickerFor(id);
        else setDeleting(id);
      },
      pickerOpenChange: (id, open) => setPickerFor((was) => (open ? id : was === id ? null : was)),
      emoji: (id, emoji) => {
        setPickerFor(null);
        void conversationRuntime.updateProfile(projectId, id, { avatarEmoji: emoji }).catch(() => undefined);
      },
      random: (id, current) =>
        void conversationRuntime.updateProfile(projectId, id, { avatarEmoji: randomEmoji(current) }).catch(() => undefined),
      upload: (id) => {
        setPickerFor(null);
        uploadFor.current = id;
        filePicker.current?.open();
      },
    }),
    [projectId],
  );
  const cropped = React.useCallback(
    (picture: Blob): void => {
      const id = uploadFor.current;
      if (id !== null) void conversationRuntime.uploadAvatar(projectId, id, picture);
    },
    [projectId],
  );

  /**
   * Delete the Agent the dialog asks about, keeping the dialog open until
   * the attempt is over.
   * @param event - The press on the dialog's delete; kept from closing it.
   */
  const confirmDelete = React.useCallback(
    (event: React.MouseEvent): void => {
      event.preventDefault();
      const id = deleting;
      if (id === null) return;
      void trackDelete(id, conversationRuntime.remove(projectId, id)).finally(() => {
        setDeleting((d) => (d === id ? null : d));
      });
    },
    [deleting, projectId, trackDelete],
  );

  const editing = dialog?.mode === 'edit' ? rows?.find((r) => r.id === dialog.id) : undefined;
  // A new Agent's default colour is the server's to choose; the preview picks
  // it the same way, from the Agent it will sit above.
  const nextColor: AgentAvatarColor = agentAvatarColorAbove(rows?.[0]?.avatarColor);
  const deletingRow = deleting === null ? undefined : rows?.find((r) => r.id === deleting);

  return (
    <nav data-testid='agent-rail' className='flex h-full w-14 shrink-0 flex-col border-e border-border'>
      <div className='flex shrink-0 items-center justify-center border-b border-border' style={BAR_BOX}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={null}
              size={null}
              data-testid='rail-new'
              aria-label={t('chat.agent.new')}
              onClick={() => setDialog({ mode: 'create' })}
              className='size-[var(--avatar-md)] rounded-full border border-dashed border-border text-muted-foreground hover-enabled:border-active-border hover-enabled:text-foreground'
            >
              <Plus className='size-[18px]' />
            </Button>
          </TooltipTrigger>
          <TooltipContent side='right'>{t('chat.agent.new')}</TooltipContent>
        </Tooltip>
      </div>
      <div ref={scrollerRef} className='flex min-h-0 flex-1 flex-col'>
        <ScrollArea className='min-h-0 flex-1' viewportRef={viewport} viewportClassName='py-1'>
          {rows === undefined && !failed ? (
            [0, 1, 2].map((i) => (
              <div key={i} data-testid='rail-skeleton' className='flex h-12 items-center justify-center'>
                <Skeleton className='size-[var(--avatar-lg)] rounded-full' />
              </div>
            ))
          ) : (
            <DndContext accessibility={DND_ACCESSIBILITY} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                {(rows ?? []).map((row) => (
                  <AgentRailItem
                    key={row.id}
                    row={row}
                    selected={row.id === currentId}
                    mark={marks.get(row.id)}
                    away={away.has(row.id)}
                    pickerOpen={pickerFor === row.id}
                    actions={actions}
                  />
                ))}
              </SortableContext>
            </DndContext>
          )}
          <div ref={sentinelRef} />
        </ScrollArea>
      </div>
      {dialog === null ? (
        <AvatarFilePicker ref={filePicker} projectId={projectId} onCropped={cropped} />
      ) : dialog.mode === 'edit' && editing === undefined ? null : (
        <AgentDialog
          key={dialog.mode === 'edit' ? dialog.id : 'create'}
          projectId={projectId}
          projectName={projectName}
          editing={editing}
          color={nextColor}
          onClose={() => setDialog(null)}
        />
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent data-testid='delete-dialog'>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {withNames(t, 'chat.agent.deleteTitle', { name: deletingRow?.title ?? t('chat.agent.untitled') })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('chat.conversation.deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('chat.conversation.deleteCancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant='destructive'
              data-testid='delete-confirm'
              loading={deleting !== null && deletesOut.isPending(deleting)}
              onClick={confirmDelete}
            >
              {t('chat.conversation.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </nav>
  );
}
