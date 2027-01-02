// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Put new nodes right of the node they come from: a node's results split off it (inner#2037), pictures saved from a
 * panorama (inner#1696).
 *
 * They land clear of everything already wired from the node, filled row by row, each row as tall as its tallest tile,
 * and are wired from the node; two or more sit in one new group. The nodes, the edges and the group are one undo step.
 */

import * as Y from 'yjs';
import { CANVAS_NODES_KEY, newId, type CanvasNodeFields } from '@breatic/shared';
import { docName, getDoc } from '@web/data/yjs/manager';
import { addEdge, addNode, runCanvasUndoBatch } from '@web/data/yjs/canvas-space';
import { NODE_STEP, GAP_PX } from '@web/spaces/canvas/drop-layout';
import { EMPTY_NODE_SIZE, GROUP_PADDING, nodeHeight } from '@web/spaces/canvas/group-geometry';
import { groupBackgroundFor } from '@web/spaces/canvas/group-background';
import { planGroupAround } from '@web/spaces/canvas/group-creation';
import { writeGroup } from '@web/spaces/canvas/group-write';
import type { OutputSize } from '@web/spaces/canvas/mini-tool/output-placement';
import type { BuiltGroup } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { modalityName } from '@web/spaces/canvas/nodes/_shared/modality';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';

/** One new node. */
interface BesideTile {
  /** Its media's pixel size, when known. */
  size: OutputSize | undefined;
  /** What it holds besides a fresh node's own fields and its name. */
  data: Partial<CanvasNodeFields['data']>;
}

/** What is put beside a node. */
interface BesideBatch {
  /** Every new node's modality. */
  type: 'image' | 'video' | 'audio';
  /** The word each new node and the group is named with, from `nodeNamePrefix`. */
  prefix: string;
  /** How many sit in a row. */
  cols: number;
  /** The nodes in order, a place left empty undefined. */
  tiles: readonly (BesideTile | undefined)[];
}

/** What was put there. */
interface PlacedBeside {
  nodes: CanvasNodeFields[];
  /** The group of two or more. */
  group: BuiltGroup | undefined;
}

/**
 * Put new nodes right of a node.
 * @param projectId - The project.
 * @param spaceId - The canvas Space.
 * @param nodeId - The node they come from.
 * @param userId - Who puts them there, the new nodes' creator.
 * @param batch - The nodes.
 * @returns What was put there; `gone` when the node is no longer on the canvas, `refused` when the Space takes no more.
 */
export function placeBesideNode(projectId: string, spaceId: string, nodeId: string, userId: string, batch: BesideBatch): PlacedBeside | 'gone' | 'refused' {
  const { type, prefix, cols, tiles } = batch;
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  const canvas = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  const node = canvas.get(nodeId);
  const data = node?.get('data');
  if (node === undefined || !(data instanceof Y.Map)) return 'gone';

  const at = absolutePosition(canvas, node);
  // Clear of an earlier batch's group, or anything else the node feeds, by the gap between two nodes.
  const fed = rightOfFed(doc, canvas, nodeId);
  const base = { x: Math.max(at.x + NODE_STEP.x, fed + NODE_STEP.x - EMPTY_NODE_SIZE.width + GROUP_PADDING), y: at.y };
  // The rows and columns before the first tile are closed up, and every row is as tall as its
  // tallest tile, as a grid tool's are (`outputPlacementOf`).
  const filled = tiles.flatMap((tile, index) => (tile === undefined ? [] : [index]));
  const firstRow = Math.floor(filled[0] / cols);
  const firstCol = Math.min(...filled.map((index) => index % cols));
  const tops: number[] = [];
  let top = 0;
  for (let row = firstRow; row * cols < tiles.length; row++) {
    tops[row] = top;
    top += Math.max(...tiles.slice(row * cols, row * cols + cols).map((tile) => nodeHeight(tile?.size))) + GAP_PX;
  }
  const name = typeof data.get('name') === 'string' ? (data.get('name') as string) : modalityName(type);
  const built = tiles.flatMap((tile, index) => {
    if (tile === undefined) return [];
    const position = { x: base.x + ((index % cols) - firstCol) * NODE_STEP.x, y: base.y + tops[Math.floor(index / cols)] };
    const empty = createEmptyNode(type, position, userId);
    // Prefix, its place, then the source's name, as a mini tool names its tiles (`output-placement.ts`).
    const numbered = tiles.length > 1 ? `${prefix}-${index + 1}-${name}` : `${prefix}-${name}`;
    return [{ node: { ...empty, data: { ...empty.data, name: numbered, ...tile.data } }, height: nodeHeight(tile.size) }];
  });

  let group: BuiltGroup | undefined;
  const written = runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
    for (const { node: each } of built) {
      addNode(projectId, spaceId, each);
      addEdge(projectId, spaceId, { id: `${nodeId}->${each.id}`, source: nodeId, target: each.id, toolId: 'place-beside' });
    }
    if (built.length < 2) return;
    const plan = planGroupAround(
      built.map(({ node: each, height }) => ({ id: each.id, type: each.type, position: each.position, width: EMPTY_NODE_SIZE.width, height, data: {} })),
      newId(),
    );
    if (plan !== null) {
      writeGroup(projectId, spaceId, plan, userId, groupBackgroundFor(Math.random()), `${prefix}-${name}`);
      group = { id: plan.groupId, position: plan.position, width: plan.width, height: plan.height };
    }
  });
  return written.ok ? { nodes: built.map((each) => each.node), group } : 'refused';
}

/**
 * The right edge of everything the node is wired to, through the group each sits in: a group's own right edge for a
 * node inside one.
 * @param doc - The canvas document.
 * @param nodes - The canvas's nodes.
 * @param nodeId - The node.
 * @returns The furthest right edge, or -Infinity when the node feeds nothing.
 */
function rightOfFed(doc: Y.Doc, nodes: Y.Map<Y.Map<unknown>>, nodeId: string): number {
  let right = -Infinity;
  doc.getMap<Y.Map<unknown>>('edgesMap').forEach((edge) => {
    if (edge.get('source') !== nodeId) return;
    const target = nodes.get(edge.get('target') as string);
    if (target === undefined) return;
    const parentId = target.get('parentId');
    const parent = typeof parentId === 'string' ? nodes.get(parentId) : undefined;
    const width = parent?.get('data') instanceof Y.Map ? (parent.get('data') as Y.Map<unknown>).get('width') : undefined;
    right = Math.max(right, parent !== undefined && typeof width === 'number'
      ? absolutePosition(nodes, parent).x + width
      : absolutePosition(nodes, target).x + EMPTY_NODE_SIZE.width);
  });
  return right;
}

/**
 * A node's position on the canvas, through the group it sits in.
 * @param nodes - The canvas's nodes.
 * @param node - The node.
 * @returns Its absolute position.
 */
function absolutePosition(nodes: Y.Map<Y.Map<unknown>>, node: Y.Map<unknown>): { x: number; y: number } {
  const own = node.get('position') as { x: number; y: number };
  const parentId = node.get('parentId');
  const parent = typeof parentId === 'string' ? nodes.get(parentId) : undefined;
  const offset = (parent?.get('position') as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
  return { x: own.x + offset.x, y: own.y + offset.y };
}
