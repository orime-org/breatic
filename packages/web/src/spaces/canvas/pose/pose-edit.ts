// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the pose panel's list, buttons and keys do to the figures of a pose image (inner#1827). */

import { POSE_MAX_FIGURES, type PoseFigure, type PoseScene } from '@breatic/shared';

import { bonesOf, copyFigure, held, newFigure, placeFigure, reframe, same, type Frame, type PoseKind } from '@web/spaces/canvas/pose/pose-figure';

/** A changed scene and the figure chosen in it. */
export interface PoseEdit {
  scene: PoseScene;
  selectedId: number | null;
}

/** Where a new figure stands while there is room, as shares of the picture's width. */
const PLACES = [0.5, 0.78, 0.22, 0.64, 0.36];

/**
 * Whether a picture holds as many figures as it can.
 * @param scene - The picture.
 * @returns True when nothing more fits.
 */
export function isFull(scene: PoseScene): boolean {
  return scene.figures.length >= POSE_MAX_FIGURES;
}

/**
 * A new figure in front of the others, where they leave room.
 * @param scene - The picture.
 * @param kind - What it is.
 * @returns The picture with it chosen, or null when the picture is full.
 */
export function addFigure(scene: PoseScene, kind: PoseKind): PoseEdit | null {
  if (isFull(scene)) return null;
  const f = placeFigure(newFigure(kind, 0.5, scene, scene.figures), PLACES, scene.figures, scene);
  return { scene: { ...scene, figures: [...scene.figures, f] }, selectedId: f.id };
}

/**
 * A copy of a figure, right in front of it.
 * @param scene - The picture.
 * @param id - The figure.
 * @returns The picture with the copy chosen, or null when the picture is full or holds no such figure.
 */
export function copyOf(scene: PoseScene, id: number): PoseEdit | null {
  const at = scene.figures.findIndex((f) => f.id === id);
  if (at < 0 || isFull(scene)) return null;
  const copy = copyFigure(scene.figures[at], scene.figures, scene);
  return { scene: { ...scene, figures: scene.figures.toSpliced(at + 1, 0, copy) }, selectedId: copy.id };
}

/**
 * The picture without a figure.
 * @param scene - The picture.
 * @param id - The figure.
 * @param selectedId - The figure chosen now.
 * @returns The picture, the choice left as it is, or on the front figure when the chosen one went.
 */
export function removeFigure(scene: PoseScene, id: number, selectedId: number | null): PoseEdit {
  const figures = scene.figures.filter((f) => f.id !== id);
  return { scene: { ...scene, figures }, selectedId: selectedId === id ? figures.at(-1)?.id ?? null : selectedId };
}

/**
 * A figure moved one place toward the viewer or away.
 * @param scene - The picture.
 * @param id - The figure.
 * @param by - 1 to the front, -1 to the back.
 * @returns The picture, the same one at either end.
 */
export function shiftFigure(scene: PoseScene, id: number, by: 1 | -1): PoseScene {
  const at = scene.figures.findIndex((f) => f.id === id);
  const f = scene.figures[at];
  if (f === undefined || scene.figures[at + by] === undefined) return scene;
  return { ...scene, figures: scene.figures.toSpliced(at, 1).toSpliced(at + by, 0, f) };
}

/**
 * The picture with one figure changed.
 * @param scene - The picture.
 * @param f - The changed figure.
 * @returns The picture.
 */
export function replaceFigure(scene: PoseScene, f: PoseFigure): PoseScene {
  return { ...scene, figures: scene.figures.map((g) => (g.id === f.id ? f : g)) };
}

/**
 * Whether two figures look the same, a rounding error apart.
 * @param a - One figure.
 * @param b - The other.
 * @param frame - The picture's size.
 * @returns True when they do.
 */
export function drawnAlike(a: PoseFigure, b: PoseFigure, frame: Frame): boolean {
  const [one, other] = [a, b].map((f): Record<string, unknown> => ({ mirrored: false, ...held(f, frame), bones: null }));
  return Object.entries(one).every(([key, value]) => (typeof value === 'number' ? Math.abs(value - Number(other[key])) < 1e-5 : value === other[key]))
    && Object.entries(bonesOf(a)).every(([name, bone]) => same(bone, bonesOf(b)[name]));
}

/**
 * The picture in another size.
 * @param scene - The picture.
 * @param size - Its new size, or the side that changes.
 * @returns The picture, every figure on its ground.
 */
export function resizeScene(scene: PoseScene, size: Partial<Frame>): PoseScene {
  const next = { ...scene, ...size };
  return { ...next, figures: scene.figures.map((f) => reframe(f, scene, next)) };
}

/**
 * The number each figure is called by among its kind, in the order they were added.
 * @param figures - The figures.
 * @returns The numbers by figure id.
 */
export function figureNumbers(figures: readonly PoseFigure[]): Map<number, number> {
  const counts = new Map<PoseKind, number>();
  return new Map([...figures].sort((a, b) => a.id - b.id).map((f) => {
    const n = (counts.get(f.kind) ?? 0) + 1;
    counts.set(f.kind, n);
    return [f.id, n];
  }));
}
