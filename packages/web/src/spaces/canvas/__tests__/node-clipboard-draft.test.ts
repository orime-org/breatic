// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Copying a node whose content is a Seedance 2.5 draft (inner#2410, design 5.4 "copy" and 6.3).
 *
 * `data.draft` describes the video itself, so it is content and goes with the copy, as the done results do; pasting
 * leaves the source node's `data.draft` as it was.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { captureClipboard, cloneForPaste, parseClipboard, serializeClipboard } from '@web/spaces/canvas/node-clipboard';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';

const PROJECT = 'clip-draft-project';
const SPACE = 'clip-draft-space';
const DRAFT = { taskId: 'task-draft', resultIndex: 0, createdAt: 1_765_000_000_000, duration: 8, aspectRatio: '16:9', videoSeconds: 0 };

/**
 * Attach a video node with these data fields, then return its data map.
 * @param fields - The node's data fields.
 * @returns The data map.
 */
function source(fields: Record<string, unknown>): Y.Map<unknown> {
  const doc = getDoc(docName.canvasSpace(PROJECT, SPACE));
  const node = new Y.Map<unknown>();
  doc.getMap('nodesMap').set('src', node);
  node.set('type', 'video');
  const data = new Y.Map<unknown>();
  node.set('data', data);
  for (const [key, value] of Object.entries({ name: 'VID', locked: false, ...fields })) data.set(key, value);
  return data;
}

/**
 * Copy and paste the source node through the real clipboard path.
 * @param data - The source's data map.
 * @returns The pasted clone's data.
 */
function copyPaste(data: Y.Map<unknown>): Record<string, unknown> {
  const captured = captureClipboard(['src'], [{ id: 'src', type: 'video', position: { x: 0, y: 0 } }], () => data.toJSON(), [], { projectId: PROJECT, spaceId: SPACE });
  const parsed = parseClipboard(serializeClipboard(captured));
  return cloneForPaste(parsed!, 'copy-user', { dx: 24, dy: 24 }).nodes[0].data;
}

afterEach(() => {
  _resetForTests();
});

describe('copying a node whose content is a draft', () => {
  it('gives the pasted node the same data.draft', () => {
    const data = source({ content: 'https://assets.example.test/draft.mp4', mimeType: 'video/mp4', draft: DRAFT });

    const clone = copyPaste(data);

    expect(clone.content).toBe('https://assets.example.test/draft.mp4');
    expect(clone.draft).toEqual(DRAFT);
  });

  it('leaves the source node data.draft unchanged', () => {
    const data = source({ content: 'https://assets.example.test/draft.mp4', mimeType: 'video/mp4', draft: DRAFT });

    copyPaste(data);

    expect(data.get('draft')).toEqual(DRAFT);
  });

  it('gives the pasted node no data.draft when the source has none', () => {
    const data = source({ content: 'https://assets.example.test/final.mp4', mimeType: 'video/mp4' });

    expect(copyPaste(data)).not.toHaveProperty('draft');
  });
});
