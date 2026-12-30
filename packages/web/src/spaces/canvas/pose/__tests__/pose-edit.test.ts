// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the pose panel's list and buttons do to the figures (inner#1827 design 5.1). */

import { POSE_MAX_FIGURES, type PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { addFigure, copyOf, figureNumbers, removeFigure, replaceFigure, shiftFigure } from '@web/spaces/canvas/pose/pose-edit';
import { freshScene, newFigure } from '@web/spaces/canvas/pose/pose-figure';

const ids = (scene: PoseScene): number[] => scene.figures.map((f) => f.id);

/** Three figures: a person, a dog and a second person, from back to front. */
function three(): PoseScene {
  let edit = { scene: freshScene(), selectedId: 1 as number | null };
  edit = addFigure(edit.scene, 'dog')!;
  return addFigure(edit.scene, 'person')!.scene;
}

describe('the figures of a pose image', () => {
  it('adds in front, chosen, and beside the ones already there', () => {
    const { scene, selectedId } = addFigure(freshScene(), 'cat')!;
    expect(ids(scene)).toEqual([1, 2]);
    expect(selectedId).toBe(2);
    expect(Math.abs(scene.figures[1]!.x - scene.figures[0]!.x)).toBeGreaterThan(0.08);
  });

  it('copies right in front of the original', () => {
    const { scene, selectedId } = copyOf(three(), 1)!;
    expect(ids(scene)).toEqual([1, 4, 2, 3]);
    expect(selectedId).toBe(4);
  });

  it('neither adds nor copies past what one picture holds', () => {
    let scene = freshScene();
    while (scene.figures.length < POSE_MAX_FIGURES) scene = { ...scene, figures: [...scene.figures, newFigure('cat', 0.5, scene, scene.figures)] };
    expect(addFigure(scene, 'person')).toBeNull();
    expect(copyOf(scene, 1)).toBeNull();
  });

  it('removes a figure and chooses the front one left', () => {
    expect(removeFigure(three(), 2)).toMatchObject({ selectedId: 3 });
    expect(ids(removeFigure(three(), 2).scene)).toEqual([1, 3]);
    expect(removeFigure(freshScene(), 1)).toMatchObject({ scene: { figures: [] }, selectedId: null });
  });

  it('moves a figure one place forward or back, and stops at the ends', () => {
    expect(ids(shiftFigure(three(), 1, 1))).toEqual([2, 1, 3]);
    expect(ids(shiftFigure(three(), 3, -1))).toEqual([1, 3, 2]);
    const scene = three();
    expect(shiftFigure(scene, 3, 1)).toBe(scene);
    expect(shiftFigure(scene, 1, -1)).toBe(scene);
  });

  it('swaps in a changed figure where it stood', () => {
    const scene = three();
    const dog = { ...scene.figures[1]!, build: 1.5 };
    expect(replaceFigure(scene, dog).figures[1]).toBe(dog);
    expect(ids(replaceFigure(scene, dog))).toEqual([1, 2, 3]);
  });

  it('numbers each kind in the order its figures were added, wherever they stand', () => {
    expect([...figureNumbers(shiftFigure(three(), 1, 1).figures)].sort(([a], [b]) => a - b)).toEqual([[1, 1], [2, 1], [3, 2]]);
  });
});
