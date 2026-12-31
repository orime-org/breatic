// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Writing a planned move, and planning one from the document alone. */

import { readNodePlacements, resizeGroup, setNodeParent, setNodePosition } from '@web/data/yjs/canvas-space';
import { planGroupDrag, type DragNode, type GroupDragOps } from '@web/spaces/canvas/group-drag';
import { footprintOf } from '@web/spaces/canvas/lib/place-flow';

/**
 * Write what a move planned; the caller makes it one undo step.
 * @param projectId - The Project.
 * @param spaceId - The canvas.
 * @param ops - The planned writes.
 */
export function writeMove(projectId: string, spaceId: string, ops: GroupDragOps): void {
  for (const r of ops.reparents) setNodeParent(projectId, spaceId, r.id, r.parentId, r.position);
  for (const p of ops.positions) setNodePosition(projectId, spaceId, p.id, p.position, p.parentId);
  for (const e of ops.expansions) resizeGroup(projectId, spaceId, e.groupId, e.position, e.width, e.height);
}

/**
 * Plan putting nodes somewhere else on a canvas nobody has on screen, as a
 * drag to the same places would: a Group brings its members, and a node joins
 * or leaves a Group by where it ends.
 * @param projectId - The Project.
 * @param spaceId - The canvas.
 * @param nodes - The canvas's nodes, for what Group each is in and which Groups are locked.
 * @param to - Where each moved node goes, by id, in canvas coordinates.
 * @returns The writes.
 */
export function planMoveTo(
  projectId: string,
  spaceId: string,
  nodes: readonly { id: string; parentId?: string; data: object }[],
  to: ReadonlyMap<string, { x: number; y: number }>,
): GroupDragOps {
  const placements = new Map(readNodePlacements(projectId, spaceId).map((one) => [one.id, one]));
  const after = nodes.flatMap(({ id, parentId, data }): DragNode[] => {
    const place = placements.get(id);
    if (place === undefined) return [];
    const group = parentId === undefined ? undefined : placements.get(parentId);
    const groupTo = parentId === undefined ? undefined : to.get(parentId);
    const carried = group === undefined || groupTo === undefined ? place : { x: place.x + groupTo.x - group.x, y: place.y + groupTo.y - group.y };
    return [{
      id,
      type: place.type,
      ...(parentId === undefined ? {} : { parentId }),
      absPos: to.get(id) ?? { x: carried.x, y: carried.y },
      size: footprintOf(place, () => undefined),
      locked: (data as { locked?: unknown }).locked === true,
    }];
  });
  return planGroupDrag(after.filter((node) => to.has(node.id)), after);
}
