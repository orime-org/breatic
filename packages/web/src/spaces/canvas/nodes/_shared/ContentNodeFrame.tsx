// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { DirectionRegion, useInterfaceDirection } from '@web/components/DirectionRegion';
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
import { ABOVE_CARD } from '@web/spaces/canvas/nodes/_shared/above-card';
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
   * badge mirrors the name header over the card's end corner. Omit / undefined
   * (empty node, or media not yet loaded) → no badge.
   */
  resolution?: NodeResolution;
  /**
   * A control over the card's end corner, where image and video show
   * their size: the text node's full-screen button (inner#2115). Shown while
   * the pointer is on the node; left out when a size badge holds the corner.
   */
  cornerAction?: React.ReactNode;
  /** A badge beside the size over the end corner: a draft's days left (inner#2410, inner#2425). */
  headerBadge?: React.ReactNode;
  /** The modality body rendered inside the shell. */
  children: React.ReactNode;
}

/**
 * Shared frame for the 6 content modalities: the always-on name header
 * (icon + editable name, fixed size, at the start corner) above the node
 * body shell. Extracted so every content node composes the header + shell the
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
 * @param root0.resolution - Intrinsic media resolution; renders the pixel-size badge over the card's end corner when set.
 * @param root0.headerBadge - Drawn before the size over the end corner.
 * @param root0.cornerAction - A control over the card's end corner when no size badge holds it.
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
  // the card's top corner at the side the interface starts from (the canvas
  // itself always runs left to right, inner#2466), counter-scaled by the canvas zoom so it keeps a
  // constant screen size. Taking it out of flow makes the frame's in-flow box
  // the card alone, which centres the wrapper's Left/Right connection handles on
  // the card body. The bottom padding is the (constant) gap to the card.
  //
  // The resolution badge (image/video only) sits at the other end of the same line, which is exactly as wide as the
  // card on screen at every zoom, so the badge keeps to the card's other corner (#1616). Both labels hold their screen
  // size while the card shrinks under them, so below some zoom they no longer fit side by side: the line then wraps the
  // size onto a second one and clips it away, and the name, which tells nodes apart, stays whole (inner#2467). A
  // header badge is a control, so the size goes before it does and the name gives way to it, down to 96px; only on a
  // card too narrow for both is the badge clipped away too.
  const occupants = React.useContext(NodeOccupantsContext);
  const corner = ABOVE_CARD[useInterfaceDirection()];
  const badged = headerBadge !== undefined;
  const badgeShown = resolution !== undefined || badged;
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
        // The line's empty middle belongs to the canvas; its labels take the pointer back.
        className='pointer-events-none absolute bottom-full inset-s-0 origin-bottom-left pb-1'
        spans
      >
        {/* Inside this anchor, not on the render root: the root's top edge is
            the card's top edge, so an `absolute bottom-full` row hung there
            lands on the same line as the name (measured 2026-08-25). The 4px
            inset matches `NodeHeader`'s own `px-1`. */}
        <DirectionRegion dir='interface'>
          <NodeOccupantTags userIds={occupants} indentPx={4} />
          <div data-testid='node-label-line' className='flex h-4 flex-wrap justify-end gap-x-1 overflow-y-clip'>
            <div className={badged ? 'flex h-4 min-w-0 max-w-full grow flex-wrap justify-end gap-x-1 overflow-y-clip' : 'contents'}>
              <div className={cn('pointer-events-auto me-auto', badged ? 'min-w-0 max-w-max grow basis-24' : 'shrink-0')}>
                <NodeHeader
                  modality={modality}
                  name={name}
                  selected={selected}
                  locked={locked}
                  onRename={onRename}
                  sharesLine={badgeShown}
                />
              </div>
              {badged ? <div className='pointer-events-auto shrink-0'>{headerBadge}</div> : null}
            </div>
            {resolution === undefined ? null : (
              <div className='pointer-events-auto shrink-0'>
                <NodeResolutionBadge width={resolution.width} height={resolution.height} selected={selected} />
              </div>
            )}
          </div>
        </DirectionRegion>
      </ZoomCounterScaled>
      {!badgeShown && cornerAction ? (
        <ZoomCounterScaled
          testId='node-corner-anchor'
          // A 24px control centred on the 16px name row that sits 4px above.
          className={cn('absolute bottom-full flex', corner.end)}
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
