// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The figures a pose panel holds, and its own undo (inner#1827 design 5.4). */

import type { PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { createCanvasSessionStore } from '@web/stores/canvas-session';

const scene = (w: number): PoseScene => ({ v: 1, w, h: 1024, figures: [] });

/** A store with the pose panel open on a node. */
function opened(): ReturnType<typeof createCanvasSessionStore> {
  const store = createCanvasSessionStore();
  store.getState().openPosePanel('n1', scene(1));
  return store;
}

describe('the pose panel in the canvas session', () => {
  it('opens on the scene it is given, with the front figure chosen', () => {
    const store = createCanvasSessionStore();
    const figures = [{ id: 3 }, { id: 5 }] as unknown as PoseScene['figures'];
    store.getState().openPosePanel('n1', { ...scene(1), figures });
    expect([store.getState().panelHostId, store.getState().panelKind]).toEqual(['n1', 'pose']);
    expect(store.getState().pose).toEqual({ scene: { ...scene(1), figures }, steps: [], undone: [], selectedId: 5 });
  });

  it('takes each edit back and puts it back, and a new edit drops what was taken back', () => {
    const store = opened();
    store.getState().editPose(scene(2), 4);
    store.getState().editPose(scene(3));
    expect(store.getState().pose).toMatchObject({ scene: scene(3), selectedId: 4 });
    store.getState().stepPose('undo');
    expect(store.getState().pose?.scene).toEqual(scene(2));
    store.getState().stepPose('undo');
    store.getState().stepPose('undo');
    expect(store.getState().pose?.scene).toEqual(scene(1));
    store.getState().stepPose('redo');
    expect(store.getState().pose?.scene).toEqual(scene(2));
    store.getState().editPose(scene(9));
    store.getState().stepPose('redo');
    expect(store.getState().pose).toMatchObject({ scene: scene(9), undone: [] });
  });

  it('chooses a figure without adding a step', () => {
    const store = opened();
    store.getState().selectPoseFigure(7);
    expect(store.getState().pose).toMatchObject({ selectedId: 7, steps: [] });
  });

  it('keeps the work when the panel already open is opened again, and drops it with the panel', () => {
    const store = opened();
    store.getState().editPose(scene(2));
    store.getState().openPosePanel('n1', scene(1));
    expect(store.getState().pose?.scene).toEqual(scene(2));
    store.getState().openPosePanel('n2', scene(5));
    expect(store.getState().pose).toMatchObject({ scene: scene(5), steps: [] });
    store.getState().openHistoryPanel('n2');
    expect(store.getState().pose).toBeNull();
    store.getState().openPosePanel('n2', scene(5));
    store.getState().closeActivePanel();
    expect(store.getState().pose).toBeNull();
  });
});
