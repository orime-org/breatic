// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the pose panel's list and buttons do to the figures (inner#1827 design 5.1). */

import { POSE_MAX_FIGURES, type PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { addFigure, copyOf, drawnAlike, figureNumbers, removeFigure, replaceFigure, resizeScene, shiftFigure } from '@web/spaces/canvas/pose/pose-edit';
import { FACINGS, boxOf, freshScene, groundOf, handlesOf, jointsOf, middleOf, moveFigure, newFigure, posesOf, pullHandle, scaleFigure, turnFigure, withHeight, withPreset } from '@web/spaces/canvas/pose/pose-figure';

const ids = (scene: PoseScene): number[] => scene.figures.map((f) => f.id);

/** Three figures: a person, a dog and a second person, from back to front. */
function three(): PoseScene {
  let edit = { scene: freshScene(), selectedId: 1 as number | null };
  edit = addFigure(edit.scene, 'dog')!;
  return addFigure(edit.scene, 'person')!.scene;
}

describe('the figures of a pose image', () => {
  it('puts a figure added to a picture of any shape whole inside it', () => {
    for (const kind of ['person', 'dog', 'cat', 'horse'] as const) {
      for (const [w, h] of [[1024, 1024], [1024, 576], [576, 1024]] as const) {
        const { scene } = addFigure({ v: 1, w, h, figures: [] }, kind)!;
        const box = boxOf(scene.figures[0]!, scene);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(w);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.h).toBeLessThanOrEqual(h);
      }
    }
  });

  it('keeps every figure on its ground when the picture takes another shape', () => {
    const tall = addFigure(addFigure({ ...freshScene(), w: 576, h: 1024, figures: [] }, 'person')!.scene, 'horse')!.scene;
    const square = resizeScene(tall, { w: 1024, h: 1024 });
    expect(square).toMatchObject({ v: 1, w: 1024, h: 1024 });
    for (const f of square.figures) expect(groundOf(f, square)).toBeCloseTo(0.93 * 1024, 6);
  });

  it('sees no difference between a bone and the same one a whole turn on, but does see one turned a little', () => {
    const base = freshScene();
    for (const facing of FACINGS) {
      const f = turnFigure(base.figures[0]!, facing, base);
      for (const handle of handlesOf(f).filter((name) => name === 'head' || name === 'neck')) {
        const at = jointsOf(f, base)[handle === 'head' ? 'crown' : handle]!;
        expect(drawnAlike(f, pullHandle(f, handle, at, base), base)).toBe(true);
        expect(drawnAlike(f, pullHandle(f, handle, [at[0] + 3, at[1]], base), base)).toBe(false);
      }
      expect(drawnAlike(f, { ...f, x: f.x + 0.001 }, base)).toBe(false);
    }
  });

  it('sees no difference in a figure pushed against the edge it is already held at', () => {
    const base = freshScene();
    const lying = withPreset(moveFigure(base.figures[0]!, 0, 5000, base), 'lie', base);
    expect(drawnAlike(lying, moveFigure(lying, 0, 40, base), base)).toBe(true);
    expect(drawnAlike(lying, moveFigure(lying, 0, -40, base), base)).toBe(false);
  });

  it('sees no difference in a place a rounding error apart, on whichever sides of a digit', () => {
    const base = freshScene();
    const f = { ...base.figures[0]!, x: 0.065625 - 2e-16, y: 0.5 };
    expect(drawnAlike(f, { ...f, x: 0.065625 + 2e-16 }, base)).toBe(true);
    expect(drawnAlike(f, { ...f, x: 0.0657 }, base)).toBe(false);
    expect(drawnAlike(f, { ...f, facing: 'back' }, base)).toBe(false);
    expect(drawnAlike(f, { ...f, mirrored: true }, base)).toBe(false);
  });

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

  it('holds a large copy by its hips, so it does not jump when it is next touched', () => {
    const base = freshScene();
    const squat = scaleFigure(withPreset(turnFigure(base.figures[0]!, 'left', base), 'squat', base), 4, base);
    let edit = copyOf({ ...base, figures: [moveFigure(squat, -9999, 0, base)] }, 1)!;
    edit = copyOf(edit.scene, edit.selectedId!)!;
    for (const f of edit.scene.figures) {
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x).toBeLessThanOrEqual(1);
    }
  });

  it('copies one of any height and pose, however large and wherever it is held, to where the copy can be seen', () => {
    const base = freshScene();
    const near: string[] = [];
    for (const [kind, height] of [['person', 130], ['person', 172], ['person', 210], ['dog', 0], ['cat', 0], ['horse', 0]] as const) {
      const f = newFigure(kind, 0.5, base, []);
      const tall = f.kind === 'person' ? withHeight(f, height, base) : f;
      for (const preset of posesOf(kind)) {
        for (const facing of FACINGS) {
          for (const size of [1, 2.5, 4]) {
            for (const out of [-5000, 0, 5000]) {
              const at = moveFigure(scaleFigure(withPreset(turnFigure(tall, facing, base), preset, base), size, base), out, 0, base);
              const [one, other] = copyOf({ ...base, figures: [at] }, 1)!.scene.figures.map((g) => middleOf(g, base));
              if (Math.abs(one! - other!) < 0.04 * base.w) near.push(`${kind} ${height} ${preset} ${facing} ${size} ${out}`);
            }
          }
        }
      }
    }
    expect(near).toEqual([]);
  });

  it('copies one held at an edge with the place it was put, so both stand alike in any pose', () => {
    const base = freshScene();
    for (const kind of ['person', 'dog'] as const) {
      const low = moveFigure(newFigure(kind, 0.5, base, []), 0, 300, base);
      const { scene } = copyOf({ ...base, figures: [withPreset(low, 'lie', base)] }, 1)!;
      for (const preset of posesOf(kind)) {
        const [one, other] = scene.figures.map((f) => groundOf(withPreset(f, preset, base), base));
        expect(other).toBeCloseTo(one!, 6);
      }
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
