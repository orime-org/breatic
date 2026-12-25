// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useSortable } from '@dnd-kit/sortable';
import { Ellipsis, Laptop, Loader2, Pencil, Smile, Trash2 } from 'lucide-react';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@web/components/ui/context-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { Popover, PopoverAnchor, PopoverContent } from '@web/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import type { ConversationOnTheWire } from '@web/data/api/chat';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import type { AgentMark } from '@web/pages/project/chat/use-agent-marks';
import { AgentAvatar } from '@web/features/agent-profile/AgentAvatar';
import { AvatarPicker } from '@web/pages/project/chrome/agent-rail/AvatarPicker';
import { ROLE_NAME_KEY } from '@web/features/agent-profile/agent-role';

/** What a menu row asks for. */
export type AgentMenuAction = 'edit' | 'avatar' | 'delete';

/** What the rail does for one of its Agents; one stable object for every row. */
export interface AgentRailActions {
  select: (id: string) => void;
  /** A menu row was chosen, once its menu has closed. */
  menu: (action: AgentMenuAction, id: string) => void;
  pickerOpenChange: (id: string, open: boolean) => void;
  emoji: (id: string, emoji: string | null) => void;
  random: (id: string, current: string | undefined) => void;
  upload: (id: string) => void;
}

/** The words of each mark, for the tooltip. */
const MARK_TEXT_KEY: Readonly<Record<AgentMark, string>> = {
  running: 'chat.agent.status.running',
  awaiting: 'chat.agent.status.awaiting',
  unread: 'chat.agent.status.unread',
};

interface AgentRailItemProps {
  row: ConversationOnTheWire;
  selected: boolean;
  mark: AgentMark | undefined;
  /** It is local and its computer is not connected. */
  away: boolean;
  /** The avatar picker is open on this Agent. */
  pickerOpen: boolean;
  actions: AgentRailActions;
}

/**
 * The mark on an avatar's corner, ringed in the rail's own colour so it
 * stands off the avatar's edge.
 * @param root0 - The component props.
 * @param root0.mark - What the Agent is doing.
 * @param root0.above - Whether it stands on the upper corner, the lower one being the local badge's.
 * @returns The mark.
 */
function StatusMark({ mark, above }: { mark: AgentMark; above: boolean }): React.JSX.Element {
  return (
    <span
      data-testid='status-mark'
      data-mark={mark}
      className={cn(
        'pointer-events-none absolute -inset-e-0.5 flex size-3.5 items-center justify-center rounded-full bg-background p-0.5',
        above ? '-top-0.5' : '-bottom-0.5',
      )}
    >
      {mark === 'running' ? (
        // A 2px arc at the mark's 10px, as heavy as the solid dots beside it;
        // `absoluteStrokeWidth` scales by `size`, so the size is given there.
        <Loader2 aria-hidden size={10} strokeWidth={2} absoluteStrokeWidth className='animate-spin text-status-success' />
      ) : (
        <span className={cn('size-full rounded-full', mark === 'awaiting' ? 'bg-status-warning' : 'bg-status-info')} />
      )}
    </span>
  );
}

/**
 * The badge of an Agent that runs on one of the user's computers (inner#2487).
 * @param root0 - The component props.
 * @param root0.away - Whether that computer is not connected.
 * @returns The badge.
 */
function LocalBadge({ away }: { away: boolean }): React.JSX.Element {
  return (
    <span
      data-testid='local-badge'
      data-away={away ? 'true' : undefined}
      className={cn(
        'pointer-events-none absolute -bottom-0.5 -inset-e-0.5 flex size-4 items-center justify-center rounded-full border border-border bg-background',
        away && 'text-foreground-disabled',
      )}
    >
      <Laptop aria-hidden className='size-2.5' />
    </span>
  );
}

/**
 * One Agent on the rail (inner#2250): its avatar, which switches to it and is
 * dragged to reorder; its name, status and role on hover; its menu on a right
 * click or from the "more" button beside it; and the avatar picker anchored
 * to it.
 * @param root0 - The component props.
 * @param root0.row - The Agent.
 * @param root0.selected - It is the one on screen.
 * @param root0.mark - What it is doing, if anything.
 * @param root0.away - It is local and its computer is not connected.
 * @param root0.pickerOpen - Its avatar picker is open.
 * @param root0.actions - What the rail does for it.
 * @returns The row.
 */
function AgentRailItemInner({ row, selected, mark, away, pickerOpen, actions }: AgentRailItemProps): React.JSX.Element {
  const t = useTranslation();
  // `attributes` is left out, as on the Space tabs: the drag is the pointer's
  // only, and its keyboard role and description would describe a gesture the
  // rail does not offer.
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: row.id });
  // Which row was chosen, acted on once the menu has closed: a dialog or a
  // popover opened from `onSelect` opens into a press that is still finishing
  // and into a focus trap still playing its exit, as the canvas node menu notes.
  const chose = React.useRef<AgentMenuAction | null>(null);
  /**
   * Act on the row chosen, once its menu has closed.
   * @param event - The menu's close; kept from handing focus back when a row was chosen.
   */
  const afterMenu = (event: Event): void => {
    const what = chose.current;
    if (what === null) return;
    chose.current = null;
    event.preventDefault();
    actions.menu(what, row.id);
  };
  /**
   * The menu's rows, the same in the right-click menu and the "more" menu.
   * @param Item - That menu's row component.
   * @param Separator - That menu's separator, which sets Delete apart.
   * @returns The rows.
   */
  const rows = (
    Item: typeof ContextMenuItem | typeof DropdownMenuItem,
    Separator: typeof ContextMenuSeparator | typeof DropdownMenuSeparator,
  ): React.JSX.Element => (
    <>
      <Item data-testid='rail-menu-edit' onSelect={() => (chose.current = 'edit')}>
        <Pencil />
        {t('chat.agent.menu.edit')}
      </Item>
      <Item data-testid='rail-menu-avatar' onSelect={() => (chose.current = 'avatar')}>
        <Smile />
        {t('chat.agent.menu.avatar')}
      </Item>
      <Separator />
      <Item data-testid='rail-menu-delete' className='text-status-error-foreground' onSelect={() => (chose.current = 'delete')}>
        <Trash2 />
        {t('chat.agent.menu.delete')}
      </Item>
    </>
  );
  const local = row.runsOn === 'local';
  const emoji = row.avatar.kind === 'emoji' ? row.avatar.emoji : undefined;

  return (
    <div
      ref={setNodeRef}
      data-testid='rail-item'
      data-id={row.id}
      data-selected={selected ? 'true' : undefined}
      className='group/agent relative flex h-12 w-full shrink-0 items-center justify-center'
      style={{
        transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined,
        transition,
        zIndex: isDragging ? 1 : undefined,
      }}
    >
      <span
        aria-hidden
        className={cn(
          'absolute inset-s-0 top-1/2 w-1 -translate-y-1/2 rounded-e-full bg-foreground transition-all',
          selected ? 'h-8' : 'h-0 group-hover/agent:h-3',
        )}
      />
      <Popover open={pickerOpen} onOpenChange={(open) => actions.pickerOpenChange(row.id, open)}>
        <PopoverAnchor asChild>
          <span className='relative inline-flex'>
            <ContextMenu>
              <Tooltip disableHoverableContent>
                <ContextMenuTrigger asChild>
                  <TooltipTrigger asChild>
                    <Button
                      variant={null}
                      size={null}
                      data-testid='rail-avatar'
                      aria-current={selected ? 'true' : undefined}
                      {...listeners}
                      onClick={() => actions.select(row.id)}
                      className={cn(
                        'rounded-full border p-0.5',
                        selected ? 'border-active-border' : 'border-transparent',
                        isDragging ? 'cursor-grabbing' : 'cursor-pointer',
                      )}
                    >
                      <AgentAvatar avatar={row.avatar} name={row.title} color={row.avatarColor} size='lg' uploading={row.uploadingAvatar} />
                    </Button>
                  </TooltipTrigger>
                </ContextMenuTrigger>
                {/* Portalled: the rail scrolls, and its edge would cut the tip off. */}
                <TooltipContent side='right' portal className='flex flex-col gap-0.5'>
                  <span className='font-medium'><bdi>{row.title ?? t('chat.agent.untitled')}</bdi></span>
                  {mark === undefined ? null : <span data-testid='tip-status'>{t(MARK_TEXT_KEY[mark])}</span>}
                  <span className='opacity-70'>{t(ROLE_NAME_KEY[row.role.template])}</span>
                  {local ? <span className='opacity-70'>{away ? t('chat.agent.home.localAway') : t('chat.agent.home.local')}</span> : null}
                </TooltipContent>
              </Tooltip>
              <ContextMenuContent onCloseAutoFocus={afterMenu}>{rows(ContextMenuItem, ContextMenuSeparator)}</ContextMenuContent>
            </ContextMenu>
            {local ? <LocalBadge away={away} /> : null}
            {mark === undefined ? null : <StatusMark mark={mark} above={local} />}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant={null}
                  size={null}
                  data-testid='rail-more'
                  aria-label={t('chat.agent.more')}
                  // A 24px target around the 16px circle, inside the rail's
                  // edge so the rail never scrolls sideways to show it.
                  className={cn(
                    'absolute -inset-e-1 -top-1 flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover-enabled:text-foreground group-hover/agent:opacity-100 data-[state=open]:opacity-100',
                    isDragging && 'invisible',
                  )}
                >
                  <span className='flex size-4 items-center justify-center rounded-full border border-border bg-popover'>
                    <Ellipsis className='size-3' />
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side='right' align='start' onCloseAutoFocus={afterMenu}>
                {rows(DropdownMenuItem, DropdownMenuSeparator)}
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </PopoverAnchor>
        <PopoverContent side='right' align='start'>
          <AvatarPicker
            current={emoji}
            onEmoji={(next) => actions.emoji(row.id, next)}
            onRandom={() => actions.random(row.id, emoji)}
            onReset={() => actions.emoji(row.id, null)}
            onUpload={() => actions.upload(row.id)}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

export const AgentRailItem = React.memo(AgentRailItemInner);
