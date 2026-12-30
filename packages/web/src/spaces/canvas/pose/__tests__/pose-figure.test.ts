// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { poseSceneOf, type PoseFigure } from '@breatic/shared';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  FACINGS,
  boxOf,
  copyFigure,
  flipFigure,
  freshScene,
  groundOf,
  handlesOf,
  isPreset,
  jointsOf,
  moveFigure,
  newFigure,
  posesOf,
  pullHandle,
  scaleFigure,
  turnFigure,
  withAge,
  withHeight,
  withPreset,
  type Frame,
  type Point,
} from '../pose-figure';

const SQUARE: Frame = { w: 1024, h: 1024 };
const KINDS = ['person', 'dog', 'cat', 'horse'] as const;

/** The drawn length of every bone: the joints a bone runs between, by the figure's kind. */
const SEGMENTS = {
  person: [['hip', 'neck'], ['neck', 'head'], ['rSh', 'rEl'], ['rEl', 'rHa'], ['lSh', 'lEl'], ['lEl', 'lHa'], ['rHip', 'rKn'], ['rKn', 'rFo'], ['lHip', 'lKn'], ['lKn', 'lFo']],
  animal: [['hip', 'sh'], ['sh', 'head'], ['head', 'nose'], ['hip', 'tail'], ['rFT', 'rFK'], ['rFK', 'rFP'], ['lFT', 'lFK'], ['lFK', 'lFP'], ['rHT', 'rHK'], ['rHK', 'rHP'], ['lHT', 'lHK'], ['lHK', 'lHP']],
} as const;
function lengths(f: PoseFigure, frame: Frame): number[] {
  const j = jointsOf(f, frame);
  return SEGMENTS[f.kind === 'person' ? 'person' : 'animal'].map(([a, b]) => Math.hypot(j[a][0] - j[b][0], j[a][1] - j[b][1]));
}

const frames = fc.record({ w: fc.integer({ min: 16, max: 4096 }), h: fc.integer({ min: 16, max: 4096 }) });
/** Any figure in any of its poses, turned any way. */
const figures = fc.tuple(fc.constantFrom(...KINDS), fc.nat(), fc.constantFrom(...FACINGS), frames).map(([kind, pose, facing, frame]) => {
  const presets = posesOf(kind);
  const f = withPreset(newFigure(kind, 0.5, frame, []), presets[pose % presets.length], frame);
  return { frame, figure: turnFigure(f, facing, frame) };
});
/** A few handles dragged one after another to anywhere in or around the picture. */
const drags = fc.array(fc.tuple(fc.nat(), fc.double({ min: -0.5, max: 1.5, noNaN: true }), fc.double({ min: -0.5, max: 1.5, noNaN: true })), { minLength: 1, maxLength: 6 });
function drag(f: PoseFigure, frame: Frame, moves: [number, number, number][]): PoseFigure {
  return moves.reduce((g, [pick, x, y]) => {
    const handles = handlesOf(g);
    return pullHandle(g, handles[pick % handles.length], [x * frame.w, y * frame.h], frame);
  }, f);
}
function expectClose(got: number[], wanted: number[], scale: number): void {
  expect(got).toHaveLength(wanted.length);
  got.forEach((value, i) => expect(Math.abs(value - wanted[i])).toBeLessThan(scale * 1e-3));
}

describe('dragging a figure', () => {
  it('keeps every bone as long as it was, whatever is dragged where', () => {
    fc.assert(fc.property(figures, drags, ({ figure, frame }, moves) => {
      expectClose(lengths(drag(figure, frame, moves), frame), lengths(figure, frame), Math.max(frame.w, frame.h));
    }));
  });

  it('stays a pose that can be stored', () => {
    fc.assert(fc.property(figures, drags, ({ figure, frame }, moves) => {
      const scene = { v: 1, ...frame, figures: [drag(figure, frame, moves)] };
      expect(poseSceneOf(scene)).toEqual(scene);
    }));
  });

  it('puts a hand where it is dragged when the arm reaches there', () => {
    const f = newFigure('person', 0.5, SQUARE, []);
    const j = jointsOf(f, SQUARE);
    const to: Point = [j.rSh[0] - 120, j.rSh[1] - 60];
    const hand = jointsOf(pullHandle(f, 'rHa', to, SQUARE), SQUARE).rHa;
    expect(hand[0]).toBeCloseTo(to[0], 1);
    expect(hand[1]).toBeCloseTo(to[1], 1);
  });

  it('points a straight arm at a place it cannot reach', () => {
    const f = newFigure('person', 0.5, SQUARE, []);
    const j = jointsOf(pullHandle(f, 'lHa', [1024, 0], SQUARE), SQUARE);
    const angle = (a: Point, b: Point): number => Math.atan2(b[0] - a[0], b[1] - a[1]);
    expect(angle(j.lSh, j.lHa)).toBeCloseTo(angle(j.lSh, [1024, 0]), 2);
    expect(Math.abs(angle(j.lSh, j.lEl) - angle(j.lEl, j.lHa))).toBeLessThan(0.05);
  });

  it('moves only the arm whose hand is dragged', () => {
    const f = newFigure('person', 0.5, SQUARE, []);
    const moved = pullHandle(f, 'rHa', [300, 200], SQUARE);
    const changed = Object.keys(f.bones).filter((name) => JSON.stringify(Object(f.bones)[name]) !== JSON.stringify(Object(moved.bones)[name]));
    expect(changed).toEqual(['rUA', 'rFA']);
  });
});

describe('turning a figure', () => {
  it('gives back the same figure when it is turned away and back, dragged or not', () => {
    fc.assert(fc.property(figures, fc.option(drags, { nil: [] }), fc.constantFrom(...FACINGS), ({ figure, frame }, moves, away) => {
      const f = drag(figure, frame, moves);
      const back = turnFigure(turnFigure(f, away, frame), f.facing, frame);
      expectClose(Object.values(back.bones).flat(), Object.values(f.bones).flat(), 1);
    }));
  });

  it('keeps what was dragged and takes the preset for the rest', () => {
    const f = pullHandle(newFigure('person', 0.5, SQUARE, []), 'rHa', [300, 200], SQUARE);
    const back = turnFigure(f, 'back', SQUARE);
    const untouched = turnFigure(newFigure('person', 0.5, SQUARE, []), 'back', SQUARE);
    expect(back.kind === 'person' && untouched.kind === 'person' && back.bones.lUA).toEqual(untouched.kind === 'person' && untouched.bones.lUA);
    expect(back.kind === 'person' && f.kind === 'person' && back.bones.rUA[0]).toBeCloseTo(f.kind === 'person' ? -f.bones.rUA[0] : 0);
  });

  it('flips a side view to the other side and a front view arm for arm', () => {
    const side = turnFigure(newFigure('person', 0.5, SQUARE, []), 'left', SQUARE);
    expect(flipFigure(side, SQUARE).facing).toBe('right');
    const waving = withPreset(newFigure('person', 0.5, SQUARE, []), 'wave', SQUARE);
    const j = jointsOf(waving, SQUARE);
    const flipped = jointsOf(flipFigure(waving, SQUARE), SQUARE);
    expect(j.rHa[1]).toBeLessThan(j.rSh[1]);
    expect(flipped.lHa[1]).toBeCloseTo(j.rHa[1], 3);
    expect(flipped.rHa[1]).toBeGreaterThan(flipped.rSh[1]);
  });
});

describe('where a figure stands', () => {
  it('keeps the ground when its pose, facing, age, height or size changes', () => {
    fc.assert(fc.property(figures, fc.nat(), fc.integer({ min: 80, max: 210 }), fc.double({ min: 0.15, max: 4, noNaN: true }), ({ figure, frame }, pose, height, size) => {
      const ground = groundOf(figure, frame);
      const presets = posesOf(figure.kind);
      const changed = [
        withPreset(figure, presets[pose % presets.length], frame),
        turnFigure(figure, 'back', frame),
        scaleFigure(figure, size, frame),
        ...(figure.kind === 'person' ? [withAge(figure, 'child', frame), withHeight(figure, height, frame)] : []),
      ];
      for (const f of changed) expect(Math.abs(groundOf(f, frame) - ground)).toBeLessThan(Math.max(frame.w, frame.h) * 1e-6);
    }));
  });

  it('draws a taller person taller, and a child of 120 cm shorter than an adult of 172', () => {
    const adult = newFigure('person', 0.5, SQUARE, []);
    if (adult.kind !== 'person') throw new Error('not a person');
    const child = withAge(adult, 'child', SQUARE);
    expect(child).toMatchObject({ age: 'child', height: 120 });
    expect(boxOf(child, SQUARE).h).toBeLessThan(boxOf(adult, SQUARE).h);
    expect(boxOf(withHeight(adult, 200, SQUARE), SQUARE).h).toBeGreaterThan(boxOf(adult, SQUARE).h);
  });

  it('puts a new figure inside the picture, at the far edge too', () => {
    fc.assert(fc.property(fc.constantFrom(...KINDS), fc.constantFrom(0.5, 0.78, 0.22, 0.64, 0.36), (kind, x) => {
      const b = boxOf(newFigure(kind, x, SQUARE, []), SQUARE);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w).toBeLessThanOrEqual(SQUARE.w);
      expect(b.y + b.h).toBeLessThanOrEqual(SQUARE.h);
    }));
  });

  it('keeps the hips inside the picture while it is moved', () => {
    const f = moveFigure(newFigure('person', 0.5, SQUARE, []), 5000, -5000, SQUARE);
    expect([f.x, f.y]).toEqual([1, 0]);
  });
});

describe('the figures of a picture', () => {
  it('starts with one standing woman facing the viewer', () => {
    const scene = freshScene();
    expect(scene).toMatchObject({ v: 1, w: 1024, h: 1024, figures: [{ kind: 'person', preset: 'stand', facing: 'front', gender: 'female', age: 'adult', height: 172 }] });
    expect(poseSceneOf(scene)).toEqual(scene);
  });

  it('gives every new figure and copy a number no other has', () => {
    const first = newFigure('person', 0.5, SQUARE, []);
    const second = newFigure('dog', 0.5, SQUARE, [first]);
    const third = copyFigure(first, [first, second]);
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    expect(third).toMatchObject({ kind: 'person', x: first.x + 0.12 });
  });

  it('knows a figure still in its preset from one that was dragged', () => {
    const f = turnFigure(newFigure('person', 0.5, SQUARE, []), 'back', SQUARE);
    expect(isPreset(f)).toBe(true);
    expect(isPreset(pullHandle(f, 'rHa', [300, 200], SQUARE))).toBe(false);
  });
});
