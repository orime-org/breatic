// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { FACINGS, jointsOf, newFigure, posesOf, turnFigure, withPreset, type Frame } from '../pose-figure';
import { PART_COLORS, figureShapes, type Shape } from '../pose-shapes';

const FRAME: Frame = { w: 1024, h: 1024 };
const EYES = '#222222';
const person = newFigure('person', 0.5, FRAME, []);

/** Every colour a figure is drawn in. */
function colors(shapes: readonly Shape[]): Set<string> {
  return new Set(shapes.flatMap((shape) => [shape.fill, shape.stroke].filter((color) => color !== undefined)));
}

describe('figureShapes', () => {
  it('draws each limb in a colour of its own, the right ones unlike the left', () => {
    const { rUA, rFA, lUA, lFA, rT, rS, lT, lS, head, torso } = PART_COLORS;
    const parts = [rUA, rFA, lUA, lFA, rT, rS, lT, lS, head, torso];
    expect(new Set(parts).size).toBe(parts.length);
    const drawn = colors(figureShapes(person, FRAME));
    for (const color of parts) expect(drawn).toContain(color);
  });

  it('draws the right hand in the right arm colour where the right hand is', () => {
    const hand = jointsOf(person, FRAME).rHa;
    const arm = figureShapes(person, FRAME).find((shape) => shape.stroke === PART_COLORS.rFA);
    expect(arm?.d.endsWith(`${Math.round(hand[0] * 100) / 100} ${Math.round(hand[1] * 100) / 100}`)).toBe(true);
  });

  it('draws everyone in the same part colours', () => {
    const other = turnFigure(newFigure('person', 0.7, FRAME, [person]), 'left', FRAME);
    for (const color of [PART_COLORS.rUA, PART_COLORS.lUA, PART_COLORS.rT, PART_COLORS.lT]) {
      expect(colors(figureShapes(other, FRAME))).toContain(color);
    }
  });

  it.each(['person', 'dog', 'cat', 'horse'] as const)('shows the eyes of a %s from the front and the spine from behind', (kind) => {
    const front = colors(figureShapes(turnFigure(newFigure(kind, 0.5, FRAME, []), 'front', FRAME), FRAME));
    const back = colors(figureShapes(turnFigure(newFigure(kind, 0.5, FRAME, []), 'back', FRAME), FRAME));
    expect(front).toContain(EYES);
    expect(back).not.toContain(EYES);
    expect(back).toContain(PART_COLORS.spine);
    expect(front).not.toContain(PART_COLORS.spine);
  });

  it('gives every shape numbers a canvas can draw', () => {
    fc.assert(fc.property(fc.constantFrom('person', 'dog', 'cat', 'horse'), fc.nat(), fc.constantFrom(...FACINGS), (kind, pose, facing) => {
      const poses = posesOf(kind);
      const f = turnFigure(withPreset(newFigure(kind, 0.5, FRAME, []), poses[pose % poses.length], FRAME), facing, FRAME);
      for (const shape of figureShapes(f, FRAME)) expect(shape.d).toMatch(/^M(?:[MLCAZ ]|-?\d+(?:\.\d+)?)+$/);
    }));
  });
});
