// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The figures of a pose image (inner#1827): their poses, where their joints are, and what dragging, turning and
 * sizing do to them. A figure stores each bone as its angle in the picture (0 points down, 90 to the picture's right)
 * and the share of its length that shows, which is how a limb reaching toward the viewer is drawn shorter. Everything
 * here is arithmetic over that; the drawing is `pose-shapes.ts`.
 */

import { POSE_SIZE, type PoseFigure, type PoseScene } from '@breatic/shared';

import { EMPTY_IMAGE_DEFAULT } from '@web/spaces/canvas/empty-image/empty-image-size';
import { clamp } from '@web/lib/crop-math';

/** The size of the picture in pixels. */
export type Frame = Pick<PoseScene, 'w' | 'h'>;
/** A place in the picture, in pixels. */
export type Point = readonly [number, number];
/** What a figure is. */
export type PoseKind = PoseFigure['kind'];
/** The way a figure faces. */
export type Facing = PoseFigure['facing'];
/** Every pose any figure has. */
export type Preset = PoseFigure['preset'];
/** A person. */
export type PersonFigure = Extract<PoseFigure, { kind: 'person' }>;
/** How old a person looks. */
export type Age = PersonFigure['age'];
type Bone = [angle: number, share: number];
type Bones = Record<string, Bone>;

/** The four facings, in the order the panel offers them. */
export const FACINGS: readonly Facing[] = ['front', 'back', 'left', 'right'];

/** A person's parts as shares of their full height, by age; `thick` is how thick the limbs look at that age. */
const ADULT = { head: 0.135, neck: 0.03, torso: 0.3, upperArm: 0.165, forearm: 0.165, thigh: 0.25, shin: 0.235, thick: 1 };
export const BODY: Record<Age, typeof ADULT> = {
  adult: ADULT,
  elder: ADULT,
  teen: { head: 0.15, neck: 0.03, torso: 0.295, upperArm: 0.16, forearm: 0.16, thigh: 0.245, shin: 0.23, thick: 0.92 },
  child: { head: 0.205, neck: 0.02, torso: 0.29, upperArm: 0.14, forearm: 0.135, thigh: 0.21, shin: 0.2, thick: 1.1 },
};
/** The height an age starts at, in centimetres. */
const AGE_HEIGHT: Record<Age, number> = { child: 120, teen: 158, adult: 172, elder: 166 };

/** An animal's parts as shares of a 170 cm person, and the size it is added at. */
export const ANIMAL = {
  dog: { body: 0.36, f1: 0.17, f2: 0.16, h1: 0.17, h2: 0.17, neck: 0.13, head: 0.13, tail: 0.18, bodyWidth: 0.14, legWidth: 0.048, size: 1 },
  cat: { body: 0.24, f1: 0.1, f2: 0.095, h1: 0.1, h2: 0.105, neck: 0.075, head: 0.105, tail: 0.22, bodyWidth: 0.092, legWidth: 0.032, size: 1.4 },
  horse: { body: 0.72, f1: 0.38, f2: 0.38, h1: 0.38, h2: 0.4, neck: 0.42, head: 0.2, tail: 0.36, bodyWidth: 0.27, legWidth: 0.075, size: 0.56 },
};

/** A pose as seen from the front and from the picture's right; a bare number shows its whole length. */
type Drawn = Record<string, number | Bone>;
const STAND_FRONT: Drawn = { torso: 180, head: 180, rUA: -10, rFA: -4, lUA: 10, lFA: 4, rT: -4, rS: -2, lT: 4, lS: 2 };
const STAND_SIDE: Drawn = { torso: 180, head: 180, rUA: -6, rFA: 8, lUA: 8, lFA: 18, rT: 2, rS: -3, lT: 7, lS: 0 };
const PERSON_POSES: Record<PersonFigure['preset'], [front: Drawn, side: Drawn]> = {
  stand: [STAND_FRONT, STAND_SIDE],
  sit: [{ ...STAND_FRONT, rUA: -16, rFA: 12, lUA: 16, lFA: -12, rT: [-16, 0.42], rS: -2, lT: [16, 0.42], lS: 2 }, { ...STAND_SIDE, rUA: 18, rFA: 62, lUA: 26, lFA: 70, rT: 88, rS: 2, lT: 82, lS: 8 }],
  walk: [{ ...STAND_FRONT, rUA: -26, rFA: [-8, 0.7], lUA: 26, lFA: [-30, 0.55], rT: -8, rS: -1, lT: [12, 0.85], lS: [6, 0.5] }, { ...STAND_SIDE, torso: 178, rUA: -30, rFA: -4, lUA: 34, lFA: 58, rT: 30, rS: 4, lT: -18, lS: -44 }],
  run: [{ ...STAND_FRONT, rUA: -28, rFA: [-160, 0.75], lUA: 30, lFA: [18, 0.65], rT: [-6, 0.75], rS: -2, lT: 6, lS: [10, 0.4] }, { ...STAND_SIDE, torso: 167, head: 172, rUA: -58, rFA: 28, lUA: 42, lFA: 128, rT: 66, rS: -12, lT: -24, lS: -96 }],
  squat: [{ ...STAND_FRONT, rUA: -20, rFA: 32, lUA: 20, lFA: -32, rT: [-66, 0.8], rS: [12, 0.8], lT: [66, 0.8], lS: [-12, 0.8] }, { ...STAND_SIDE, torso: 158, head: 172, rUA: 48, rFA: 84, lUA: 56, lFA: 92, rT: 102, rS: -28, lT: 96, lS: -22 }],
  kneel: [{ ...STAND_FRONT, rT: -5, rS: [-4, 0.22], lT: 5, lS: [4, 0.22] }, { ...STAND_SIDE, rT: 3, rS: -88, lT: 10, lS: -84 }],
  lie: [{ torso: -90, head: -90, rUA: 82, rFA: 88, lUA: 98, lFA: 92, rT: 92, rS: 90, lT: 88, lS: 90 }, { torso: -90, head: -90, rUA: 84, rFA: 90, lUA: 84, lFA: 90, rT: 90, rS: 90, lT: 96, lS: 86 }],
  wave: [{ ...STAND_FRONT, rUA: -112, rFA: -172 }, { ...STAND_SIDE, rUA: 128, rFA: 168 }],
};
const ANIMAL_FRONT: Drawn = { body: [0, 0.1], neck: 180, head: 0, tail: [180, 0.8], rF1: 0, rF2: 0, lF1: 0, lF2: 0, rH1: -4, rH2: 2, lH1: 4, lH2: -2 };
const ANIMAL_SIDE: Drawn = { body: 90, neck: 140, head: 86, tail: -122, rF1: 3, rF2: -3, lF1: 12, lF2: 4, rH1: 14, rH2: -14, lH1: 2, lH2: -22 };
const ANIMAL_POSES: Record<Exclude<PoseFigure, PersonFigure>['preset'], [front: Drawn, side: Drawn]> = {
  stand: [ANIMAL_FRONT, ANIMAL_SIDE],
  sit: [
    { ...ANIMAL_FRONT, body: [180, 0.62], rH1: [-68, 0.75], rH2: [16, 0.45], lH1: [68, 0.75], lH2: [-16, 0.45], tail: 110 },
    { ...ANIMAL_SIDE, body: 142, neck: 152, head: 88, tail: -84, rF1: 4, rF2: 0, lF1: 12, lF2: 6, rH1: 80, rH2: -74, lH1: 72, lH2: -66 },
  ],
  walk: [
    { ...ANIMAL_FRONT, lF1: 4, lF2: [2, 0.6], rH2: [2, 0.7] },
    { ...ANIMAL_SIDE, rF1: 26, rF2: 10, lF1: -14, lF2: -30, rH1: -12, rH2: -36, lH1: 34, lH2: 4 },
  ],
  run: [
    { ...ANIMAL_FRONT, rF1: [-6, 0.8], rF2: [0, 0.9], lF1: 5, lF2: [2, 0.35], rH2: [2, 0.4], lH2: [-2, 0.7] },
    { ...ANIMAL_SIDE, body: 94, neck: 124, head: 84, tail: -98, rF1: 72, rF2: 48, lF1: 52, lF2: 76, rH1: -46, rH2: -70, lH1: -30, lH2: -74 },
  ],
  rear: [
    { ...ANIMAL_FRONT, body: [180, 0.85], rF1: [-24, 0.6], rF2: [8, 0.5], lF1: [24, 0.6], lF2: [-8, 0.5], tail: [0, 0.7] },
    { ...ANIMAL_SIDE, body: 146, neck: 150, head: 82, tail: -36, rF1: 84, rF2: 14, lF1: 100, lF2: 34, rH1: 14, rH2: -16, lH1: 0, lH2: -24 },
  ],
  lie: [
    { ...ANIMAL_FRONT, body: [180, 0.08], rF1: [-20, 0.35], rF2: [0, 0.4], lF1: [20, 0.35], lF2: [0, 0.4], rH1: [-74, 0.6], rH2: [0, 0.3], lH1: [74, 0.6], lH2: [0, 0.3], tail: 110 },
    { ...ANIMAL_SIDE, body: 100, neck: 150, head: 88, tail: -78, rF1: -38, rF2: 90, lF1: -30, lF2: 90, rH1: 76, rH2: -80, lH1: 70, lH2: -74 },
  ],
};
const PRESETS: Record<PoseKind, readonly Preset[]> = {
  person: ['stand', 'sit', 'walk', 'run', 'squat', 'kneel', 'lie', 'wave'],
  dog: ['stand', 'sit', 'walk', 'run', 'lie'],
  cat: ['stand', 'sit', 'walk', 'run', 'lie'],
  horse: ['stand', 'walk', 'run', 'rear', 'lie'],
};

/**
 * The poses a figure can be put in, in the order the panel offers them.
 * @param kind - What the figure is.
 * @returns The poses.
 */
export function posesOf(kind: PoseKind): readonly Preset[] {
  return PRESETS[kind];
}

/**
 * Whether a facing is a side view.
 * @param facing - The facing.
 * @returns True for left and right.
 */
export function isSide(facing: Facing): boolean {
  return facing === 'left' || facing === 'right';
}

/**
 * Which way a pose is drawn: poses are written for front and right, and mirrored for back and left.
 * @param facing - The facing.
 * @returns 1 as written, -1 mirrored.
 */
export function sense(facing: Facing): 1 | -1 {
  return facing === 'front' || facing === 'right' ? 1 : -1;
}

/**
 * The step one pixel along an angle.
 * @param angle - Degrees; 0 points down, 90 to the picture's right.
 * @returns The step.
 */
export function direction(angle: number): Point {
  return [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
}

/**
 * The place a length away along an angle.
 * @param from - The place it starts at.
 * @param length - How far, in pixels.
 * @param angle - Which way, in degrees.
 * @returns The place.
 */
export function along(from: Point, length: number, angle: number): Point {
  const [dx, dy] = direction(angle);
  return [from[0] + dx * length, from[1] + dy * length];
}

/**
 * The angle from one place to another.
 * @param from - The place looked from.
 * @param to - The place looked at.
 * @returns Degrees.
 */
function angleTo(from: Point, to: Point): number {
  return (Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI;
}

/**
 * The same angle between -180 and 180, so a bone dragged round and round stays a storable number.
 * @param angle - Degrees.
 * @returns Degrees.
 */
function wrap(angle: number): number {
  return angle - 360 * Math.round(angle / 360);
}

/**
 * A figure's bones, looked up by name.
 * @param f - The figure.
 * @returns Its bones.
 */
export function bonesOf(f: PoseFigure): Bones {
  return f.bones as Bones;
}

/**
 * The figure with other bones, which are the ones its kind has.
 * @param f - The figure.
 * @param bones - Its new bones.
 * @returns The figure.
 */
function withBones<F extends PoseFigure>(f: F, bones: Bones): F {
  return { ...f, bones };
}

/**
 * A pose's bones as seen from a facing.
 * @param kind - What the figure is.
 * @param preset - The pose.
 * @param facing - The way it faces.
 * @returns Its bones.
 */
function presetBones(kind: PoseKind, preset: Preset, facing: Facing): Bones {
  const poses = kind === 'person' ? PERSON_POSES : ANIMAL_POSES;
  const [front, side] = poses[preset as keyof typeof poses];
  const m = sense(facing);
  const bones = Object.fromEntries(Object.entries(isSide(facing) ? side : front).map(([name, drawn]): [string, Bone] => {
    const [angle, share] = typeof drawn === 'number' ? [drawn, 1] : drawn;
    return [name, [angle * m, share]];
  }));
  // Seen from behind, a standing animal's shoulders are farther away, so higher in the picture than its hips.
  if (kind !== 'person' && facing === 'back' && Math.abs(bones.body[0]) === 0) bones.body = [180, bones.body[1]];
  return bones;
}

/**
 * Whether two bones are drawn alike.
 * @param a - One bone.
 * @param b - The other.
 * @returns True when they are.
 */
export function same(a: Bone, b: Bone): boolean {
  return Math.abs(wrap(a[0] - b[0])) < 0.01 && Math.abs(a[1] - b[1]) < 1e-9;
}

/**
 * Bones with the right limbs doing what the left ones did. From the front or back that is the picture mirrored; from
 * the side both limbs already point the same way.
 * @param bones - The bones.
 * @param facing - Where the figure faces.
 * @returns The bones, swapped.
 */
function swapped(bones: Bones, facing: Facing): Bones {
  const m = isSide(facing) ? 1 : -1;
  return Object.fromEntries(Object.entries(bones).map(([name, [angle, share]]): [string, Bone] =>
    [name.replace(/^[rl](?=[A-Z])/, (s) => (s === 'r' ? 'l' : 'r')), [angle * m, share]]));
}

/**
 * The bones of a figure's pose before the user moved any, seen from a side.
 * @param f - The figure.
 * @param facing - The side it is seen from, its own when left out.
 * @returns Every bone.
 */
function posedBones(f: PoseFigure, facing: Facing = f.facing): Bones {
  const seen = presetBones(f.kind, f.preset, facing);
  return f.mirrored === true ? swapped(seen, facing) : seen;
}

/**
 * The bones the user has moved away from the figure's pose.
 * @param f - The figure.
 * @returns Their names.
 */
export function movedBones(f: PoseFigure): string[] {
  const bones = bonesOf(f);
  return Object.entries(posedBones(f)).filter(([name, bone]) => !same(bone, bones[name])).map(([name]) => name);
}

/**
 * How far a bone has been turned away from the figure's pose, either way.
 * @param f - The person.
 * @param bone - The bone.
 * @returns Degrees, 180 at most.
 */
export function turnedBy(f: PersonFigure, bone: 'torso' | 'head'): number {
  return Math.abs(wrap(f.bones[bone][0] - posedBones(f)[bone][0]));
}

/**
 * Whether a figure is still in its pose as it was picked.
 * @param f - The figure.
 * @returns True when nothing was dragged.
 */
export function isPreset(f: PoseFigure): boolean {
  return movedBones(f).length === 0;
}

/** Every joint by its name; the letters are the figure's own right and left. */
export type Joints = Record<string, Point>;

/**
 * How many pixels the height takes that a figure's parts are shares of: a person's own height, and for an animal that of
 * a 170 cm person drawn at the animal's size.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns Pixels.
 */
export function unitOf(f: PoseFigure, frame: Frame): number {
  return f.size * 0.8 * Math.min(frame.w, frame.h) * (f.kind === 'person' ? f.height / 170 : 1);
}

/**
 * Where every joint is.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns The joints, in pixels.
 */
export function jointsOf(f: PoseFigure, frame: Frame): Joints {
  return ownJoints(held(f, frame), frame);
}

/**
 * Where every joint would be without the picture's edges, which is what a figure keeps.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns The joints, in pixels.
 */
function ownJoints(f: PoseFigure, frame: Frame): Joints {
  const u = unitOf(f, frame);
  const bones = bonesOf(f);
  const hip: Point = [f.x * frame.w, f.y * frame.h];
  /**
   * The far end of a bone.
   * @param from - Its near end.
   * @param bone - Its name.
   * @param length - Its whole length as a share of the figure.
   * @returns The place.
   */
  const reach = (from: Point, bone: string, length: number): Point => along(from, length * u * bones[bone][1], bones[bone][0]);
  const j: Joints = { hip };
  if (f.kind === 'person') {
    const body = BODY[f.age];
    j.neck = reach(hip, 'torso', body.torso);
    j.head = along(j.neck, (body.neck + body.head / 2) * u, bones.head[0]);
    j.crown = along(j.head, (body.head / 2) * u, bones.head[0]);
    const [tx, ty] = direction(bones.torso[0]);
    const spread = (f.age === 'child' ? 0.82 : 1) * Math.sqrt(f.build) * u * (isSide(f.facing) ? 0 : sense(f.facing));
    /**
     * A place to the side of the spine.
     * @param from - The place on the spine.
     * @param width - How far aside, as a share of the figure.
     * @param down - How far down the spine, as a share of the figure.
     * @returns The place.
     */
    const across = (from: Point, width: number, down: number): Point => [from[0] + ty * width * spread - tx * down * u, from[1] - tx * width * spread - ty * down * u];
    const shoulder = f.gender === 'male' ? 0.108 : 0.088;
    const hips = f.gender === 'male' ? 0.052 : 0.06;
    for (const [s, m] of [['r', 1], ['l', -1]] as const) {
      j[`${s}Sh`] = across(j.neck, shoulder * m, 0.028);
      j[`${s}Hip`] = across(hip, hips * m, 0);
      j[`${s}El`] = reach(j[`${s}Sh`], `${s}UA`, body.upperArm);
      j[`${s}Ha`] = reach(j[`${s}El`], `${s}FA`, body.forearm);
      j[`${s}Kn`] = reach(j[`${s}Hip`], `${s}T`, body.thigh);
      j[`${s}Fo`] = reach(j[`${s}Kn`], `${s}S`, body.shin);
    }
    return j;
  }
  const parts = ANIMAL[f.kind];
  const width = parts.bodyWidth * 0.36 * Math.sqrt(f.build) * u * (isSide(f.facing) ? 0 : -sense(f.facing));
  j.sh = reach(hip, 'body', parts.body);
  j.head = reach(j.sh, 'neck', parts.neck);
  j.crown = along(j.head, parts.head * 0.5 * u, bones.neck[0]);
  j.nose = reach(j.head, 'head', isSide(f.facing) ? parts.head : parts.head * 0.5);
  j.tail = reach(hip, 'tail', parts.tail);
  for (const [s, m] of [['r', 1], ['l', -1]] as const) {
    j[`${s}FT`] = [j.sh[0] + m * width, j.sh[1]];
    j[`${s}HT`] = [hip[0] + m * width * 1.15, hip[1]];
    j[`${s}FK`] = reach(j[`${s}FT`], `${s}F1`, parts.f1);
    j[`${s}FP`] = reach(j[`${s}FK`], `${s}F2`, parts.f2);
    j[`${s}HK`] = reach(j[`${s}HT`], `${s}H1`, parts.h1);
    j[`${s}HP`] = reach(j[`${s}HK`], `${s}H2`, parts.h2);
  }
  return j;
}

/**
 * The box a figure is drawn in.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns The box, in pixels.
 */
export function boxOf(f: PoseFigure, frame: Frame): { x: number; y: number; w: number; h: number } {
  const j = jointsOf(f, frame);
  const u = unitOf(f, frame);
  const head = (f.kind === 'person' ? BODY[f.age].head * 0.56 : ANIMAL[f.kind].head * 0.7) * u;
  const pad = 0.045 * u;
  const reaches = [...Object.values(j).map((p) => [p, pad] as const), [j.head, head] as const];
  const x = Math.min(...reaches.map(([p, r]) => p[0] - r));
  const y = Math.min(...reaches.map(([p, r]) => p[1] - r));
  return { x, y, w: Math.max(...reaches.map(([p, r]) => p[0] + r)) - x, h: Math.max(...reaches.map(([p, r]) => p[1] + r)) - y };
}

/**
 * The middle of a figure across the picture, which is what orders figures from left to right.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns Pixels from the left.
 */
export function middleOf(f: PoseFigure, frame: Frame): number {
  const box = boxOf(f, frame);
  return box.x + box.w / 2;
}

/**
 * The ground a figure stands on: its lowest joint.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns Pixels from the top.
 */
export function groundOf(f: PoseFigure, frame: Frame): number {
  return lowest(jointsOf(f, frame));
}

/**
 * The lowest of some joints.
 * @param joints - The joints.
 * @returns Pixels from the top.
 */
function lowest(joints: Joints): number {
  return Math.max(...Object.values(joints).map((p) => p[1]));
}

/**
 * The place a figure is held by: a person's hips, and for an animal, whose body lies all to one side of its hips, the
 * middle of its trunk.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns Shares of the picture's width and height.
 */
function anchorOf(f: PoseFigure, frame: Frame): Point {
  if (f.kind === 'person') return [f.x, f.y];
  const { hip, sh } = ownJoints(f, frame);
  return [(hip[0] + sh[0]) / 2 / frame.w, (hip[1] + sh[1]) / 2 / frame.h];
}

/**
 * A figure at the place it is drawn: moved back until its anchor is inside the picture, so there is always something of
 * it to see and to press. It keeps its own place, so it goes back there when it fits again.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns The figure.
 */
export function held<F extends PoseFigure>(f: F, frame: Frame): F {
  const [x, y] = anchorOf(f, frame);
  return { ...f, x: f.x + clamp(x, 0, 1) - x, y: f.y + clamp(y, 0, 1) - y };
}

/**
 * A changed figure, moved back to where it stood: on the same ground, with its anchor where it was.
 * @param was - The figure before.
 * @param now - The figure after.
 * @param frame - The picture's size.
 * @param before - The size the picture had before, when that changed too.
 * @returns The figure after, where it stood.
 */
function keepGround<F extends PoseFigure>(was: PoseFigure, now: F, frame: Frame, before: Frame = frame): F {
  return {
    ...now,
    x: now.x + anchorOf(was, before)[0] - anchorOf(now, frame)[0],
    y: now.y + lowest(ownJoints(was, before)) / before.h - lowest(ownJoints(now, frame)) / frame.h,
  };
}

/**
 * A figure in a picture that took another size.
 * @param f - The figure.
 * @param before - The size the picture had.
 * @param frame - The size it has now.
 * @returns The figure, on the same ground.
 */
export function reframe(f: PoseFigure, before: Frame, frame: Frame): PoseFigure {
  return keepGround(f, f, frame, before);
}

/**
 * The figure in another pose.
 * @param f - The figure.
 * @param preset - One of the poses its kind has ({@link posesOf}).
 * @param frame - The picture's size.
 * @returns The figure, on the same ground.
 */
export function withPreset(f: PoseFigure, preset: Preset, frame: Frame): PoseFigure {
  return keepGround(f, withBones({ ...f, preset, mirrored: false } as PoseFigure, presetBones(f.kind, preset, f.facing)), frame);
}

/**
 * A person at another age, at the height that age starts at.
 * @param f - The person.
 * @param age - The age.
 * @param frame - The picture's size.
 * @returns The person, on the same ground.
 */
export function withAge(f: PersonFigure, age: Age, frame: Frame): PersonFigure {
  return keepGround(f, { ...f, age, height: AGE_HEIGHT[age] }, frame);
}

/**
 * A person of another height.
 * @param f - The person.
 * @param height - Centimetres.
 * @param frame - The picture's size.
 * @returns The person, on the same ground.
 */
export function withHeight(f: PersonFigure, height: number, frame: Frame): PersonFigure {
  return keepGround(f, { ...f, height }, frame);
}

/**
 * A figure with another build, or a person of another gender.
 * @param f - The figure.
 * @param look - What changes.
 * @param frame - The picture's size.
 * @returns The figure, on the same ground.
 */
export function withLook(f: PoseFigure, look: Partial<Pick<PersonFigure, 'gender' | 'build'>>, frame: Frame): PoseFigure {
  return keepGround(f, { ...f, ...look } as PoseFigure, frame);
}

/**
 * A figure drawn larger or smaller.
 * @param f - The figure.
 * @param size - Its new size, held to what a figure can be.
 * @param frame - The picture's size.
 * @returns The figure, on the same ground.
 */
export function scaleFigure(f: PoseFigure, size: number, frame: Frame): PoseFigure {
  return keepGround(f, { ...f, size: clamp(size, POSE_SIZE.min, POSE_SIZE.max) }, frame);
}

/**
 * A figure sized by its corner square, which keeps its top under the pointer. The square of one whose top is out of
 * view waits just inside; the figure is then sized in proportion to the height under the square, so it starts without a
 * jump and its top catches up.
 * @param f - The figure.
 * @param dy - How far the square was dragged down, in pixels of the picture.
 * @param px - One screen pixel, in pixels of the picture.
 * @param frame - The picture's size.
 * @param top - The upper edge of what is in view: the picture's own, or above it where a wide one leaves a band.
 * @returns The figure, on the same ground.
 */
export function stretchFigure(f: PoseFigure, dy: number, px: number, frame: Frame, top = 0): PoseFigure {
  const { y } = boxOf(f, frame);
  const from = y < top ? top + 5 * px : y;
  const ground = groundOf(f, frame);
  const anchor = anchorOf(held(f, frame), frame)[1] * frame.h;
  /**
   * The height to size by: a flat figure at the top edge has next to nothing under the waiting square.
   * @param foot - The lower end of it.
   * @returns The height.
   */
  const height = (foot: number): number => Math.max(foot - from, Math.min(20 * px, foot - y));
  // One held at the bottom edge is sized about the place it is held by, until it is large enough to stand on its own
  // ground again.
  const by = Math.min((Math.max(0, lowest(ownJoints(f, frame)) - ground) - dy) / height(ground), (frame.h - anchor - dy) / height(anchor));
  return scaleFigure(f, f.size * (1 + by), frame);
}

/**
 * A figure moved across the picture.
 * @param f - The figure.
 * @param dx - Pixels to the right.
 * @param dy - Pixels down.
 * @param frame - The picture's size.
 * @returns The figure.
 */
export function moveFigure(f: PoseFigure, dx: number, dy: number, frame: Frame): PoseFigure {
  const { x, y } = held(f, frame);
  return held({ ...f, x: x + dx / frame.w, y: y + dy / frame.h }, frame);
}

/**
 * A figure turned to another facing: it takes the pose as seen from there, and what the user moved is as far from it as
 * before, mirrored where the picture mirrors.
 * @param f - The figure.
 * @param facing - The new facing.
 * @param frame - The picture's size.
 * @returns The figure, on the same ground.
 */
export function turnFigure(f: PoseFigure, facing: Facing, frame: Frame): PoseFigure {
  const posed = posedBones(f);
  const bones = posedBones(f, facing);
  /**
   * Which way a side draws this figure's pose; a flipped front or back view is mirrored once more.
   * @param seen - The side.
   * @returns 1 as written, -1 mirrored.
   */
  const drawn = (seen: Facing): number => (f.mirrored === true && !isSide(seen) ? -1 : 1) * sense(seen);
  const m = drawn(f.facing) * drawn(facing);
  for (const name of movedBones(f)) bones[name] = [wrap(bones[name][0] + (bonesOf(f)[name][0] - posed[name][0]) * m), bones[name][1]];
  return keepGround(f, withBones({ ...f, facing }, bones), frame);
}

/**
 * A figure mirrored: a side view faces the other side, and a front or back view swaps its right limbs with its left. One
 * that looks the same mirrored stays as it is.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns The figure, on the same ground.
 */
export function flipFigure(f: PoseFigure, frame: Frame): PoseFigure {
  if (isSide(f.facing)) return turnFigure(f, f.facing === 'left' ? 'right' : 'left', frame);
  const bones = swapped(bonesOf(f), f.facing);
  if (Object.entries(bones).every(([name, bone]) => same(bone, bonesOf(f)[name]))) return f;
  return keepGround(f, withBones({ ...f, mirrored: f.mirrored !== true }, bones), frame);
}

/** A limb of two bones that follows its end: the joint it hangs from, its middle joint, and its bones. */
const LIMBS: Record<string, readonly [root: string, middle: string, upper: string, lower: string]> = {
  rHa: ['rSh', 'rEl', 'rUA', 'rFA'], lHa: ['lSh', 'lEl', 'lUA', 'lFA'], rFo: ['rHip', 'rKn', 'rT', 'rS'], lFo: ['lHip', 'lKn', 'lT', 'lS'],
  rFP: ['rFT', 'rFK', 'rF1', 'rF2'], lFP: ['lFT', 'lFK', 'lF1', 'lF2'], rHP: ['rHT', 'rHK', 'rH1', 'rH2'], lHP: ['lHT', 'lHK', 'lH1', 'lH2'],
};
/** A part that turns about a joint, first its own bone and then what hangs from it. */
const TURNS: Record<string, readonly [root: string, ...bones: string[]]> = {
  rEl: ['rSh', 'rUA', 'rFA'], lEl: ['lSh', 'lUA', 'lFA'], rKn: ['rHip', 'rT', 'rS'], lKn: ['lHip', 'lT', 'lS'],
  rFK: ['rFT', 'rF1', 'rF2'], lFK: ['lFT', 'lF1', 'lF2'], rHK: ['rHT', 'rH1', 'rH2'], lHK: ['lHT', 'lH1', 'lH2'],
  neck: ['hip', 'torso', 'head', 'rUA', 'rFA', 'lUA', 'lFA'], sh: ['hip', 'body', 'neck', 'head', 'rF1', 'rF2', 'lF1', 'lF2'],
  nose: ['head', 'head'], tail: ['hip', 'tail'],
};
const PERSON_HANDLES = ['head', 'neck', 'rEl', 'lEl', 'rHa', 'lHa', 'rKn', 'lKn', 'rFo', 'lFo'] as const;
const ANIMAL_HANDLES = ['head', 'sh', 'tail', 'rFK', 'lFK', 'rFP', 'lFP', 'rHK', 'lHK', 'rHP', 'lHP'] as const;

/**
 * The joints of a figure that can be dragged; the one named `head` is drawn at the crown.
 * @param f - The figure.
 * @returns Their names.
 */
export function handlesOf(f: PoseFigure): readonly string[] {
  if (f.kind === 'person') return PERSON_HANDLES;
  return isSide(f.facing) ? [...ANIMAL_HANDLES, 'nose'] : ANIMAL_HANDLES;
}

/**
 * The figure with one of its joints dragged to a place. A hand, foot or paw takes its whole limb along, bent the way
 * it already bends, and points a straight limb at a place out of reach; any other joint turns its part. Every part
 * keeps its length.
 * @param f - The figure.
 * @param handle - The joint, one of {@link handlesOf}.
 * @param to - Where it is dragged, in pixels.
 * @param frame - The picture's size.
 * @returns The figure.
 */
export function pullHandle(f: PoseFigure, handle: string, to: Point, frame: Frame): PoseFigure {
  const j = jointsOf(f, frame);
  const bones = { ...bonesOf(f) };
  /**
   * Turn a bone, which keeps its length.
   * @param bone - Its name.
   * @param angle - Its new angle, in degrees.
   */
  const point = (bone: string, angle: number): void => { bones[bone] = [wrap(angle), bones[bone][1]]; };
  const limb = LIMBS[handle];
  if (limb === undefined) {
    const [root, bone, ...rest] = handle !== 'head' ? TURNS[handle] : f.kind === 'person' ? ['neck', 'head'] : ['sh', 'neck', 'head'];
    const by = angleTo(j[root], to) - bones[bone][0];
    for (const name of [bone, ...rest]) point(name, bones[name][0] + by);
    // An animal is held by its trunk, so one pulled there is taken from where it is drawn.
    return withBones(handle === 'sh' ? held(f, frame) : f, bones);
  }
  const [root, middle, upper, lower] = limb;
  const a = Math.hypot(j[middle][0] - j[root][0], j[middle][1] - j[root][1]);
  const b = Math.hypot(j[handle][0] - j[middle][0], j[handle][1] - j[middle][1]);
  const wanted = Math.hypot(to[0] - j[root][0], to[1] - j[root][1]);
  // Never 0, where a limb folded onto its own root would divide by it.
  const reach = clamp(wanted, Math.abs(a - b) + (a + b) * 1e-5, a + b);
  const bent = Math.sin(((bones[lower][0] - bones[upper][0]) * Math.PI) / 180);
  // A nearly straight limb says nothing about its bend: from the front or back elbows and knees then go outward, from the side elbows go backward and knees forward.
  const natural = (isSide(f.facing) ? (/Fo|P$/.test(handle) ? -1 : 1) : handle.startsWith('r') ? 1 : -1) * sense(f.facing);
  const side = Math.abs(bent) > 0.18 ? Math.sign(bent) : natural;
  /**
   * The angle whose cosine is given.
   * @param cos - The cosine, a rounding error past 1 included.
   * @returns Degrees.
   */
  const corner = (cos: number): number => (Math.acos(clamp(cos, -1, 1)) * 180) / Math.PI;
  const straight = angleTo(j[root], to);
  point(upper, straight - side * corner((a * a + reach * reach - b * b) / (2 * a * reach)));
  point(lower, straight + side * corner((b * b + reach * reach - a * a) / (2 * b * reach)));
  return withBones(f, bones);
}

/**
 * The next number for a figure of this picture, one more than the highest it has.
 * @param figures - The figures it has.
 * @returns The number.
 */
function nextId(figures: readonly PoseFigure[]): number {
  return Math.max(0, ...figures.map((f) => f.id)) + 1;
}

/**
 * A new figure standing near the bottom of the picture: a woman facing the viewer, or an animal facing left.
 * @param kind - What it is.
 * @param x - Where its hips are, as a share of the picture's width.
 * @param frame - The picture's size.
 * @param figures - The figures already there.
 * @returns The figure.
 */
export function newFigure(kind: PoseKind, x: number, frame: Frame, figures: readonly PoseFigure[]): PoseFigure {
  const facing: Facing = kind === 'person' ? 'front' : 'left';
  const own = kind === 'person' ? { gender: 'female', age: 'adult', height: AGE_HEIGHT.adult, size: 1 } : { size: ANIMAL[kind].size };
  const f = { id: nextId(figures), kind, facing, preset: 'stand', build: 1, x, y: 0.5, ...own, bones: presetBones(kind, 'stand', facing) } as PoseFigure;
  return { ...f, y: f.y + (0.93 * frame.h - groundOf(f, frame)) / frame.h };
}

/**
 * A figure stood where the others leave room: whole inside the picture at the first wanted place nobody is at, or else
 * where the nearest of them is farthest away. Only its place across the picture changes.
 * @param f - The figure.
 * @param wanted - Where its middle may stand, as shares of the picture's width.
 * @param figures - The figures already there.
 * @param frame - The picture's size.
 * @returns The figure, on the same ground.
 */
export function placeFigure(f: PoseFigure, wanted: readonly number[], figures: readonly PoseFigure[], frame: Frame): PoseFigure {
  const half = boxOf(f, frame).w / 2 / frame.w + 0.02;
  const inside = Math.min(half, 0.5);
  // One nearly as wide as the picture may stand a little past its edge, or the places would run out. A wider one stands
  // past it anyway, and may be held near an edge, so it has the whole width.
  const edge = half > 0.5 ? 0 : Math.min(half, 0.3);
  const taken = figures.map((g) => middleOf(g, frame) / frame.w);
  /**
   * The figure stood at a place, or as near it as it is held.
   * @param x - The place.
   * @returns The figure.
   */
  const stood = (x: number): PoseFigure => ({ ...moveFigure(f, x * frame.w - middleOf(f, frame), 0, frame), y: f.y });
  /**
   * How much room a figure has where it stands.
   * @param g - The figure.
   * @returns How far the nearest other is.
   */
  const room = (g: PoseFigure): number => Math.min(...taken.map((x) => Math.abs(middleOf(g, frame) / frame.w - x)));
  return wanted.map((place) => stood(clamp(place, inside, 1 - inside))).find((g) => room(g) >= 0.08)
    ?? Array.from({ length: 65 }, (_, i) => stood(edge + ((1 - 2 * edge) * i) / 64)).reduce((best, g) => (room(g) > room(best) ? g : best));
}

/**
 * A copy of a figure beside it.
 * @param f - The figure.
 * @param figures - The figures already there.
 * @param frame - The picture's size.
 * @returns The copy.
 */
export function copyFigure(f: PoseFigure, figures: readonly PoseFigure[], frame: Frame): PoseFigure {
  const at = middleOf(f, frame) / frame.w;
  return placeFigure({ ...f, id: nextId(figures) }, [at + 0.12, at - 0.12], figures, frame);
}

/**
 * The picture the panel opens on when the node's image holds no pose.
 * @returns One standing woman in a square picture.
 */
export function freshScene(): PoseScene {
  const frame = { w: EMPTY_IMAGE_DEFAULT, h: EMPTY_IMAGE_DEFAULT };
  return { v: 1, ...frame, figures: [newFigure('person', 0.5, frame, [])] };
}
