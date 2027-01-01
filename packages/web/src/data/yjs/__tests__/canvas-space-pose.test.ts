// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A node's figures follow the content the user puts on it (inner#1827, design 5.6): every browser path that writes
 * `content` writes the new content's figures or removes the old ones in the same transaction.
 */

import type { CanvasNodeFields, NodeResultCell, PoseScene } from '@breatic/shared';
import type * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';

import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { _resetCanvasUndoCacheForTests, addNode, restoreNodeMedia, selectNodeResult } from '@web/data/yjs/canvas-space';
import { toNodeView } from '@web/data/yjs/node-view';

const PID = 'p-pose';
const SID = 's-pose';
const MEDIA = { coverUrl: null, width: 1024, height: 1024, duration: null, mimeType: 'image/png', size: 100 };
const POSE: PoseScene = { v: 1, w: 1024, h: 1024, figures: [{ id: 1, kind: 'dog', facing: 'right', preset: 'stand', build: 1, size: 1, x: 0.5, y: 0.5, bones: { body: [0, 1], neck: [0, 1], head: [0, 1], tail: [0, 1], rF1: [0, 1], rF2: [0, 1], lF1: [0, 1], lF2: [0, 1], rH1: [0, 1], rH2: [0, 1], lH1: [0, 1], lH2: [0, 1] } }] };

/** Add an image node with this data; its live data map. */
function imageNode(data: Record<string, unknown>): Y.Map<unknown> {
  addNode(PID, SID, {
    id: 'n1', type: 'image', position: { x: 0, y: 0 },
    data: { name: 'IMG', createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://assets.example.test/a.png', ...data },
  } as unknown as CanvasNodeFields);
  return (getDoc(docName.canvasSpace(PID, SID)).getMap('nodesMap').get('n1') as Y.Map<unknown>).get('data') as Y.Map<unknown>;
}

beforeEach(() => {
  _resetForTests();
  _resetCanvasUndoCacheForTests();
});

describe('data.pose follows the content', () => {
  it('comes back with a history row that holds it', () => {
    const data = imageNode({});
    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/pose.png', media: MEDIA, run: { pose: POSE } });
    expect(data.get('pose')).toEqual(POSE);
  });

  it('goes when the content put back is another picture, or what the row holds is no pose', () => {
    const data = imageNode({ pose: POSE });
    restoreNodeMedia(PID, SID, 'n1', { content: 'https://assets.example.test/b.png', media: MEDIA, run: { pose: { v: 9 } } });
    expect(data.has('pose')).toBe(false);
  });

  it('goes when a result of a run is picked', () => {
    const cell: NodeResultCell = { status: 'done', result: { content: 'https://assets.example.test/r.png', ...MEDIA } };
    const data = imageNode({ pose: POSE, results: [cell] });
    selectNodeResult(PID, SID, 'n1', 0);
    expect(data.has('pose')).toBe(false);
  });
});

describe('toNodeView carries the figures of an image node', () => {
  /** The view of an image node holding this pose. */
  const poseOf = (pose: unknown): unknown => (toNodeView({
    id: 'v1', type: 'image', position: { x: 0, y: 0 },
    data: { name: 'I', createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://assets.example.test/a.png', pose },
  } as unknown as CanvasNodeFields)?.data as { pose?: unknown }).pose;

  it('hands on the stored value itself, so the memos that read it hold', () => {
    expect(poseOf(POSE)).toBe(POSE);
  });

  it('leaves out a stored value that is no pose', () => {
    expect(poseOf({ v: 9 })).toBeUndefined();
  });
});
