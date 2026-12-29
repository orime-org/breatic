// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Arranging nodes along their links (inner#1858): each flow laid out left to
 * right, the flows stacked in the order they stood, unconnected units in rows
 * under them, and everything kept clear of the units that stay where they are.
 * Used on the whole canvas (Tidy up) and on a selection (Arrange, By
 * connections). Layers come from dagre; the rest is placement of our own.
 */

import dagre from '@dagrejs/dagre';

import { ordinalCompare } from '@web/lib/ordinal-compare';
import type { ArrangeUnit } from '@web/spaces/canvas/arrange-layout';
import type { DragNode } from '@web/spaces/canvas/group-drag';
import { EMPTY_NODE_SIZE, type Point } from '@web/spaces/canvas/group-geometry';
import { LAYER_STEP_PX, ROW_GAP_PX } from '@web/spaces/canvas/lib/place-flow';
import { readingOrder } from '@web/spaces/canvas/lib/reading-order';
import { COUNTS_COLUMN_FLOW_REACH } from '@web/spaces/canvas/overlay-scale';

/** Between two columns: what a placed flow leaves after an empty node, and more than the task counts reach. */
const LAYER_GAP_PX = LAYER_STEP_PX - EMPTY_NODE_SIZE.width;
/** Between two flows. */
const FLOW_GAP_PX = 2 * ROW_GAP_PX;
/** The least room left above and below a unit that was moved off something; beside it, a column's gap is left. */
const CLEAR_PX = 24;
/** The least width of a row of unconnected units: four empty nodes. */
const ROW_WIDTH_PX = 4 * EMPTY_NODE_SIZE.width + 3 * LAYER_GAP_PX;
/** Passes before giving up on the layout settling; random flows of up to 42 units settled within 8. */
const MAX_PASSES = 50;

/** A link between two nodes, or between the two units they move with. */
export interface FlowLink {
  id: string;
  source: string;
  target: string;
  createdAt?: number;
}

/** Units joined by links, and the links between them. */
interface Flow {
  units: ArrangeUnit[];
  links: FlowLink[];
  /** Whether one of them stays where it is. */
  held: boolean;
}

/**
 * The links between units: a Group member's link counts as its Group's when
 * the Group moves whole. A link inside one unit, or to a node that takes no
 * part, joins nothing.
 * @param links - The canvas's links.
 * @param nodes - Every node.
 * @param units - The ids taking part, staying ones included.
 * @returns The links, their ends rewritten to units.
 */
export function unitLinks(links: readonly FlowLink[], nodes: readonly DragNode[], units: ReadonlySet<string>): FlowLink[] {
  const parents = new Map(nodes.map((node) => [node.id, node.parentId]));
  /**
   * The unit a node moves with.
   * @param id - The node.
   * @returns The unit's id, or undefined when it takes no part.
   */
  const unitOf = (id: string): string | undefined => {
    if (units.has(id)) return id;
    const parent = parents.get(id);
    return parent !== undefined && units.has(parent) ? parent : undefined;
  };
  return links.flatMap((link) => {
    const source = unitOf(link.source);
    const target = unitOf(link.target);
    return source === undefined || target === undefined || source === target ? [] : [{ ...link, source, target }];
  });
}

/**
 * Reading order by place: top first, then left, then id.
 * @param a - One unit.
 * @param b - The other.
 * @returns Negative, zero or positive.
 */
function byPlace(a: ArrangeUnit, b: ArrangeUnit): number {
  return a.y - b.y || a.x - b.x || ordinalCompare(a.id, b.id);
}

/**
 * The smallest box around these units.
 * @param units - The units, at least one.
 * @returns The box.
 */
function boundsOf(units: readonly ArrangeUnit[]): { left: number; top: number; right: number; bottom: number } {
  return {
    left: Math.min(...units.map((unit) => unit.x)),
    top: Math.min(...units.map((unit) => unit.y)),
    right: Math.max(...units.map((unit) => unit.x + unit.width)),
    bottom: Math.max(...units.map((unit) => unit.y + unit.height)),
  };
}

/**
 * Whether two units cover each other, or leave too little room between them:
 * beside each other the task counts' reach, above each other {@link CLEAR_PX}.
 * @param a - One unit.
 * @param b - The other.
 * @returns True when they do.
 */
function tooClose(a: ArrangeUnit, b: ArrangeUnit): boolean {
  return (
    a.x < b.x + b.width + COUNTS_COLUMN_FLOW_REACH &&
    b.x < a.x + a.width + COUNTS_COLUMN_FLOW_REACH &&
    a.y < b.y + b.height + CLEAR_PX &&
    b.y < a.y + a.height + CLEAR_PX
  );
}

/**
 * The links that give the layers: one per pair, oldest first, leaving out each
 * that would close a loop. The order is the links' own, because the document
 * lists them in an order that changes on reload.
 * @param links - The links between units.
 * @returns The links without loops.
 */
function withoutLoops(links: readonly FlowLink[]): FlowLink[] {
  const next = new Map<string, Set<string>>();
  /**
   * Whether the links kept so far lead from one unit to another.
   * @param from - Where to start.
   * @param to - What to look for.
   * @returns True when they do.
   */
  const leads = (from: string, to: string): boolean => {
    const seen = new Set([from]);
    for (const at of seen) {
      if (at === to) return true;
      next.get(at)?.forEach((id) => seen.add(id));
    }
    return false;
  };
  return [...links]
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || ordinalCompare(a.id, b.id))
    .filter((link) => {
      const after = next.get(link.source) ?? new Set();
      if (after.has(link.target) || leads(link.target, link.source)) return false;
      next.set(link.source, after.add(link.target));
      return true;
    });
}

/**
 * The links that no longer way round already gives: a character linked to
 * every shot of a storyboard reaches the later ones through the first. dagre
 * adds a node for every column a link crosses, so these are what makes a
 * board slow. Every link left out still runs from left to right.
 * @param links - One flow's links, without loops.
 * @returns The links without the ones a longer way round gives.
 */
function withoutShortcuts(links: readonly FlowLink[]): FlowLink[] {
  const next = new Map<string, string[]>();
  for (const link of links) next.set(link.source, [...(next.get(link.source) ?? []), link.target]);
  return links.filter((link) => {
    const seen = new Set(next.get(link.source)?.filter((id) => id !== link.target));
    for (const at of seen) {
      if (at === link.target) return false;
      next.get(at)?.forEach((id) => seen.add(id));
    }
    return true;
  });
}

/**
 * Splits the units into flows and unconnected ones.
 * @param units - Every unit taking part.
 * @param links - The links between them, without loops.
 * @param stays - The ids that stay where they are.
 * @returns One entry per connected set, a single unit included.
 */
function splitFlows(units: readonly ArrangeUnit[], links: readonly FlowLink[], stays: ReadonlySet<string>): Flow[] {
  const near = new Map<string, string[]>(units.map((unit) => [unit.id, []]));
  for (const link of links) {
    near.get(link.source)?.push(link.target);
    near.get(link.target)?.push(link.source);
  }
  const taken = new Set<string>();
  return units.flatMap((unit) => {
    if (taken.has(unit.id)) return [];
    const ids = new Set([unit.id]);
    for (const id of ids) near.get(id)?.forEach((other) => ids.add(other));
    ids.forEach((id) => taken.add(id));
    const members = units.filter((one) => ids.has(one.id));
    return [{ units: members, links: links.filter((link) => ids.has(link.source)), held: members.some((one) => stays.has(one.id)) }];
  });
}

/**
 * One flow in layers from left to right, its top-left at a point. Units and
 * links are handed over in the order they stand and dagre's own reordering is
 * off, so a column lists what its upstream units lead to, from the top one
 * down, and what one unit leads to in the order it stands.
 * @param flow - The flow.
 * @param at - Where its top-left goes.
 * @returns Its units, moved.
 */
function layFlow(flow: Flow, at: Point): ArrangeUnit[] {
  const graph = new dagre.graphlib.Graph();
  // dagre's default way to pick columns can take seconds on some boards of a few hundred units; this one's links
  // cross 2% more columns on random boards.
  graph.setGraph({ rankdir: 'LR', ranksep: LAYER_GAP_PX, nodesep: ROW_GAP_PX, ranker: 'tight-tree' });
  graph.setDefaultEdgeLabel(() => ({}));
  const standing = [...flow.units].sort(byPlace);
  const rank = new Map(standing.map((unit, index) => [unit.id, index]));
  /**
   * A unit's place in the order they stand.
   * @param id - The unit.
   * @returns Its rank.
   */
  const rankOf = (id: string): number => rank.get(id) ?? 0;
  for (const unit of standing) graph.setNode(unit.id, { width: unit.width, height: unit.height });
  for (const link of withoutShortcuts(flow.links).sort(
    (a, b) => rankOf(a.target) - rankOf(b.target) || rankOf(a.source) - rankOf(b.source),
  )) {
    graph.setEdge(link.source, link.target);
  }
  dagre.layout(graph, { disableOptimalOrderHeuristic: true });
  // dagre answers with centres.
  const laid = standing.map((unit) => {
    const centre = graph.node(unit.id) as Point;
    return { ...unit, x: centre.x - unit.width / 2, y: centre.y - unit.height / 2 };
  });
  const { left, top } = boundsOf(laid);
  return laid.map((unit) => ({ ...unit, x: Math.round(unit.x - left) + at.x, y: Math.round(unit.y - top) + at.y }));
}

/**
 * Moves units together, right or down only, until none is too close to
 * something already placed. Each step jumps past what is in the way, so the
 * walk ends; the distance is worked out from where the units started, so a
 * rounding hair cannot repeat a step forever.
 * @param units - The units.
 * @param taken - What is already placed.
 * @param axis - `x` moves right, `y` moves down.
 * @returns The units, moved.
 */
function moveClear(units: readonly ArrangeUnit[], taken: readonly ArrangeUnit[], axis: 'x' | 'y'): ArrangeUnit[] {
  const [size, gap] = axis === 'x' ? (['width', LAYER_GAP_PX] as const) : (['height', CLEAR_PX] as const);
  let moved = 0;
  for (;;) {
    const now = units.map((unit) => ({ ...unit, [axis]: unit[axis] + moved }));
    const needed = now.flatMap((unit, index) =>
      taken
        .filter((other) => tooClose(unit, other))
        .map((other) => Math.ceil(other[axis] + other[size] + gap - units[index][axis])),
    );
    const farthest = Math.max(moved, ...needed);
    if (farthest === moved) return now;
    moved = farthest;
  }
}

/**
 * Lays out a flow some of whose units stay where they are. The whole flow is
 * slid so the topmost of those stands on its own spot; every other unit is
 * then pushed right past its upstream, pulled left before its downstream, and
 * moved down off anything it covers.
 * @param flow - The flow.
 * @param stays - The units that stay, by id.
 * @param taken - What is already placed, staying units included.
 * @returns The units that move, placed.
 */
function layHeldFlow(flow: Flow, stays: ReadonlyMap<string, ArrangeUnit>, taken: readonly ArrangeUnit[]): ArrangeUnit[] {
  const at = new Map(layFlow(flow, { x: 0, y: 0 }).map((unit) => [unit.id, unit]));
  const pin = flow.units.filter((unit) => stays.has(unit.id)).sort(byPlace)[0];
  const laidPin = at.get(pin.id) ?? pin;
  const dx = pin.x - laidPin.x;
  const dy = pin.y - laidPin.y;
  at.forEach((unit, id) => at.set(id, stays.get(id) ?? { ...unit, x: unit.x + dx, y: unit.y + dy }));

  const waiting = new Map(flow.units.map((unit) => [unit.id, flow.links.filter((link) => link.target === unit.id).length]));
  const order = [...waiting].filter(([, count]) => count === 0).map(([id]) => id);
  for (const id of order) {
    for (const link of flow.links) {
      if (link.source !== id) continue;
      const left = (waiting.get(link.target) ?? 0) - 1;
      waiting.set(link.target, left);
      if (left === 0) order.push(link.target);
    }
  }
  /**
   * Gives every unit that moves a new left edge, in turn.
   * @param ids - The units, in the order to visit them.
   * @param leftOf - A unit's left edge, read off the units already visited.
   */
  const settle = (ids: readonly string[], leftOf: (unit: ArrangeUnit) => number): void => {
    for (const id of ids) {
      const unit = at.get(id);
      if (unit !== undefined && !stays.has(id)) at.set(id, { ...unit, x: leftOf(unit) });
    }
  };
  settle(order, (unit) =>
    Math.max(
      unit.x,
      ...flow.links
        .filter((link) => link.target === unit.id)
        .map((link) => at.get(link.source) ?? unit)
        .map((from) => from.x + from.width + LAYER_GAP_PX),
    ),
  );
  settle([...order].reverse(), (unit) =>
    Math.min(
      unit.x,
      ...flow.links
        .filter((link) => link.source === unit.id)
        .map((link) => (at.get(link.target) ?? unit).x - LAYER_GAP_PX - unit.width),
    ),
  );

  const placed: ArrangeUnit[] = [];
  for (const unit of [...at.values()].filter((one) => !stays.has(one.id)).sort(byPlace)) {
    placed.push(...moveClear([unit], [...taken, ...placed], 'y'));
  }
  return placed;
}

/**
 * Lays everything out once, reading the order of things off where they stand.
 * @param units - The units that move.
 * @param links - The links between all units, without loops.
 * @param stays - The units that stay.
 * @param origin - Where the layout starts, the units' own top-left when absent.
 * @returns The units that move, placed.
 */
function arrangeOnce(
  units: readonly ArrangeUnit[],
  links: readonly FlowLink[],
  stays: readonly ArrangeUnit[],
  origin: Point | undefined,
): ArrangeUnit[] {
  const own = boundsOf(units);
  const start = { x: Math.round(origin?.x ?? own.left), y: Math.round(origin?.y ?? own.top) };
  const stayById = new Map(stays.map((unit) => [unit.id, unit]));
  const parts = splitFlows([...units, ...stays].sort(byPlace), links, new Set(stayById.keys()));
  const placed: ArrangeUnit[] = [];
  /**
   * Everything placed so far, the staying units included.
   * @returns The units.
   */
  const taken = (): ArrangeUnit[] => [...stays, ...placed];

  // Flows in the order they stand: by their box, then by their first id.
  const flows = parts
    .filter((flow) => flow.units.length > 1 && flow.units.some((unit) => !stayById.has(unit.id)))
    .map((flow) => {
      const box = boundsOf(flow.units);
      return { flow, stood: { id: flow.units.map((unit) => unit.id).sort(ordinalCompare)[0], x: box.left, y: box.top, width: 0, height: 0 } };
    })
    .sort((a, b) => byPlace(a.stood, b.stood))
    .map((entry) => entry.flow);

  const heldBoxes = new Map<Flow, ReturnType<typeof boundsOf>>();
  for (const flow of flows) {
    if (!flow.held) continue;
    const laid = layHeldFlow(flow, stayById, taken());
    placed.push(...laid);
    heldBoxes.set(flow, boundsOf([...laid, ...flow.units.filter((unit) => stayById.has(unit.id))]));
  }

  // Above the first held flow, stacked upwards from it.
  const firstHeld = flows.findIndex((flow) => flow.held);
  const firstBox = heldBoxes.get(flows[firstHeld]);
  let edge = firstBox === undefined ? start.y : firstBox.top - FLOW_GAP_PX;
  for (const flow of flows.slice(0, Math.max(0, firstHeld)).reverse()) {
    const laid = layFlow(flow, { x: start.x, y: 0 });
    const top = edge - boundsOf(laid).bottom;
    const clear = moveClear(laid.map((unit) => ({ ...unit, y: unit.y + top })), taken(), 'x');
    placed.push(...clear);
    edge = boundsOf(clear).top - FLOW_GAP_PX;
  }

  // The rest downwards, past every held flow in the way.
  let y = firstBox === undefined ? start.y : firstBox.bottom + FLOW_GAP_PX;
  for (const flow of flows.slice(firstHeld + 1)) {
    const ownBox = heldBoxes.get(flow);
    if (ownBox !== undefined) {
      y = Math.max(y, ownBox.bottom + FLOW_GAP_PX);
      continue;
    }
    const laid = layFlow(flow, { x: start.x, y: 0 });
    const { right, bottom } = boundsOf(laid);
    for (const box of [...heldBoxes.values()].sort((a, b) => a.top - b.top)) {
      const beside = box.left >= right + FLOW_GAP_PX || box.right + FLOW_GAP_PX <= start.x;
      if (!beside && box.top < y + bottom + FLOW_GAP_PX && y < box.bottom + FLOW_GAP_PX) y = box.bottom + FLOW_GAP_PX;
    }
    const clear = moveClear(laid.map((unit) => ({ ...unit, y: unit.y + y })), taken(), 'x');
    placed.push(...clear);
    y = boundsOf(clear).bottom + FLOW_GAP_PX;
  }

  // Unconnected units in rows, as wide as the widest flow.
  const linked = new Set(links.flatMap((link) => [link.source, link.target]));
  const flowRight = Math.max(
    start.x + ROW_WIDTH_PX,
    ...(placed.length === 0 ? [] : [...placed, ...stays.filter((unit) => linked.has(unit.id))]).map((unit) => unit.x + unit.width),
  );
  const loose = readingOrder(
    parts
      .filter((flow) => flow.units.length === 1 && !flow.held)
      .flatMap((flow) => flow.units)
      .map((unit) => ({ unit, position: unit, height: unit.height })),
  ).map((entry) => entry.unit);
  y = Math.round(y);
  let x = start.x;
  let tallest = 0;
  for (const unit of loose) {
    for (;;) {
      if (x > start.x && x + unit.width > flowRight) {
        // A staying unit level with the row is one of the row.
        y += Math.max(tallest, ...stays.filter((stay) => stay.y === y).map((stay) => stay.height)) + ROW_GAP_PX;
        x = start.x;
        tallest = 0;
      }
      const over = taken().filter((other) => tooClose({ ...unit, x, y }, other));
      if (over.length === 0) break;
      x = Math.max(...over.map((other) => Math.ceil(other.x + other.width))) + LAYER_GAP_PX;
    }
    placed.push({ ...unit, x, y });
    x += unit.width + LAYER_GAP_PX;
    tallest = Math.max(tallest, unit.height);
  }
  return placed.map((unit) => ({ ...unit, x: Math.round(unit.x), y: Math.round(unit.y) }));
}

/**
 * Where each unit goes when they are arranged along their links.
 *
 * The order things stand in decides the order they are laid out in, and the
 * layout can change that order, so one pass over its own answer may move
 * things again. Passes repeat until an answer comes back, and of the answers
 * that take turns from there on the first by its coordinates is taken:
 * arranging what was arranged ends in the same ones, so it moves nothing.
 * @param units - The units that move.
 * @param links - The links between all units.
 * @param stays - The units that stay where they are; they still order their flow, and nothing covers them.
 * @param origin - Where the layout starts, the units' own top-left when absent.
 * @returns Each moving unit's new absolute top-left.
 */
export function planFlowArrange(
  units: readonly ArrangeUnit[],
  links: readonly FlowLink[],
  stays: readonly ArrangeUnit[],
  origin?: Point,
): Map<string, Point> {
  if (units.length === 0) return new Map();
  const layers = withoutLoops(links);
  const seen = new Map<string, ArrangeUnit[]>();
  let now = [...units].sort((a, b) => ordinalCompare(a.id, b.id));
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    now = arrangeOnce(now, layers, stays, origin).sort((a, b) => ordinalCompare(a.id, b.id));
    const key = now.map((unit) => `${unit.x},${unit.y}`).join(' ');
    if (seen.has(key)) {
      const keys = [...seen.keys()];
      const [first] = keys.slice(keys.indexOf(key)).sort(ordinalCompare);
      now = seen.get(first) ?? now;
      break;
    }
    seen.set(key, now);
  }
  return new Map(now.map((unit) => [unit.id, { x: unit.x, y: unit.y }]));
}
