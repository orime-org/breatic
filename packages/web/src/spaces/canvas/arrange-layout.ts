// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Arranging a selection into a grid, a row or a column (inner#2226), or along
 * its links (`arrange-flow.ts`): which nodes move as one unit, where each
 * lands, how a selected Group fits its arranged members, and the canvas as it
 * stands afterwards for the drag-stop planner. Grid, row and column steps
 * follow the multi-file drop (`drop-layout.ts`), so arranged nodes sit as far
 * apart as dropped ones and keep their task counts visible.
 */

import { COUNTS_PX, GAP_PX } from '@web/spaces/canvas/drop-layout';
import { rectOf, type DragNode, type GroupDragOps } from '@web/spaces/canvas/group-drag';
import { expandGroupToWrap, GROUP_PADDING, groupRectForMembers, rectContainsPoint, type Point, type Rect } from '@web/spaces/canvas/group-geometry';
import { canJoinGroup } from '@web/spaces/canvas/group-membership';
import { loneGroupOf } from '@web/spaces/canvas/group-toolbar';
import { readingOrder } from '@web/spaces/canvas/lib/reading-order';

/** How the units are laid out. */
export type ArrangeLayout = 'grid' | 'row' | 'column' | 'flow';

/** One thing that moves as a whole: a node, or a Group with its members. */
export interface ArrangeUnit {
  id: string;
  /** Absolute left. */
  x: number;
  /** Absolute top. */
  y: number;
  width: number;
  /** How deep it reaches, the row of results hung under it included. */
  height: number;
  /** How tall it is without that row, which tells what stands in one row with it; left out when nothing hangs under it. */
  rowHeight?: number;
}

/** What an arrange moves, and what it had to leave where it was. */
export interface ArrangeSelection {
  units: ArrangeUnit[];
  /** What was picked but stays where it is: locked, or moved by somebody else. */
  stays: ArrangeUnit[];
  /** The lone selected Group whose members are arranged inside it. */
  groupId?: string;
  /** How many units stayed because a lock froze them. */
  lockedCount: number;
  /** How many units stayed because somebody else is moving them. */
  heldCount: number;
}

/**
 * Whether two coordinates are the same place. A move is written as a travel
 * added to where a node was, which can leave it a rounding hair off.
 * @param a - One coordinate.
 * @param b - The other.
 * @returns True when they are.
 */
export function samePlace(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.01;
}

/**
 * A node as an arrange unit. A Group takes its frame grown around every
 * member, as the next drag leaves it, or the next Arrange that moves it or a
 * member (`planGroupDrag`; Tidy up moves it without growing it): measured at
 * the frame it has now, what stands beside it would have to move again once it
 * grew.
 * @param node - The node in absolute form.
 * @param nodes - Every node, for a Group's members.
 * @param under - How deep the row of results under a node is, by node id.
 * @returns The unit.
 */
function unitOf(node: DragNode, nodes: readonly DragNode[], under: ReadonlyMap<string, number>): ArrangeUnit {
  const members = node.type === 'group' ? nodes.filter((other) => other.parentId === node.id && canJoinGroup(other.type)) : [];
  const parts = [node, ...members];
  const own = node.type === 'group' ? expandGroupToWrap(rectOf(node), members.map(rectOf)) : rectOf(node);
  const bottom = Math.max(...parts.map((part) => part.absPos.y + part.size.height + (under.get(part.id) ?? 0)));
  const deeper = bottom - (own.y + own.height);
  return { id: node.id, ...own, ...(deeper > 0 && { height: own.height + deeper, rowHeight: own.height }) };
}

/**
 * The units an arrange moves. A Group selected on its own (`loneGroupOf`)
 * arranges its members inside it; otherwise each selected node moves, a Group taking its members
 * along, so a member whose Group is selected too is not a unit of its own.
 * Notes are stepped over, as the selection toolbar steps over them.
 * @param selectedIds - The selected node ids.
 * @param nodes - Every node, in absolute form.
 * @param locked - Ids a lock freezes (`lockedNodeIds`).
 * @param held - Ids a remote gesture is moving.
 * @param under - How deep the row of results under a node is, by node id.
 * @returns The units and what was left in place.
 */
export function arrangeUnits(
  selectedIds: readonly string[],
  nodes: readonly DragNode[],
  locked: ReadonlySet<string>,
  held: ReadonlySet<string>,
  under: ReadonlyMap<string, number> = new Map(),
): ArrangeSelection {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const picked = selectedIds
    .map((id) => byId.get(id))
    .filter((node): node is DragNode => node !== undefined && node.type !== 'annotation');
  const loneId = loneGroupOf(selectedIds, nodes);
  const lone = loneId === null ? undefined : picked.find((node) => node.id === loneId);
  const pickedIds = new Set(picked.map((node) => node.id));
  const candidates = lone
    ? nodes.filter((node) => node.parentId === lone.id && canJoinGroup(node.type))
    : picked.filter((node) => node.parentId === undefined || !pickedIds.has(node.parentId));
  const frozen = candidates.filter((node) => locked.has(node.id));
  const moving = candidates.filter((node) => !locked.has(node.id) && held.has(node.id));
  return {
    units: candidates.filter((node) => !locked.has(node.id) && !held.has(node.id)).map((node) => unitOf(node, nodes, under)),
    stays: [...frozen, ...moving].map((node) => unitOf(node, nodes, under)),
    ...(lone && { groupId: lone.id }),
    lockedCount: frozen.length,
    heldCount: moving.length,
  };
}

/**
 * Where each unit lands: in reading order from `origin` (the units' own
 * top-left when absent), stepping past each unit and the task counts beside
 * it across, and one gap down. A grid is ceil(sqrt(n)) columns wide, each
 * column as wide as its widest unit and each row as tall as its tallest.
 * @param units - The units.
 * @param layout - Grid, row or column.
 * @param origin - Where the first unit goes.
 * @returns Each unit's new absolute top-left.
 */
export function planArrange(units: readonly ArrangeUnit[], layout: Exclude<ArrangeLayout, 'flow'>, origin?: Point): Map<string, Point> {
  const at = new Map<string, Point>();
  if (units.length === 0) return at;
  const ordered = readingOrder(units.map((unit) => ({ unit, position: { x: unit.x, y: unit.y }, height: unit.rowHeight ?? unit.height }))).map(
    (entry) => entry.unit,
  );
  const start = origin ?? { x: Math.min(...units.map((u) => u.x)), y: Math.min(...units.map((u) => u.y)) };
  const columns = layout === 'row' ? ordered.length : layout === 'column' ? 1 : Math.ceil(Math.sqrt(ordered.length));
  const widths: number[] = [];
  const heights: number[] = [];
  ordered.forEach((unit, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    widths[column] = Math.max(widths[column] ?? 0, unit.width);
    heights[row] = Math.max(heights[row] ?? 0, unit.height);
  });
  const left: number[] = [start.x];
  for (let column = 1; column < widths.length; column += 1) {
    left[column] = left[column - 1] + widths[column - 1] + COUNTS_PX + GAP_PX;
  }
  const top: number[] = [start.y];
  for (let row = 1; row < heights.length; row += 1) {
    top[row] = top[row - 1] + heights[row - 1] + GAP_PX;
  }
  ordered.forEach((unit, index) => {
    at.set(unit.id, { x: left[index % columns], y: top[Math.floor(index / columns)] });
  });
  return at;
}

/**
 * Where every node an arrange moves ends up: each unit that travels, and each
 * note whose pin points into one, which goes along with it. A note over
 * several nodes goes with the one drawn on top, and stays when that one does.
 * A lock on the note holds it to its node, as a Group carries its locked
 * members, so it goes along too.
 * A unit left where it was is not listed, so nothing is written for it.
 * @param nodes - Every node, in absolute form.
 * @param units - The arranged units.
 * @param at - Each unit's new absolute top-left.
 * @param held - Ids somebody else is moving; a note among them stays whatever it is on.
 * @returns The new absolute position of every node to write, members of a moved Group aside.
 */
export function movedNodes(
  nodes: readonly DragNode[],
  units: readonly ArrangeUnit[],
  at: ReadonlyMap<string, Point>,
  held: ReadonlySet<string>,
): Map<string, Point> {
  const travels = new Map<string, Point>();
  for (const unit of units) {
    const to = at.get(unit.id);
    if (to !== undefined && !(samePlace(to.x, unit.x) && samePlace(to.y, unit.y))) travels.set(unit.id, { x: to.x - unit.x, y: to.y - unit.y });
  }
  // Drawn from the bottom up: Groups, loose nodes, then Group members (xyflow
  // puts a child one level over its parent), a later node over an earlier one.
  const content = nodes.filter((node) => canJoinGroup(node.type));
  const drawn = [
    ...nodes.filter((node) => node.type === 'group'),
    ...content.filter((node) => node.parentId === undefined),
    ...content.filter((node) => node.parentId !== undefined),
  ];
  const moved = new Map<string, Point>();
  for (const node of nodes) {
    // A pin's position is the tip it points with.
    const under = node.type === 'annotation' && !held.has(node.id)
      ? drawn.findLast((other) => rectContainsPoint(rectOf(other), node.absPos))
      : undefined;
    const travel = travels.get(node.id) ?? (under && (travels.get(under.id) ?? travels.get(under.parentId ?? '')));
    if (travel !== undefined) moved.set(node.id, { x: node.absPos.x + travel.x, y: node.absPos.y + travel.y });
  }
  return moved;
}

/**
 * Fit a Group to its members: their bounds plus the padding on every side,
 * smaller or larger than before, with each member measured from the new
 * corner. Written as a move, so it lands as one undo step like any other.
 * @param groupId - The Group.
 * @param members - Every member's arranged absolute rect.
 * @returns The Group's new rect and the members' relative positions.
 * @throws {Error} When there are no members to fit.
 */
export function planGroupFit(groupId: string, members: ReadonlyMap<string, Rect>): GroupDragOps {
  const rect = groupRectForMembers([...members.values()], GROUP_PADDING);
  if (rect === null) throw new Error('A Group is fitted to at least one member');
  return {
    reparents: [],
    positions: [...members].map(([id, member]) => ({ id, position: { x: member.x - rect.x, y: member.y - rect.y }, parentId: groupId })),
    expansions: [{ groupId, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height }],
  };
}

/**
 * The canvas once the units have moved: each moved node at its new place and
 * every member of a moved Group carried along by the Group's travel, so the
 * drag-stop planner judges landings against the arranged layout.
 * @param nodes - Every node, in absolute form, as the document has them.
 * @param moved - Each moved node's new absolute position (`movedNodes`), notes included.
 * @returns The nodes as they stand afterwards.
 */
export function arrangeFrame(nodes: readonly DragNode[], moved: ReadonlyMap<string, Point>): DragNode[] {
  const travel = new Map<string, Point>();
  for (const node of nodes) {
    const to = moved.get(node.id);
    if (to !== undefined && node.type === 'group') travel.set(node.id, { x: to.x - node.absPos.x, y: to.y - node.absPos.y });
  }
  return nodes.map((node) => {
    const to = moved.get(node.id);
    if (to !== undefined) return { ...node, absPos: to };
    const carried = node.parentId === undefined ? undefined : travel.get(node.parentId);
    return carried === undefined ? node : { ...node, absPos: { x: node.absPos.x + carried.x, y: node.absPos.y + carried.y } };
  });
}
