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
import { CANVAS_NODES_KEY, nodeMediaEntries, t, type NodeTaskResult } from '@breatic/shared';
import { nodeNamePrefix } from '@breatic/shared/mini-tools';
import { canvasApi } from '@web/data/api/canvas';
import { docName, getDoc } from '@web/data/yjs/manager';
import { validResultCells } from '@web/data/yjs/node-view';
import { toast } from '@web/lib/toast';
import type { BuiltGroup } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { collectAddresses, historyItems } from '@web/spaces/canvas/paste-addresses';
import { placeBesideNode } from '@web/spaces/canvas/place-beside-node';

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

  const placed = placeBesideNode(projectId, spaceId, nodeId, userId, {
    type,
    prefix: nodeNamePrefix(SPLIT_PREFIX),
    // A sound node is a wide bar, so its tracks always stack.
    cols: cells.length >= 4 && type !== 'audio' ? Math.ceil(Math.sqrt(cells.length)) : 1,
    tiles: cells.map((cell) => (cell.status !== 'done' ? undefined : {
      size: sizeOf(cell.result),
      data: {
        content: cell.result.content,
        // The fields a settle puts on a node, through the same keys; only a video carries a cover.
        ...Object.fromEntries(
          nodeMediaEntries({ ...cell.result, coverUrl: type === 'video' ? cell.result.coverUrl : null }).filter(([, value]) => value !== null),
        ),
      },
    })),
  });
  if (typeof placed === 'string') return undefined;
  // The server writes a media history row only for an address the request names, as a duplicate's request does.
  void canvasApi.paste({ project_id: projectId, ...collectAddresses(placed.nodes), history: historyItems(placed.nodes) }).catch(() => {
    toast.error(t('canvas.history.snapshotFailed'));
  });
  return placed.group;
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
