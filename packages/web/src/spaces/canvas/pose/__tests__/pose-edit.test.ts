// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the pose panel's list and buttons do to the figures (inner#1827 design 5.1). */

import { POSE_MAX_FIGURES, type PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { addFigure, copyOf, figureNumbers, removeFigure, replaceFigure, shiftFigure } from '@web/spaces/canvas/pose/pose-edit';
import { boxOf, freshScene, middleOf, newFigure, posesOf, scaleFigure, withPreset } from '@web/spaces/canvas/pose/pose-figure';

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

  it.each(['person', 'dog', 'cat', 'horse'] as const)('shows every %s added or copied, up to a full picture', (kind) => {
    let added = freshScene();
    let copied = freshScene();
    let last = 1;
    while (added.figures.length < POSE_MAX_FIGURES) {
      added = addFigure(added, kind)!.scene;
      const copy = copyOf(copied, last)!;
      copied = copy.scene;
      last = copy.selectedId!;
    }
    for (const picture of [added, copied]) {
      const spots = picture.figures.map((f) => [f.x, f.y] as const);
      spots.forEach(([x, y], i) => spots.slice(i + 1).forEach(([x2, y2]) => expect(Math.max(Math.abs(x - x2), Math.abs(y - y2))).toBeGreaterThan(0.01)));
      for (const f of picture.figures) {
        // What is drawn, not where the hips are: an animal's body lies all to one side of them.
        const box = boxOf(f, picture);
        expect(Math.min(box.x + box.w, picture.w) - Math.max(box.x, 0)).toBeGreaterThan(box.w * 0.85);
      }
    }
  });

  it('stands a person added to a full row between two others, as far from both as it can', () => {
    let scene = freshScene();
    for (let i = 0; i < 5; i++) scene = addFigure(scene, 'person')!.scene;
    const [last, ...others] = scene.figures.map((f) => middleOf(f, scene)).reverse();
    expect(Math.min(...others.map((x) => Math.abs(x - last!)))).toBeGreaterThan(scene.w * 0.06);
  });

  it('copies a figure larger than the picture beside it, still in sight', () => {
    for (const kind of ['person', 'horse'] as const) {
      const base = freshScene();
      const f = scaleFigure(withPreset(newFigure(kind, 0.5, base, []), posesOf(kind).at(-1)!, base), 4, base);
      const { scene } = copyOf({ ...base, figures: [f] }, 1)!;
      const [at, copy] = scene.figures.map((g) => middleOf(g, scene));
      expect(Math.abs(at! - copy!)).toBeGreaterThan(scene.w * 0.08);
      expect(copy).toBeGreaterThan(0);
      expect(copy).toBeLessThan(scene.w);
    }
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

  it('removes a figure: the chosen one hands the choice to the front one left, any other leaves it', () => {
    expect(removeFigure(three(), 2, 2)).toMatchObject({ selectedId: 3 });
    expect(removeFigure(three(), 2, 1)).toMatchObject({ selectedId: 1 });
    expect(removeFigure(three(), 2, null)).toMatchObject({ selectedId: null });
    expect(ids(removeFigure(three(), 2, 2).scene)).toEqual([1, 3]);
    expect(removeFigure(freshScene(), 1, 1)).toMatchObject({ scene: { figures: [] }, selectedId: null });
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
