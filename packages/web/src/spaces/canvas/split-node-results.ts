// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Split a node's results into nodes of their own (inner#2037 design 2.4).
 *
 * The results that succeeded land right of the node, one node each holding its result, wired from the node and
 * grouped the way a grid tool groups its tiles (`groupResults` in `mini-tool/start-mini-tool-run.ts`): two in one
 * column, four in two rows of two filled row by row, a failed cell's place left empty. The nodes, the group, the
 * edges and the node's split mark are one undo step. The media already belong to this Project, so nothing is ingested.
 */

import * as Y from 'yjs';
import { newId, type NodeResultCell, type NodeTaskResult } from '@breatic/shared';
import { docName, getDoc } from '@web/data/yjs/manager';
import { addEdge, addNode, runCanvasUndoBatch } from '@web/data/yjs/canvas-space';
import { NODE_STEP, GAP_PX } from '@web/spaces/canvas/drop-layout';
import { EMPTY_NODE_SIZE } from '@web/spaces/canvas/group-geometry';
import { groupBackgroundFor } from '@web/spaces/canvas/group-background';
import { planGroupAround } from '@web/spaces/canvas/group-creation';
import { writeGroup } from '@web/spaces/canvas/group-write';
import { nodeHeight } from '@web/spaces/canvas/mini-tool/output-placement';
import { MODALITY_LABEL } from '@web/spaces/canvas/nodes/_shared/modality';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';

/** The group name's prefix, as a grid tool's prefix names its tiles' group. */
const SPLIT_PREFIX = 'SPLIT';

/**
 * Put each result that succeeded in a node of its own, right of the node, in one new group wired from it. A node with
 * fewer than two such results, one already split, or one that is not a picture or video does nothing.
 * @param projectId - The project.
 * @param spaceId - The canvas Space.
 * @param nodeId - The node holding the results.
 * @param userId - Who splits them, the new nodes' creator.
 */
export function splitNodeResults(projectId: string, spaceId: string, nodeId: string, userId: string): void {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  const nodes = doc.getMap<Y.Map<unknown>>('nodesMap');
  const node = nodes.get(nodeId);
  const type = node?.get('type');
  const data = node?.get('data');
  if (node === undefined || (type !== 'image' && type !== 'video') || !(data instanceof Y.Map)) return;
  const results = data.get('results');
  if (!Array.isArray(results) || data.get('resultsSplit') === true) return;
  const cells = results as NodeResultCell[];
  if (cells.filter((cell) => cell.status === 'done').length < 2) return;

  const at = absolutePosition(nodes, node);
  const base = { x: at.x + NODE_STEP.x, y: at.y };
  const cols = cells.length === 4 ? 2 : 1;
  // Every row is as tall as its tallest tile, as a grid tool's rows are.
  const tops: number[] = [];
  let top = 0;
  for (let row = 0; row * cols < cells.length; row++) {
    tops[row] = top;
    const heights = cells.slice(row * cols, row * cols + cols).map((cell) => nodeHeight(cell.status === 'done' ? sizeOf(cell.result) : undefined));
    top += Math.max(...heights) + GAP_PX;
  }
  const name = typeof data.get('name') === 'string' ? (data.get('name') as string) : MODALITY_LABEL[type];
  const built = cells.flatMap((cell, index) => {
    if (cell.status !== 'done') return [];
    const position = { x: base.x + (index % cols) * NODE_STEP.x, y: base.y + tops[Math.floor(index / cols)] };
    const empty = createEmptyNode(type, position, userId);
    const { result } = cell;
    return [{
      ...empty,
      data: {
        ...empty.data,
        name: `${name}-${index + 1}`,
        content: result.content,
        ...(result.width !== null && { mediaWidth: result.width }),
        ...(result.height !== null && { mediaHeight: result.height }),
        ...(result.duration !== null && { duration: result.duration }),
        ...(result.mimeType !== null && { mimeType: result.mimeType }),
        ...(result.size !== null && { size: result.size }),
        // Only a video carries a cover.
        ...(type === 'video' && result.coverUrl !== null && { coverUrl: result.coverUrl }),
      },
      height: nodeHeight(sizeOf(result)),
    }];
  });

  runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
    for (const { height: _height, ...each } of built) {
      addNode(projectId, spaceId, each);
      addEdge(projectId, spaceId, { id: `${nodeId}->${each.id}`, source: nodeId, target: each.id });
    }
    const plan = planGroupAround(
      built.map((each) => ({ id: each.id, type: each.type, position: each.position, width: EMPTY_NODE_SIZE.width, height: each.height, data: {} })),
      newId(),
    );
    if (plan !== null) writeGroup(projectId, spaceId, plan, userId, groupBackgroundFor(Math.random()), `${SPLIT_PREFIX}-${name}`);
    data.set('resultsSplit', true);
  });
}

/**
 * A result's pixel size, when it has one.
 * @param result - The result.
 * @returns Its size, or undefined.
 */
function sizeOf(result: NodeTaskResult): { width: number; height: number } | undefined {
  return result.width === null || result.height === null ? undefined : { width: result.width, height: result.height };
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
