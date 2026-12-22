// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { NodeOccupantsContext } from '@web/spaces/canvas/nodes/_shared/node-occupants-context';
import { NodeOccupantTags } from '@web/spaces/canvas/nodes/_shared/NodeOccupantTags';
import { NodeHeader } from '@web/spaces/canvas/nodes/_shared/NodeHeader';
import {
  NodeResolutionBadge,
  type NodeResolution,
} from '@web/spaces/canvas/nodes/_shared/NodeResolutionBadge';
import { NodeShell } from '@web/spaces/canvas/nodes/_shared/NodeShell';
import { ZoomCounterScaled } from '@web/spaces/canvas/nodes/_shared/ZoomCounterScaled';
import type { Modality } from '@web/data/yjs/node-view';

interface ContentNodeFrameProps {
  /** Modality, selecting the header icon and the name shown when the node has none. */
  modality: Modality;
  /** Current node name (blank → modality label). */
  name?: string;
  selected?: boolean;
  locked?: boolean;
  /** Commit a rename — pre-bound to this node's id by the ReactFlow wrapper. */
  onRename?: (name: string) => void;
  /** Extra classes for the shell (per-modality sizing). */
  className?: string;
  /** Stable test id for the shell root, per type node. */
  testId?: string;
  /**
   * Intrinsic media resolution (image/video only); when set, a pixel-size
   * badge mirrors the name header at the card's top-right. Omit / undefined
   * (empty node, or media not yet loaded) → no badge.
   */
  resolution?: NodeResolution;
  /**
   * A control over the card's top-right corner, where image and video show
   * their size: the text node's full-screen button (inner#2115). Shown while
   * the pointer is on the node; left out when a size badge holds the corner.
   */
  cornerAction?: React.ReactNode;
  /** A badge beside the size in the top-right corner: a draft's days left (inner#2410, inner#2425). */
  headerBadge?: React.ReactNode;
  /** The modality body rendered inside the shell. */
  children: React.ReactNode;
}

/**
 * Shared frame for the 6 content modalities: the always-on name header
 * (icon + editable name, fixed size, left-aligned) above the node body
 * shell. Extracted so every content node composes the header + shell the
 * same way and the rename plumbing lives in one place. The annotation
 * sticky (its own header) and the group container do not use this frame.
 *
 * A locked node's name is frozen: the name is on-canvas content (a header
 * label edited inline), so lock gates rename like every canvas/whiteboard tool
 * (tldraw / Miro / FigJam) — decision 2026-06-20, reversing the 2026-06-17
 * "name is metadata" carve-out. Canvas-wide viewer/commenter read-only is a
 * separate, not-yet-plumbed concern (no role context in the canvas body).
 * @param root0 - Content node frame props.
 * @param root0.modality - Node modality, selecting the header icon + label.
 * @param root0.name - Current node name (blank → modality label fallback).
 * @param root0.selected - Whether the node is selected, tinting the shell border.
 * @param root0.locked - Whether the node is locked; drives the shell lock indicator AND freezes the name.
 * @param root0.onRename - Commit a rename, pre-bound to this node's id.
 * @param root0.className - Extra classes merged onto the shell (sizing).
 * @param root0.testId - Stable test id for the shell root.
 * @param root0.resolution - Intrinsic media resolution; renders the top-right pixel-size badge when set.
 * @param root0.headerBadge - Drawn before the size in the top-right corner.
 * @param root0.cornerAction - A control over the card's top-right corner when no size badge holds it.
 * @param root0.children - The modality body rendered inside the shell.
 * @returns The header-over-shell content node frame.
 */
export function ContentNodeFrame({
  modality,
  name,
  selected,
  locked,
  onRename,
  className,
  testId,
  resolution,
  headerBadge,
  cornerAction,
  children,
}: ContentNodeFrameProps): React.JSX.Element {
  // The name header floats in an absolutely-positioned anchor pinned just above
  // the card's top-left, counter-scaled by the canvas zoom so it keeps a
  // constant screen size. Taking it out of flow makes the frame's in-flow box
  // the card alone, which centres the wrapper's Left/Right connection handles on
  // the card body. The bottom padding is the (constant) gap to the card.
  //
  // The resolution badge (image/video only) is a MIRROR anchor pinned to the
  // card's top-RIGHT, counter-scaled from `origin-bottom-right` so it stays
  // glued to the card's right corner at every zoom. It must be its OWN
  // corner-pinned anchor, NOT a right item in a full-width row: a full-width row
  // has a constant screen width while the card's screen width scales with zoom,
  // so at >100% the badge would land mid-card and at <100% it would spill past
  // the right edge (#1616).
  // At 100% the name is stopped short of the badge (`sharesLine` below). Below
  // 100% the two constant-size labels can still overlap, because the card
  // shrinks under them while they do not; that is accepted (user, 2026-07-06)
  // — low zoom is for overview / moving nodes, not editing, so a corner-pinned
  // badge matters more than the overlap.
  const occupants = React.useContext(NodeOccupantsContext);
  const badgeShown = resolution !== undefined || headerBadge !== undefined;
  const t = useTranslation();
  const nodeId = React.useContext(NodeIdContext);
  // A Replace waiting on its request (inner#2329): the node says so until the new content lands or the replacement
  // fails, as the approved demo draws it.
  const replacing = useCanvasSession((s) => nodeId !== null && s.replacingNodeIds.includes(nodeId));
  return (
    // `group/media`: the media's full-screen button shows while the pointer is on the node.
    <div className='group/media relative'>
      <ZoomCounterScaled
        testId='node-header-anchor'
        className='absolute bottom-full inset-s-0 origin-bottom-left pb-1'
      >
        {/* Inside this anchor, not on the render root: the root's top edge is
            the card's top edge, so an `absolute bottom-full` row hung there
            lands on the same line as the name (measured 2026-08-25). The 4px
            inset matches `NodeHeader`'s own `px-1`. */}
        <NodeOccupantTags userIds={occupants} indentPx={4} />
        <NodeHeader
          modality={modality}
          name={name}
          selected={selected}
          locked={locked}
          onRename={onRename}
          sharesLine={badgeShown}
        />
      </ZoomCounterScaled>
      {badgeShown && (
        <ZoomCounterScaled
          testId='node-resolution-anchor'
          className='absolute bottom-full inset-e-0 flex origin-bottom-right items-center gap-1 pb-1'
        >
          {headerBadge}
          {resolution && (
            <NodeResolutionBadge
              width={resolution.width}
              height={resolution.height}
              selected={selected}
            />
          )}
        </ZoomCounterScaled>
      )}
      {!badgeShown && cornerAction ? (
        <ZoomCounterScaled
          testId='node-corner-anchor'
          // A 24px control centred on the 16px name row that sits 4px above.
          className='absolute bottom-full inset-e-0 flex origin-bottom-right'
        >
          {cornerAction}
        </ZoomCounterScaled>
      ) : null}
      <NodeShell
        selected={selected}
        locked={locked}
        className={cn('w-72', className)}
        testId={testId}
      >
        {children}
        {replacing ? (
          <DirectionRegion
            dir='interface'
            data-testid='node-replacing'
            className='absolute inset-x-0 bottom-0 border-t border-border bg-card px-2 py-1 text-xs text-muted-foreground'
          >
            {t('canvas.replaceContent.pending')}
          </DirectionRegion>
        ) : null}
      </NodeShell>
    </div>
  );
}
