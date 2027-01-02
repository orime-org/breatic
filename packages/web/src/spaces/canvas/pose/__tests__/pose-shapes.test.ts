// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { FACINGS, jointsOf, newFigure, posesOf, turnFigure, withPreset, type Frame, type PersonFigure } from '../pose-figure';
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

  // `canvas.pose.words.image` tells the model these colours by name: blue and red arms, green and purple legs, a gray trunk.
  it('draws each part in the colour the words name', () => {
    expect(PART_COLORS).toMatchObject({ torso: '#8d99ae', rUA: '#1d6fd1', lUA: '#d1341d', rT: '#157a4a', lT: '#7b2cbf' });
  });

  it('shows the end of a sitting, lying or rearing animal\'s tail beside what is drawn over it, however heavy', () => {
    for (const kind of ['dog', 'cat', 'horse'] as const) {
      for (const pose of posesOf(kind).filter((name) => ['sit', 'lie', 'rear'].includes(name))) {
        for (const facing of ['front', 'back'] as const) {
          const f = { ...withPreset(turnFigure(newFigure(kind, 0.5, FRAME, []), facing, FRAME), pose, FRAME), build: 1.7 };
          const { tail } = jointsOf(f, FRAME);
          const shapes = figureShapes(f, FRAME);
          const at = shapes.findIndex((shape) => shape.stroke === PART_COLORS.tail);
          const over = shapes.slice(at + 1);
          for (const { d, width = 0 } of over) {
            const n = d.match(/-?[\d.]+/g)!.map(Number);
            // Along the line between the shape's first two places, which is all of a limb.
            const gaps = Array.from({ length: 21 }, (_, i) => Math.hypot(n[0]! + ((n[2]! - n[0]!) * i) / 20 - tail![0], n[1]! + ((n[3]! - n[1]!) * i) / 20 - tail![1]));
            // The whole of its round end; hanging behind a heavy trunk, at least half of it.
            expect(Math.min(...gaps) - width / 2).toBeGreaterThan(pose === 'rear' ? 0 : shapes[at]!.width! / 2);
          }
        }
      }
    }
  });

  it('draws gender, age and build, and every pose of every kind, each its own way', () => {
    const base = person as PersonFigure;
    const looks = [base, { ...base, gender: 'male' as const }, { ...base, build: 1.7 }, ...(['child', 'teen', 'elder'] as const).map((age) => ({ ...base, age }))];
    const drawn = (f: PersonFigure): string => JSON.stringify(figureShapes(f, FRAME));
    expect(new Set(looks.map(drawn)).size).toBe(looks.length);
    for (const kind of ['person', 'dog', 'cat', 'horse'] as const) {
      for (const facing of FACINGS) {
        const poses = posesOf(kind).map((pose) => JSON.stringify(figureShapes(turnFigure(withPreset(newFigure(kind, 0.5, FRAME, []), pose, FRAME), facing, FRAME), FRAME)));
        expect(new Set(poses).size).toBe(poses.length);
      }
    }
  });

  it('covers the crown with hair, whoever it is and from every side', () => {
    /** The highest place a shape reaches near the middle of the head, along its first curve. */
    const top = (d: string): number => {
      const [, y0, , y1, , y2, , y3] = d.match(/-?[\d.]+/g)!.map(Number) as [number, number, number, number, number, number, number, number];
      return Math.min(...Array.from({ length: 21 }, (_, i) => { const q = i / 20; const p = 1 - q; return p ** 3 * y0 + 3 * p * p * q * y1 + 3 * p * q * q * y2 + q ** 3 * y3; }));
    };
    for (const gender of ['female', 'male'] as const) {
      for (const age of ['child', 'teen', 'adult', 'elder'] as const) {
        for (const facing of FACINGS) {
          const f = turnFigure({ ...(person as PersonFigure), gender, age }, facing, FRAME);
          const j = jointsOf(f, FRAME);
          const hair = figureShapes(f, FRAME).filter((shape) => ['#5b4636', '#b4b8c0'].includes(shape.fill ?? '')).at(-1)!;
          expect(top(hair.d), `${gender} ${age} ${facing}`).toBeLessThan(j.crown[1]);
        }
      }
    }
  });

  it('puts the right shoulder on the right of a back view, and the nearer arm of a side view in front', () => {
    const back = jointsOf(turnFigure(person, 'back', FRAME), FRAME);
    expect(back.rSh[0]).toBeGreaterThan(back.lSh[0]);
    const order = figureShapes(turnFigure(person, 'right', FRAME), FRAME).map((shape) => shape.stroke ?? shape.fill);
    expect(order.indexOf(PART_COLORS.lUA)).toBeLessThan(order.indexOf(PART_COLORS.torso));
    expect(order.indexOf(PART_COLORS.rUA)).toBeGreaterThan(order.indexOf(PART_COLORS.torso));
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
