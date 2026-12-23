// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Split a node's results into nodes of their own (inner#2037 design 2.4).
 *
 * The results that succeeded land right of the node, one node each holding its result, wired from the node and
 * grouped the way a grid tool groups its tiles (`groupResults` in `mini-tool/start-mini-tool-run.ts`): two or
 * three in one column, four or more pictures or videos near a square filled row by row, sounds always in one column, a
 * failed cell's place left empty. The nodes, the group and the
 * edges are one undo step. Every press splits again, into a new group right of everything already wired from the node,
 * so a user who deleted a split's group, or wants another copy, splits once more. The media already belong to this Project, so nothing is ingested;
 * each new node's content is then recorded in its history the way a duplicate's is (`pastePayload`).
 */

import * as Y from 'yjs';
import { nodeNamePrefix } from '@breatic/shared/mini-tools';
import { CANVAS_NODES_KEY, newId, nodeMediaEntries, t, type NodeTaskResult } from '@breatic/shared';
import { canvasApi } from '@web/data/api/canvas';
import { docName, getDoc } from '@web/data/yjs/manager';
import { addEdge, addNode, runCanvasUndoBatch } from '@web/data/yjs/canvas-space';
import { validResultCells } from '@web/data/yjs/node-view';
import { toast } from '@web/lib/toast';
import { NODE_STEP, GAP_PX } from '@web/spaces/canvas/drop-layout';
import { EMPTY_NODE_SIZE, GROUP_PADDING } from '@web/spaces/canvas/group-geometry';
import { groupBackgroundFor } from '@web/spaces/canvas/group-background';
import { planGroupAround } from '@web/spaces/canvas/group-creation';
import { writeGroup } from '@web/spaces/canvas/group-write';
import { nodeHeight } from '@web/spaces/canvas/mini-tool/output-placement';
import type { BuiltGroup } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { modalityName } from '@web/spaces/canvas/nodes/_shared/modality';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';
import { collectAddresses, historyItems } from '@web/spaces/canvas/paste-addresses';

/** The prefix of the group's name and of each new node's, named in the interface language as a grid tool's prefix is (inner#2384); apart from cutting a video in two, which some languages word differently. */
const SPLIT_PREFIX = 'SPLIT-RESULTS';

/**
 * Put each result that succeeded in a node of its own, right of the node and of what it already feeds, in one new group
 * wired from it. A node with fewer than two such results, or one that is not a picture, video or sound, does nothing.
 * @param projectId - The project.
 * @param spaceId - The canvas Space.
 * @param nodeId - The node holding the results.
 * @param userId - Who splits them, the new nodes' creator.
 * @returns The group the results went into, or undefined when nothing was split.
 */
export function splitNodeResults(projectId: string, spaceId: string, nodeId: string, userId: string): BuiltGroup | undefined {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  const nodes = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  const node = nodes.get(nodeId);
  const type = node?.get('type');
  const data = node?.get('data');
  if (node === undefined || (type !== 'image' && type !== 'video' && type !== 'audio') || !(data instanceof Y.Map)) return;
  const cells = validResultCells(data.get('results'));
  if (cells === undefined) return;
  if (cells.filter((cell) => cell.status === 'done').length < 2) return;

  const at = absolutePosition(nodes, node);
  // Clear of an earlier split's group, or anything else the node feeds, by the gap between two nodes.
  const fed = rightOfFed(doc, nodes, nodeId);
  const base = { x: Math.max(at.x + NODE_STEP.x, fed + NODE_STEP.x - EMPTY_NODE_SIZE.width + GROUP_PADDING), y: at.y };
  // A sound node is a wide bar, so its tracks always stack.
  const cols = cells.length >= 4 && type !== 'audio' ? Math.ceil(Math.sqrt(cells.length)) : 1;
  // The rows and columns before the first result that succeeded are closed up, and every row is as tall as its
  // tallest tile, as a grid tool's are (`outputPlacementOf`).
  const doneAt = cells.flatMap((cell, index) => (cell.status === 'done' ? [index] : []));
  const firstRow = Math.floor(doneAt[0]! / cols);
  const firstCol = Math.min(...doneAt.map((index) => index % cols));
  const tops: number[] = [];
  let top = 0;
  for (let row = firstRow; row * cols < cells.length; row++) {
    tops[row] = top;
    const heights = cells.slice(row * cols, row * cols + cols).map((cell) => nodeHeight(cell.status === 'done' ? sizeOf(cell.result) : undefined));
    top += Math.max(...heights) + GAP_PX;
  }
  const name = typeof data.get('name') === 'string' ? (data.get('name') as string) : modalityName(type);
  const built = cells.flatMap((cell, index) => {
    if (cell.status !== 'done') return [];
    const position = { x: base.x + ((index % cols) - firstCol) * NODE_STEP.x, y: base.y + tops[Math.floor(index / cols)] };
    const empty = createEmptyNode(type, position, userId);
    const { result } = cell;
    return [{
      ...empty,
      data: {
        ...empty.data,
        // Prefix, cell number, then the source's name, as a mini tool names its tiles (`output-placement.ts`).
        name: `${nodeNamePrefix(SPLIT_PREFIX)}-${index + 1}-${name}`,
        content: result.content,
        // The fields a settle puts on a node, through the same keys; only a video carries a cover.
        ...Object.fromEntries(
          nodeMediaEntries({ ...result, coverUrl: type === 'video' ? result.coverUrl : null }).filter(([, value]) => value !== null),
        ),
      },
      height: nodeHeight(sizeOf(result)),
    }];
  });

  let group: BuiltGroup | undefined;
  const written = runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
    for (const { height: _height, ...each } of built) {
      addNode(projectId, spaceId, each);
      addEdge(projectId, spaceId, { id: `${nodeId}->${each.id}`, source: nodeId, target: each.id });
    }
    const plan = planGroupAround(
      built.map((each) => ({ id: each.id, type: each.type, position: each.position, width: EMPTY_NODE_SIZE.width, height: each.height, data: {} })),
      newId(),
    );
    if (plan !== null) {
      writeGroup(projectId, spaceId, plan, userId, groupBackgroundFor(Math.random()), `${nodeNamePrefix(SPLIT_PREFIX)}-${name}`);
      group = { id: plan.groupId, position: plan.position, width: plan.width, height: plan.height };
    }
  });
  if (!written.ok) return undefined;
  // The server writes a media history row only for an address the request names, as a duplicate's request does.
  const nodesToRecord = built.map(({ height: _height, ...each }) => each);
  void canvasApi.paste({ project_id: projectId, ...collectAddresses(nodesToRecord), history: historyItems(nodesToRecord) }).catch(() => {
    toast.error(t('canvas.history.snapshotFailed'));
  });
  return group;
}

/**
 * A result's pixel size, when it has a usable one: both sides finite and greater than 0.
 * @param result - The result.
 * @param result.width - Its pixel width.
 * @param result.height - Its pixel height.
 * @returns Its size, or undefined.
 */
function sizeOf({ width, height }: NodeTaskResult): { width: number; height: number } | undefined {
  return typeof width === 'number' && typeof height === 'number' && Number.isFinite(width + height) && width > 0 && height > 0
    ? { width, height }
    : undefined;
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
