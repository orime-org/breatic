// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A copy of a Seedance 2.5 draft records its history as a draft (inner#2410, design 5.4 "copy"): the history item of a
 * node's content carries the node's `data.draft`, and the item of each done result carries that result's own draft, so
 * the rows the paste makes say "draft" as the worker's rows did.
 */

import { describe, expect, it } from 'vitest';

import { historyItems } from '@web/spaces/canvas/paste-addresses';
import type { SnapshotNode } from '@web/data/yjs/canvas-space';

const BASE = 'https://resource-dev.breatic.cc';
const UUID = '18f58aed-b802-4243-a8ea-02d377de9679';
const VID_0 = `${BASE}/video/2026-12-01/1_${UUID}.mp4`;
const VID_1 = `${BASE}/video/2026-12-01/2_${UUID}.mp4`;
const VID_2 = `${BASE}/video/2026-12-01/3_${UUID}.mp4`;

/**
 * A draft info for result `resultIndex`.
 * @param resultIndex - The result's place.
 * @returns The info.
 */
function draft(resultIndex: number): Record<string, unknown> {
  return { taskId: 'task-d', resultIndex, createdAt: '2026-12-14T12:00:00.000Z', duration: 8, aspectRatio: '9:16', videoSeconds: 0 };
}

/**
 * A done result cell.
 * @param content - Its address.
 * @param info - Its draft info, if it is a draft.
 * @returns The cell.
 */
function done(content: string, info?: Record<string, unknown>): Record<string, unknown> {
  return { status: 'done', result: { content, coverUrl: null, width: 640, height: 360, duration: 8, mimeType: 'video/mp4', size: 9, ...(info && { draft: info }) } };
}

/**
 * A video snapshot node.
 * @param data - Its data.
 * @returns The node.
 */
function video(data: Record<string, unknown>): SnapshotNode {
  return { id: 'v', type: 'video', position: { x: 0, y: 0 }, data };
}

describe('historyItems: drafts', () => {
  it('gives the content item of a node showing a draft that draft', () => {
    const [item] = historyItems([video({ content: VID_0, draft: draft(0) })]);
    expect(item).toMatchObject({ node_id: 'v', kind: 'media', content: VID_0 });
    expect((item as Record<string, unknown>).draft).toEqual(draft(0));
  });

  it('gives each done result its own draft, and none to a result that is no draft', () => {
    const items = historyItems([video({
      content: VID_1,
      draft: draft(1),
      results: [done(VID_0, draft(0)), done(VID_1, draft(1)), done(VID_2)],
      selectedResult: 1,
    })]);
    const byContent = new Map(items.map((item) => [item.content, item as Record<string, unknown>]));
    expect(byContent.get(VID_1)?.draft).toEqual(draft(1));
    expect(byContent.get(VID_0)?.draft).toEqual(draft(0));
    expect(byContent.get(VID_2)).not.toHaveProperty('draft');
  });

  it('gives no item a draft for a node that shows none', () => {
    const [item] = historyItems([video({ content: VID_0 })]);
    expect(item).not.toHaveProperty('draft');
  });
});
