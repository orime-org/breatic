// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Lock } from 'lucide-react';

import { MAX_NODE_NAME_LEN } from '@breatic/shared';

import { DirectionRegion, useInterfaceDirection } from '@web/components/DirectionRegion';
import { cn } from '@web/lib/utils';
import { useTranslation } from '@web/i18n/use-translation';
import {
  groupBackgroundStyle,
  groupBorderStyle,
} from '@web/spaces/canvas/group-background';
import { useInlineRename } from '@web/spaces/canvas/nodes/_shared/use-inline-rename';
import { NodeOccupantsContext } from '@web/spaces/canvas/nodes/_shared/node-occupants-context';
import { NodeOccupantTags } from '@web/spaces/canvas/nodes/_shared/NodeOccupantTags';
import { ABOVE_CARD } from '@web/spaces/canvas/nodes/_shared/above-card';
import { ZoomCounterScaled } from '@web/spaces/canvas/nodes/_shared/ZoomCounterScaled';
import type { GroupNodeView } from '@web/data/yjs/node-view';


interface GroupNodeProps {
  data: GroupNodeView;
  selected?: boolean;
  /**
   * Generic node prop carried by the registry — the same value as `data.locked`
   * for a group. The group reads `data.locked` directly (lock indicator + name
   * freeze), so this duplicate prop is unused here.
   */
  locked?: boolean;
  /** Commit a rename, pre-bound to this group's id by the ReactFlow wrapper. */
  onRename?: (name: string) => void;
}

/**
 * Group container node — a canvas region that holds other nodes (model
 * revision 2026-06-15: group is a core feature). A dashed, optionally tinted
 * container with a name label above it; double-click the name to rename
 * inline (Enter / blur commits, Escape cancels — the shared node-name editor).
 * The group owns its authoritative size (stored width/height, user-resizable via
 * the GroupResizer; group redesign 2026-06-23) and fills the ReactFlow wrapper;
 * members are independent nodes drawn on top, not re-rendered here.
 * @param root0 - Group node props.
 * @param root0.data - Group view (name + container tint + child ids).
 * @param root0.selected - Whether the group is selected, tinting its border.
 * @param root0.onRename - Called with the new name on a committed rename.
 * @returns The group container element.
 */
export const GroupNode = React.memo(function GroupNode({
  data,
  selected,
  onRename,
}: GroupNodeProps): React.JSX.Element {
  const occupants = React.useContext(NodeOccupantsContext);
  const direction = useInterfaceDirection();
  // Subscribes to a language switch, so an unnamed group's name follows it.
  const t = useTranslation();
  const display =
    data.name && data.name.length > 0 ? data.name : t('canvas.defaultName.group');
  const background = groupBackgroundStyle(data.backgroundColor);
  // A tinted group carries its hue on the dashed border too (#1549
  // calibration: dark-mode tints alone are hard to tell apart). The color
  // travels through a local CSS variable + a static arbitrary class rather
  // than an inline `border-color` (a shorthand jsdom's cssstyle drops when
  // fed var(), and a class keeps the selected state on the normal cascade).
  const borderToken = selected
    ? undefined
    : groupBorderStyle(data.backgroundColor);
  const {
    editing,
    displayName,
    draft,
    inputRef,
    startEdit,
    setDraft,
    blur,
    onKeyDown,
    onCompositionEnd,
  } = useInlineRename({
    current: display,
    // A locked group's name is frozen with its structure (decision 2026-06-20).
    locked: data.locked,
    maxLength: MAX_NODE_NAME_LEN,
    onRename,
  });

  return (
    <div
      data-testid='group-node'
      data-selected={selected ? 'true' : 'false'}
      style={
        background || borderToken
          ? ({
            ...(background ? { backgroundColor: background } : {}),
            ...(borderToken ? { '--group-tint-border': borderToken } : {}),
          } as React.CSSProperties)
          : undefined
      }
      className={cn(
        // Fill the ReactFlow wrapper, which has the Group's stored size, and
        // declare no minimum: drawn larger than stored, a small Group would
        // cover what stands beside it. The border
        // reuses the node shell's treatment (NodeShell): node radius + the
        // same 3-state colours, kept dashed to read as a container — the group
        // does not invent its own border line / radius. ReactFlow's built-in
        // `.react-flow__node-group` border / background / padding is suppressed
        // in index.css so only this renders.
        'relative size-full rounded-sm border border-dashed transition-colors',
        selected
          ? 'border-status-selected'
          : borderToken
            ? 'border-[color:var(--group-tint-border)]'
            : 'border-border hover:border-foreground-disabled',
      )}
    >
      {/* A locked group shows a lock badge so the frozen structure reads at a
          glance (the group-lock menu toggles it). */}
      {data.locked ? (
        <div
          aria-hidden='true'
          data-testid='group-lock-indicator'
          className='absolute inset-e-1 top-1 rounded-full bg-muted p-0.5 text-muted-foreground'
        >
          <Lock className='h-3 w-3' />
        </div>
      ) : null}
      {/* Name floats above the corner the interface starts from, counter-scaled
          by zoom so it stays a constant screen size — mirrors the node name
          header. */}
      <ZoomCounterScaled className={cn('absolute bottom-full pb-1', ABOVE_CARD[direction].start)}>
        {/* No inset here: the group's name carries no horizontal padding of
            its own, so the tags line up with it at zero. */}
        <DirectionRegion dir='interface'>
          <NodeOccupantTags userIds={occupants} indentPx={0} />
          {editing ? (
            <input
              dir='auto'
              placeholder=''
              autoComplete='off'
              ref={inputRef}
              data-testid='group-name-input'
              value={draft}
              maxLength={MAX_NODE_NAME_LEN}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={blur}
              onKeyDown={onKeyDown}
              onCompositionEnd={onCompositionEnd}
              // `nodrag` lets a pointer press select text instead of dragging the
              // group; the input only renders while editing, so it's always safe.
              // `-mx-1` cancels the `px-1` padding so entering edit doesn't
              // shift the name sideways — the fill still gets its breathing room
              // from `px-1`. `min-w-[3rem]` keeps a usable edit target for a very
              // short / empty name. Both match NodeHeader (the node-name rename).
              className='nodrag -mx-1 block min-w-[3rem] max-w-[180px] rounded-content-xs border-0 bg-muted px-1 text-xs text-foreground outline-none [field-sizing:content]'
            />
          ) : (
            <div
              data-testid='group-name'
              dir='auto'
              onDoubleClick={startEdit}
              // Selected groups deepen/brighten their name (same rule as node
              // names, canvas-nodes design §5.1) so the active group reads at a
              // glance when its dashed border is zoom-thinned.
              className={cn(
                'block max-w-[180px] truncate text-xs',
                selected ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {displayName}
            </div>
          )}
        </DirectionRegion>
      </ZoomCounterScaled>
    </div>
  );
});
