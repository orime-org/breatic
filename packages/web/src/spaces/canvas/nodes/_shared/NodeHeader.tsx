// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Lock } from 'lucide-react';

import { MAX_NODE_NAME_LEN } from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { cn } from '@web/lib/utils';
import {
  MODALITY_ICONS,
  modalityName,
} from '@web/spaces/canvas/nodes/_shared/modality';
import { useInlineRename } from '@web/spaces/canvas/nodes/_shared/use-inline-rename';
import type { Modality } from '@web/data/yjs/node-view';

interface NodeHeaderProps {
  modality: Modality;
  /** Current node name; blank falls back to the modality label. */
  name?: string;
  /** Selected — the name (and icon) deepen/brighten to mark the active node. */
  selected?: boolean;
  /** Viewer or commenter mode — the name is read-only. */
  readOnly?: boolean;
  /** Locked — a lock follows the name, and the name is frozen (no inline edit). */
  locked?: boolean;
  /** Commit a rename (Enter / blur with a non-blank value); omit for a display-only header. */
  onRename?: (name: string) => void;
  /** Something shares this line at the other end, so the name stops short of it. */
  sharesLine?: boolean;
}

/**
 * How wide the name row may get.
 *
 * `full` is for a header with that line to itself: a long name runs on to
 * 256px and truncates there, 32px short of the 288px node. `shared` stops
 * further short, because the resolution badge sits at the same line's other
 * end and leaves the line when the name takes its room: with the stop, both
 * show at 100% however long the name is.
 *
 * Where it stops comes off the widest badge rather than a guess. Measured in
 * the app's own Inter 12px: `7680×4320` is 75.03px, and a four-digit-square
 * panorama — wider than anything sold — is 85.77px. The badge is flush with
 * that end of a 288px node, so a 192px name row ends 10px clear of even the panorama.
 */
const NAME_WIDTH = {
  full: 'max-w-[16rem]',
  shared: 'max-w-[12rem]',
} as const;

/**
 * The node name header rendered above a content node's body: a fixed-size
 * row of the modality icon + the editable name, and a lock on a locked node: a
 * picture or words would cover one drawn on the body. Double-click the name to
 * edit inline; Enter or blur commits a non-blank value, Escape cancels.
 * Pure presentational — the parent wires `onRename` to the Yjs write.
 * @param root0 - Node header props.
 * @param root0.modality - The node modality (selects the icon).
 * @param root0.name - The current node name (blank → modality label).
 * @param root0.selected - Whether the node is selected; deepens/brightens the name + icon.
 * @param root0.readOnly - Viewer or commenter mode; disables editing.
 * @param root0.locked - Whether the node is locked; draws the lock after the name and freezes the name (no inline edit).
 * @param root0.onRename - Called with the new name on commit.
 * @param root0.sharesLine - Whether the resolution badge shares this line.
 * @returns The node name header element.
 */
export function NodeHeader({
  modality,
  name,
  selected = false,
  readOnly = false,
  locked = false,
  onRename,
  sharesLine = false,
}: NodeHeaderProps): React.JSX.Element {
  const Icon = MODALITY_ICONS[modality];
  const display = name && name.length > 0 ? name : modalityName(modality);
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
    readOnly,
    locked,
    maxLength: MAX_NODE_NAME_LEN,
    onRename,
  });

  return (
    <DirectionRegion
      dir='interface'
      data-testid='node-header'
      // Selected names deepen (light) / brighten (dark) to mark the active node;
      // the icon follows via `currentColor`. Unselected names dim to mid grey so
      // only the active one stands out — a cue that survives low zoom where the
      // selection border is thinned (canvas-nodes design §5.1).
      className={cn(
        'flex items-center gap-1.5 px-1 text-xs',
        sharesLine ? NAME_WIDTH.shared : NAME_WIDTH.full,
        selected ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Icon className='h-4 w-4 shrink-0 opacity-70' aria-hidden='true' />
      {editing ? (
        <input
          dir='auto'
          placeholder=''
          autoComplete='off'
          ref={inputRef}
          data-testid='node-header-input'
          value={draft}
          maxLength={MAX_NODE_NAME_LEN}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={blur}
          onKeyDown={onKeyDown}
          onCompositionEnd={onCompositionEnd}
          // Borderless edit field matching the project-title editor
          // (TitleEditable): no input chrome box, just a subtle muted fill;
          // width follows the content length (`field-sizing`) up to the cap.
          // `nodrag` lets a pointer press select text instead of dragging the
          // node (the input only renders while editing, so it's always safe).
          // `-mx-1` cancels the offset of the `px-1` padding so the text stays
          // at the same x as the static span — entering edit must not shift the
          // name sideways (the fill still gets its breathing room from px-1).
          className='nodrag -mx-1 min-w-[3rem] max-w-full rounded-content-xs border-0 bg-muted px-1 text-foreground outline-none [field-sizing:content]'
        />
      ) : (
        <span
          data-testid='node-header-name'
          dir='auto'
          onDoubleClick={startEdit}
          className='min-w-0 flex-1 truncate'
        >
          {displayName}
        </span>
      )}
      {locked ? <Lock className='h-3 w-3 shrink-0' data-testid='node-lock-indicator' aria-hidden='true' /> : null}
    </DirectionRegion>
  );
}
