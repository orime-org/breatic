// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { poseSceneOf, type PoseFigure } from '@breatic/shared';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  FACINGS,
  bonesOf,
  boxOf,
  copyFigure,
  flipFigure,
  freshScene,
  groundOf,
  handlesOf,
  isPreset,
  isSide,
  jointsOf,
  movedBones,
  moveFigure,
  newFigure,
  posesOf,
  pullHandle,
  reframe,
  scaleFigure,
  stretchFigure,
  turnFigure,
  withAge,
  withHeight,
  withLook,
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

/** What of a figure stays in the picture: a person's hips, the middle of an animal's trunk. */
function trunk(f: PoseFigure, frame: Frame): Point {
  const { hip, sh } = jointsOf(f, frame);
  return f.kind === 'person' ? hip : [(hip[0] + sh[0]) / 2, (hip[1] + sh[1]) / 2];
}

const frames = fc.record({ w: fc.integer({ min: 16, max: 4096 }), h: fc.integer({ min: 16, max: 4096 }) });
/** Any figure in any of its poses, turned any way. */
const figures = fc.tuple(fc.constantFrom(...KINDS), fc.nat(), fc.constantFrom(...FACINGS), frames).map(([kind, pose, facing, frame]) => {
  const presets = posesOf(kind);
  const f = withPreset(newFigure(kind, 0.5, frame, []), presets[pose % presets.length], frame);
  return { frame, figure: turnFigure(f, facing, frame) };
});
/** Every kind in every pose, seen from every side, flipped and not. */
const EVERY: PoseFigure[] = KINDS.flatMap((kind) => posesOf(kind).flatMap((preset) => FACINGS.flatMap((facing) => {
  const f = withPreset(turnFigure(newFigure(kind, 0.5, SQUARE, []), facing, SQUARE), preset, SQUARE);
  return [f, flipFigure(f, SQUARE)];
})));
/** The joint a handle's part turns about, and the handle's own. */
function ends(f: PoseFigure, handle: string): [root: string, end: string] {
  if (handle === 'head') return [f.kind === 'person' ? 'neck' : 'sh', 'crown'];
  if (handle === 'nose') return ['head', 'nose'];
  if (!/^[rl][A-Z]/.test(handle)) return ['hip', handle];
  const root = f.kind !== 'person' ? `${handle[1]}T` : /Ha|El/.test(handle) ? 'Sh' : 'Hip';
  return [handle[0] + root, handle];
}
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

describe('the handles that turn a part', () => {
  const turned = figures.chain(({ figure, frame }) => fc.record({
    figure: fc.constant(figure),
    frame: fc.constant(frame),
    handle: fc.constantFrom(...handlesOf(figure).filter((name) => !/(?:Ha|Fo|FP|HP)$/.test(name))),
    to: fc.tuple(fc.double({ min: -0.5, max: 1.5, noNaN: true }), fc.double({ min: -0.5, max: 1.5, noNaN: true })),
  }));
  const ROOTS: Record<string, string> = { neck: 'hip', sh: 'hip', tail: 'hip', nose: 'head', rEl: 'rSh', lEl: 'lSh', rKn: 'rHip', lKn: 'lHip', rFK: 'rFT', lFK: 'lFT', rHK: 'rHT', lHK: 'lHT' };

  it('point at the place they are dragged to', () => {
    fc.assert(fc.property(turned, ({ figure, frame, handle, to: [x, y] }) => {
      const root = handle === 'head' ? (figure.kind === 'person' ? 'neck' : 'sh') : ROOTS[handle]!;
      const from = jointsOf(figure, frame)[root]!;
      const [dx, dy] = [x * frame.w - from[0], y * frame.h - from[1]];
      fc.pre(Math.hypot(dx, dy) > 1);
      const j = jointsOf(pullHandle(figure, handle, [x * frame.w, y * frame.h], frame), frame);
      const [px, py] = [j[handle]![0] - j[root]![0], j[handle]![1] - j[root]![1]];
      // Same direction: nothing across it, and forward along it.
      const reach = Math.hypot(px, py) * Math.hypot(dx, dy);
      expect(Math.abs(px * dy - py * dx)).toBeLessThan(reach * 1e-6 + 1e-9);
      expect(px * dx + py * dy).toBeGreaterThanOrEqual(0);
    }));
  });

  it('take what hangs from them along: a forearm turns as far as its upper arm', () => {
    const f = newFigure('person', 0.5, SQUARE, []);
    const j = jointsOf(f, SQUARE);
    const now = pullHandle(f, 'rEl', [j.rSh[0] - 200, j.rSh[1]], SQUARE);
    const by = (name: string): number => Object(now.bones)[name][0] - Object(f.bones)[name][0];
    expect(Math.abs(by('rUA'))).toBeGreaterThan(30);
    expect(by('rFA')).toBeCloseTo(by('rUA'), 6);
  });

  it('bend a straight arm outward when its hand is pushed in', () => {
    const f = newFigure('person', 0.5, SQUARE, []);
    const straight = pullHandle(f, 'rHa', [0, jointsOf(f, SQUARE).rSh[1]], SQUARE);
    const { rSh } = jointsOf(straight, SQUARE);
    const j = jointsOf(pullHandle(straight, 'rHa', [rSh[0], rSh[1] + 120], SQUARE), SQUARE);
    expect(j.rEl[0]).toBeLessThan(rSh[0] - 10);
  });
});

describe('turning a figure', () => {
  it('gives back the same figure when it is turned away and back, dragged, flipped or not', () => {
    fc.assert(fc.property(figures, fc.option(drags, { nil: [] }), fc.constantFrom(...FACINGS), fc.boolean(), ({ figure, frame }, moves, away, flipped) => {
      const f = drag(flipped ? flipFigure(figure, frame) : figure, frame, moves);
      const turned = turnFigure(f, away, frame);
      expect(movedBones(turned)).toEqual(movedBones(f));
      const back = turnFigure(turned, f.facing, frame);
      for (const [name, [angle, share]] of Object.entries(back.bones) as [string, [number, number]][]) {
        const [wanted, length] = Object(f.bones)[name] as [number, number];
        // 180 and -180 are one direction, and a hundredth of a degree is drawn alike.
        expect(Math.abs((((angle - wanted + 180) % 360) + 360) % 360 - 180)).toBeLessThan(0.0101);
        expect(share).toBeCloseTo(length, 9);
      }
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

  it('leaves a flipped figure in its pose, turned afterwards too', () => {
    fc.assert(fc.property(figures, fc.constantFrom(...FACINGS), ({ figure, frame }, facing) => {
      const flipped = flipFigure(figure, frame);
      expect(isPreset(flipped)).toBe(true);
      expect(isPreset(turnFigure(flipped, facing, frame))).toBe(true);
      for (const pose of posesOf(figure.kind)) expect(isPreset(withPreset(flipped, pose, frame))).toBe(true);
    }));
  });

  it('runs on when a flipped runner is turned to the side', () => {
    const run = withPreset(newFigure('person', 0.5, SQUARE, []), 'run', SQUARE);
    const plain = jointsOf(turnFigure(run, 'right', SQUARE), SQUARE);
    const flipped = jointsOf(turnFigure(flipFigure(run, SQUARE), 'right', SQUARE), SQUARE);
    // The other leg leads, by the same stride.
    expect(flipped.lFo[0] - flipped.rFo[0]).toBeCloseTo(plain.rFo[0] - plain.lFo[0], 6);
  });

  it('is as far from its pose after a turn as it was before', () => {
    const angles = (f: PoseFigure): number[] => Object.values(bonesOf(f)).map(([angle]) => angle);
    fc.assert(fc.property(figures, fc.boolean(), drags, fc.constantFrom(...FACINGS), ({ figure, frame }, flipped, moves, facing) => {
      const f = flipped ? flipFigure(figure, frame) : figure;
      const pulled = drag(f, frame, moves);
      const [from, to, was, now] = [f, pulled, turnFigure(f, facing, frame), turnFigure(pulled, facing, frame)].map(angles);
      const off = (a: number, b: number): number => Math.cos(((a - b) * Math.PI) / 180);
      from.forEach((angle, i) => expect(off(to[i], angle)).toBeCloseTo(off(now[i], was[i]), 3));
    }));
  });

  it('is as high at every joint after a flip and a turn as after the turn, right and left swapped', () => {
    const other = (name: string): string => name.replace(/^[rl](?=[A-Z])/, (s) => (s === 'r' ? 'l' : 'r'));
    const wrong: string[] = [];
    for (const f of EVERY.filter((g) => !isSide(g.facing))) {
      for (const handle of handlesOf(f)) {
        const [x, y] = jointsOf(f, SQUARE)[ends(f, handle)[1]];
        const pulled = pullHandle(f, handle, [x + 60, y - 80], SQUARE);
        const [flipped, plain] = [flipFigure(pulled, SQUARE), pulled].map((g) => jointsOf(turnFigure(g, 'right', SQUARE), SQUARE));
        if (Object.keys(plain).some((name) => Math.abs(flipped[name][1] - plain[other(name)][1]) > 1e-6)) wrong.push(`${f.kind} ${f.preset} ${f.facing} ${handle}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('is the same animal when it is flipped standing or rearing, seen from the front or behind', () => {
    for (const f of EVERY.filter((g) => g.kind !== 'person' && (g.preset === 'stand' || g.preset === 'rear') && !isSide(g.facing))) expect(flipFigure(f, SQUARE)).toBe(f);
  });

  it('is no other figure when a flip would draw the same', () => {
    const wrong = EVERY.filter((f) => {
      const [was, now] = [f, flipFigure(f, SQUARE)];
      const [a, b] = [was, now].map((g) => jointsOf(g, SQUARE));
      return was !== now && was.facing === now.facing && Object.keys(a).every((name) => Math.hypot(a[name][0] - b[name][0], a[name][1] - b[name][1]) < 1e-6);
    });
    expect(wrong).toEqual([]);
  });

  it('keeps a nudged body whole when it is turned to the side', () => {
    const lying = flipFigure(withPreset(newFigure('person', 0.5, SQUARE, []), 'lie', SQUARE), SQUARE);
    const [x, y] = jointsOf(lying, SQUARE).neck;
    const person = jointsOf(turnFigure(pullHandle(lying, 'neck', [x, y - 12], SQUARE), 'right', SQUARE), SQUARE);
    expect(person.crown[0]).toBeLessThan(person.hip[0]);
    expect(person.rFo[0]).toBeGreaterThan(person.hip[0]);
    const front = turnFigure(newFigure('dog', 0.5, SQUARE, []), 'front', SQUARE);
    const { sh } = jointsOf(front, SQUARE);
    const dog = jointsOf(turnFigure(pullHandle(front, 'sh', [sh[0] + 5, sh[1]], SQUARE), 'right', SQUARE), SQUARE);
    expect(dog.rFP[1]).toBeGreaterThan(dog.sh[1] + 200);
    expect(dog.rHP[1]).toBeGreaterThan(dog.hip[1] + 200);
  });

  it('shows a dragged limb at the length the new side shows it', () => {
    const sit = withPreset(newFigure('person', 0.5, SQUARE, []), 'sit', SQUARE);
    const foot = jointsOf(sit, SQUARE).rFo;
    const thigh = (f: PoseFigure): number => { const j = jointsOf(f, SQUARE); return Math.hypot(j.rKn[0] - j.rHip[0], j.rKn[1] - j.rHip[1]); };
    const dragged = turnFigure(pullHandle(sit, 'rFo', [foot[0] - 10, foot[1] - 5], SQUARE), 'right', SQUARE);
    expect(thigh(dragged)).toBeCloseTo(thigh(turnFigure(sit, 'right', SQUARE)), 6);
  });
});

describe('where a figure stands', () => {
  it('keeps the ground when its pose, facing, age, height, size, gender or build changes', () => {
    fc.assert(fc.property(figures, fc.nat(), fc.integer({ min: 80, max: 210 }), fc.double({ min: 0.15, max: 4, noNaN: true }), ({ figure, frame }, pose, height, size) => {
      const ground = groundOf(figure, frame);
      const presets = posesOf(figure.kind);
      const changed = [
        withPreset(figure, presets[pose % presets.length], frame),
        turnFigure(figure, 'back', frame),
        scaleFigure(figure, size, frame),
        withLook(figure, { build: 1.7 }, frame),
        ...(figure.kind === 'person' ? [withLook(figure, { gender: 'male' }, frame), withAge(figure, 'child', frame), withHeight(figure, height, frame)] : []),
      ];
      for (const f of changed) {
        // One grown past the top edge goes out at its feet.
        if (Math.abs(trunk(f, frame)[1]) > frame.h * 1e-6) expect(Math.abs(groundOf(f, frame) - ground)).toBeLessThan(Math.max(frame.w, frame.h) * 1e-6);
      }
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

  it('keeps the hips inside the picture while it is moved', () => {
    const f = moveFigure(newFigure('person', 0.5, SQUARE, []), 5000, -5000, SQUARE);
    expect([f.x, f.y]).toEqual([1, 0]);
  });

  it('stays in sight when it is cut off below and laid down, made smaller or shorter', () => {
    const low = moveFigure(newFigure('person', 0.5, SQUARE, []), 0, 5000, SQUARE);
    if (low.kind !== 'person') throw new Error('not a person');
    for (const f of [withPreset(low, 'lie', SQUARE), scaleFigure(low, 0.15, SQUARE), withHeight(low, 80, SQUARE)]) {
      expect(boxOf(f, SQUARE).y).toBeLessThan(SQUARE.h - 10);
    }
  });

  it('goes out at its feet once its hips or trunk has grown to the top edge, and is dragged from there', () => {
    for (const kind of ['person', 'horse'] as const) {
      const f = newFigure(kind, 0.5, SQUARE, []);
      const large = scaleFigure(f, 4, SQUARE);
      expect(trunk(large, SQUARE)[1]).toBeCloseTo(0, 6);
      expect(groundOf(large, SQUARE)).toBeGreaterThan(groundOf(f, SQUARE));
      expect(trunk(moveFigure(large, -2, 4, SQUARE), SQUARE)[1]).toBeCloseTo(4, 6);
    }
  });

  it('keeps a person by the hips and an animal by its trunk in the picture whatever is done, and never jumps', () => {
    const steps = fc.array(fc.tuple(fc.nat(6), fc.nat(), fc.double({ min: -1, max: 1, noNaN: true }), fc.double({ min: -1, max: 1, noNaN: true })), { maxLength: 9 });
    fc.assert(fc.property(figures, steps, frames, ({ figure, frame }, todo, other) => {
      let f = figure;
      let at = frame;
      for (const [what, pick, a, b] of todo) {
        if (what === 0) f = moveFigure(f, a * 3 * at.w, b * 3 * at.h, at);
        if (what === 1) f = scaleFigure(f, 2 + 2 * a, at);
        if (what === 2) f = turnFigure(f, FACINGS[pick % 4], at);
        if (what === 3) f = withPreset(f, posesOf(f.kind)[pick % posesOf(f.kind).length], at);
        if (what === 4) f = flipFigure(f, at);
        if (what === 5) f = pullHandle(f, handlesOf(f)[pick % handlesOf(f).length], [a * 3 * at.w, b * 3 * at.h], at);
        if (what === 6) { const next = at === frame ? other : frame; f = reframe(f, at, next); at = next; }
        const [x, y] = trunk(f, at);
        expect(x / at.w).toBeGreaterThan(-1e-6);
        expect(x / at.w).toBeLessThan(1 + 1e-6);
        expect(y / at.h).toBeGreaterThan(-1e-6);
        expect(y / at.h).toBeLessThan(1 + 1e-6);
        for (const g of [scaleFigure(f, f.size / 2, at), withPreset(f, 'lie', at), flipFigure(f, at)]) expect(Math.abs(trunk(g, at)[0] - x) / at.w).toBeLessThan(1e-6);
      }
    }));
  });

  it('keeps the trunk of an animal at the edge in the picture when its shoulders are pulled out', () => {
    for (const kind of ['dog', 'cat', 'horse'] as const) {
      const f = moveFigure(turnFigure(newFigure(kind, 0.5, SQUARE, []), 'right', SQUARE), -5000, 0, SQUARE);
      expect(trunk(pullHandle(f, 'sh', [-900, jointsOf(f, SQUARE).hip[1]], SQUARE), SQUARE)[0]).toBeCloseTo(0, 6);
    }
  });

  it('leaves the joint a pulled part turns about where it is drawn, and the figure where it was put, held at an edge or not', () => {
    const wrong: string[] = [];
    for (const f of EVERY) {
      for (const [dx, dy] of [[0, 0], [5000, 0], [-5000, 0], [0, 5000], [0, -5000]]) {
        const at = withPreset(moveFigure(f, dx, dy, SQUARE), posesOf(f.kind).at(-1)!, SQUARE);
        const joints = jointsOf(at, SQUARE);
        // An animal pulled by its shoulders may take its trunk out, and is then held back by it.
        for (const handle of handlesOf(at).filter((name) => name !== 'sh')) {
          const [root, end] = ends(at, handle);
          const pulled = pullHandle(at, handle, [joints[end][0] + 30, joints[end][1] - 30], SQUARE);
          expect([pulled.x, pulled.y]).toEqual([at.x, at.y]);
          const now = jointsOf(pulled, SQUARE);
          if (Math.hypot(now[root][0] - joints[root][0], now[root][1] - joints[root][1]) > 1e-6) wrong.push(`${f.kind} ${f.facing} ${handle} ${dx} ${dy}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('brings the hand of someone held at the bottom edge to the pointer', () => {
    const f = withPreset(moveFigure(newFigure('person', 0.5, SQUARE, []), 0, 300, SQUARE), 'lie', SQUARE);
    const [x, y] = jointsOf(f, SQUARE).rSh;
    const hand = jointsOf(pullHandle(f, 'rHa', [x + 40, y - 80], SQUARE), SQUARE).rHa;
    expect(hand[0]).toBeCloseTo(x + 40, 3);
    expect(hand[1]).toBeCloseTo(y - 80, 3);
  });

  it('keeps the hips of an animal held at the bottom edge when its shoulders are pulled up', () => {
    for (const kind of ['dog', 'cat', 'horse'] as const) {
      const f = withPreset(moveFigure(newFigure(kind, 0.5, SQUARE, []), 0, 5000, SQUARE), 'lie', SQUARE);
      const { hip, sh } = jointsOf(f, SQUARE);
      const now = jointsOf(pullHandle(f, 'sh', [sh[0], sh[1] - 150], SQUARE), SQUARE);
      expect(now.hip[1]).toBeCloseTo(hip[1], 6);
      expect(now.sh[1]).toBeLessThan(sh[1] - 100);
    }
  });

  it('goes back to where it stood once it fits again, and is moved from where it is drawn', () => {
    const TALL: Frame = { w: 576, h: 1024 };
    const f = newFigure('person', 0.5, SQUARE, []);
    const low = moveFigure(scaleFigure(f, 1.3, SQUARE), 0, 300, SQUARE);
    if (low.kind !== 'person' || f.kind !== 'person') throw new Error('not a person');
    const lying = withPreset(low, 'lie', SQUARE);
    expect(jointsOf(lying, SQUARE).hip[1]).toBeCloseTo(1024, 6);
    const pairs: [PoseFigure, PoseFigure][] = [
      [low, withPreset(lying, 'stand', SQUARE)],
      [low, withAge(withAge(low, 'child', SQUARE), 'adult', SQUARE)],
      [low, reframe(reframe(low, SQUARE, TALL), TALL, SQUARE)],
      [f, scaleFigure(scaleFigure(f, 4, SQUARE), 1, SQUARE)],
    ];
    for (const [was, now] of pairs) {
      const [hip, back] = [was, now].map((g) => jointsOf(g, SQUARE).hip);
      expect(back[0]).toBeCloseTo(hip[0], 6);
      expect(back[1]).toBeCloseTo(hip[1], 6);
    }
    expect(jointsOf(moveFigure(lying, 0, -30, SQUARE), SQUARE).hip[1]).toBeCloseTo(994, 6);
  });

  it('is sized with its top under the pointer in every pose, however small or large and wherever it is held', () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const frame of [SQUARE, { w: 1024, h: 576 }]) {
      const px = 1024 / 440;
      for (const f of EVERY) {
        for (const size of [0.15, 0.3, 1, 4]) {
          for (const down of [-5000, 0, 5000]) {
            // Sized once it is held, which leaves some drawn above the ground they were put on.
            const at = scaleFigure(moveFigure(reframe(f, SQUARE, frame), 0, down, frame), size, frame);
            const { y } = boxOf(at, frame);
            if (y < 0) continue;
            for (const by of [-150, -20, 0, 20, 400]) {
              const now = stretchFigure(at, by * px, px, frame);
              const top = boxOf(now, frame).y;
              if (now.size === 0.15 || now.size === 4 || trunk(now, frame)[1] < 1e-6) continue;
              seen += 1;
              if (Math.abs(top - y - by * px) > 1e-6) wrong.push(`${f.kind} ${f.preset} ${f.facing} ${size} ${down} ${by}`);
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(seen).toBeGreaterThan(5000);
  });

  it('is sized down to the least there is in one drag, however large', () => {
    const large = scaleFigure(withPreset(newFigure('person', 0.5, SQUARE, []), 'lie', SQUARE), 4, SQUARE);
    expect(stretchFigure(large, 5000, 2, SQUARE).size).toBe(0.15);
  });

  it('is sized without a jump when its top is above the picture, and slowly when it is flat there', () => {
    const large = scaleFigure(newFigure('person', 0.5, SQUARE, []), 3, SQUARE);
    expect(boxOf(large, SQUARE).y).toBeLessThan(0);
    expect(stretchFigure(large, 0, 1, SQUARE).size).toBeCloseTo(3, 6);
    const flat = moveFigure(withPreset(turnFigure(newFigure('person', 0.5, SQUARE, []), 'right', SQUARE), 'lie', SQUARE), 0, -5000, SQUARE);
    expect(boxOf(flat, SQUARE).y).toBeLessThan(0);
    // Less than 20 screen pixels are left between the waiting square and the ground.
    const px = 1024 / 440;
    expect(groundOf(flat, SQUARE) - 5 * px).toBeLessThan(20 * px);
    expect(stretchFigure(flat, -10 * px, px, SQUARE).size).toBeCloseTo(1.5, 6);
  });

  it('is sized by its own corner while that shows in the empty band above a wide picture', () => {
    const WIDE: Frame = { w: 1024, h: 576 };
    const px = 1024 / 504;
    const large = scaleFigure(newFigure('person', 0.5, WIDE, []), 1.3, WIDE);
    const { y } = boxOf(large, WIDE);
    expect(y).toBeLessThan(-20);
    expect(boxOf(stretchFigure(large, 15, px, WIDE, -224), WIDE).y).toBeCloseTo(y + 15, 6);
    expect(boxOf(stretchFigure(large, 15, px, WIDE), WIDE).y).not.toBeCloseTo(y + 15, 0);
  });

  it('stays on its ground and in its place in a picture of another shape, and comes back as it was', () => {
    const TALL: Frame = { w: 576, h: 1024 };
    for (const other of [SQUARE, { w: 1024, h: 576 }]) {
      for (const kind of KINDS) {
        const f = moveFigure(newFigure(kind, 0.5, TALL, []), 60, -100, TALL);
        const now = reframe(f, TALL, other);
        expect(groundOf(now, other) / other.h).toBeCloseTo(groundOf(f, TALL) / TALL.h, 6);
        expect(trunk(now, other)[0] / other.w).toBeCloseTo(trunk(f, TALL)[0] / TALL.w, 6);
        const back = reframe(now, other, TALL);
        expect(back.x).toBeCloseTo(f.x, 6);
        expect(back.y).toBeCloseTo(f.y, 6);
      }
    }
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
    const third = copyFigure(first, [first, second], SQUARE);
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    expect(third).toMatchObject({ kind: 'person', x: first.x + 0.12 });
  });

  it('knows a figure still in its preset from one that was dragged', () => {
    const f = turnFigure(newFigure('person', 0.5, SQUARE, []), 'back', SQUARE);
    expect(isPreset(f)).toBe(true);
    expect(isPreset(pullHandle(f, 'rHa', [300, 200], SQUARE))).toBe(false);
  });

  it('takes a bone within a hundredth of a degree of its pose for one nobody moved', () => {
    const f = newFigure('person', 0.5, SQUARE, []);
    if (f.kind !== 'person') throw new Error('not a person');
    const off = (by: number): PoseFigure => ({ ...f, bones: { ...f.bones, rFA: [f.bones.rFA[0] + by, f.bones.rFA[1]] } });
    expect(isPreset(off(0.009))).toBe(true);
    expect(isPreset(off(0.02))).toBe(false);
  });
});

it('lifts a foot of someone walking well off the ground, seen from the front or behind', () => {
  for (const facing of ['front', 'back'] as const) {
    const f = withPreset(turnFigure(newFigure('person', 0.5, SQUARE, []), facing, SQUARE), 'walk', SQUARE);
    const j = jointsOf(f, SQUARE);
    expect(Math.abs(j.rFo[1] - j.lFo[1])).toBeGreaterThan((groundOf(f, SQUARE) - j.crown[1]) * 0.13);
  }
});
