// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The order a user reads canvas nodes in, shared by every place that turns a
 * selection into a sequence: a canvas paste into a Document (inner#1351 +
 * inner#1390 design §4.3) and the selection toolbar's arrange, download and
 * insert (inner#2226).
 */

import { EMPTY_NODE_SIZE } from '@web/spaces/canvas/group-geometry';

/** What reading order needs to know about a node. */
export interface ReadingPlaced {
  readonly position: { readonly x: number; readonly y: number };
  readonly height?: number;
}

/**
 * The nodes in reading order: rows from the top, each row taking every node
 * whose top lies within the first node's height, left to right inside a row,
 * input order on a tie.
 * @param nodes - The nodes.
 * @returns The same nodes, reordered.
 */
export function readingOrder<T extends ReadingPlaced>(nodes: readonly T[]): T[] {
  const left = nodes.map((node, index) => ({ node, index }));
  const ordered: T[] = [];
  while (left.length > 0) {
    const first = left.reduce((top, entry) =>
      entry.node.position.y < top.node.position.y ? entry : top,
    );
    const top = first.node.position.y;
    const bottom = top + (first.node.height ?? EMPTY_NODE_SIZE.height);
    const row = left.filter(
      (entry) => entry === first || (entry.node.position.y >= top && entry.node.position.y <= bottom),
    );
    row.sort((a, b) => a.node.position.x - b.node.position.x || a.index - b.index);
    for (const entry of row) {
      ordered.push(entry.node);
      left.splice(left.indexOf(entry), 1);
    }
  }
  return ordered;
}
