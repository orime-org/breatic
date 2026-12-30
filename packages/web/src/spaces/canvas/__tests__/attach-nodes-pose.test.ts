// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A pose image handed to the Agent says what it shows (inner#1827, design 5.8): bone angles mean nothing to it. */

import type { ModelCatalog, PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { itemForPick } from '@web/spaces/canvas/attach-nodes';
import { freshScene } from '@web/spaces/canvas/pose/pose-figure';
import { poseWords } from '@web/spaces/canvas/pose/pose-words';

const CATALOG = { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1 } as unknown as ModelCatalog;

/** The data an image node holding this pose is handed over with. */
function handed(pose: unknown): Record<string, unknown> {
  const view = { id: 'v1', type: 'image', position: { x: 0, y: 0 }, data: { name: 'Hero pose', pose } } as unknown as CanvasNodeView;
  const item = itemForPick({ nodes: [view], edges: [] }, ['v1'], { dataOf: () => null, catalog: CATALOG, firstVoiceOf: () => undefined });
  return (item?.chip?.data_snapshot as { nodes: Array<{ data: Record<string, unknown> }> }).nodes[0]!.data;
}

describe('a pose image handed to the Agent', () => {
  it('carries the words that go with the picture, calling it by its name', () => {
    const scene: PoseScene = freshScene();
    expect(handed(scene).pose).toBe(poseWords(scene, 'Hero pose'));
    expect(handed(scene).pose).toContain('Hero pose');
  });

  it('carries nothing for a stored value that is no pose', () => {
    expect(handed({ v: 9 })).not.toHaveProperty('pose');
  });
});
