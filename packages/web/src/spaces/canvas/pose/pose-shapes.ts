// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How the figures of a pose image look (inner#1827), as a list of plain paths. The panel draws the list with `<path>`
 * and the picture is drawn from the same list on a canvas, so both show the same figure. A pose comes from the shared
 * document, so it never becomes markup.
 */

import type { PoseFigure, PoseScene } from '@breatic/shared';

import { pngOf } from '@web/spaces/canvas/crop/crop-export';
import { ANIMAL, BODY, along, bonesOf, direction, isSide, jointsOf, sense, unitOf, type Frame, type Joints, type PersonFigure, type Point } from '@web/spaces/canvas/pose/pose-figure';

/** One path: filled, stroked with round ends, or both. */
export interface Shape {
  d: string;
  fill?: string;
  stroke?: string;
  width?: number;
}

/** What each part is drawn in: part of the picture, so the same in both themes and named in the words sent with it. */
export const PART_COLORS = {
  head: '#f2c14e', torso: '#8d99ae', spine: '#5f6b82', // design-value: allow
  rUA: '#1d6fd1', rFA: '#6bb3ff', lUA: '#d1341d', lFA: '#ff9a85', // design-value: allow
  rT: '#157a4a', rS: '#6fd6a3', lT: '#7b2cbf', lS: '#c79bee', // design-value: allow
  tail: '#e07a1f', ear: '#b98520', // design-value: allow
} as const;
/** The part each joint of a limb moves, by the joint's name without its side. */
const LIMB: Record<string, string> = { El: 'FA', Ha: 'FA', FK: 'FA', FP: 'FA', Kn: 'S', Fo: 'S', HK: 'S', HP: 'S' };

/**
 * The colour of the limb a joint moves.
 * @param joint - The joint's name.
 * @returns Its lower part's colour, or undefined for a joint of the head or the trunk.
 */
export function limbColor(joint: string): string | undefined {
  return (PART_COLORS as Record<string, string>)[joint[0] + LIMB[joint.slice(1)]!];
}
const INK = '#222222'; // design-value: allow
const MUZZLE = '#ffdf94'; // design-value: allow
const HAIR = { young: '#5b4636', youngParting: '#3f3026', elder: '#b4b8c0', elderParting: '#8f949e' } as const; // design-value: allow

/**
 * A number as a path writes it.
 * @param value - The number.
 * @returns It, to the hundredth of a pixel.
 */
function n(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

/**
 * A place as a path writes it.
 * @param p - The place.
 * @returns Its two numbers.
 */
function at(p: Point): string {
  return `${n(p[0])} ${n(p[1])}`;
}

/**
 * A thick line with round ends.
 * @param a - One end.
 * @param b - The other.
 * @param width - Its thickness.
 * @param stroke - Its colour.
 * @returns The shape.
 */
function line(a: Point, b: Point, width: number, stroke: string): Shape {
  return { d: `M${at(a)}L${at(b)}`, stroke, width: n(width) };
}

/**
 * A filled ellipse.
 * @param c - Its centre.
 * @param rx - Half its width before it is turned.
 * @param ry - Half its height before it is turned.
 * @param fill - Its colour.
 * @param turned - How far it is turned, in degrees clockwise.
 * @returns The shape.
 */
function oval(c: Point, rx: number, ry: number, fill: string, turned = 0): Shape {
  const a = (turned * Math.PI) / 180;
  const end: Point = [Math.cos(a) * rx, Math.sin(a) * rx];
  /**
   * Half the outline.
   * @param to - Where it ends.
   * @returns The path command.
   */
  const arc = (to: Point): string => `A${n(rx)} ${n(ry)} ${n(turned)} 1 0 ${at(to)}`;
  const from: Point = [c[0] - end[0], c[1] - end[1]];
  return { d: `M${at(from)}${arc([c[0] + end[0], c[1] + end[1]])}${arc(from)}Z`, fill };
}

/** What draws a head in its own measure: 1 is the head's height, the origin its middle, up its crown. */
interface HeadPen {
  oval: (x: number, y: number, rx: number, ry: number, fill: string) => Shape;
  line: (x1: number, y1: number, x2: number, y2: number, width: number, stroke: string) => Shape;
  /** A filled path of absolute commands whose numbers come in pairs. */
  path: (d: string, fill: string, edge?: number) => Shape;
}

/**
 * A pen that draws in a head's own measure, turned with the head and mirrored for one looking left.
 * @param c - The middle of the head in the picture.
 * @param h - The head's height, in pixels.
 * @param turned - How far it is turned, in degrees clockwise.
 * @param mirrored - Whether it looks left.
 * @returns The pen.
 */
function headPen(c: Point, h: number, turned: number, mirrored: boolean): HeadPen {
  const a = (turned * Math.PI) / 180;
  const m = mirrored ? -1 : 1;
  /**
   * A place on the head, in the picture.
   * @param x - Across the head.
   * @param y - Down the head.
   * @returns The place.
   */
  const place = (x: number, y: number): Point => [c[0] + m * h * (x * Math.cos(a) - y * Math.sin(a)), c[1] + h * (x * Math.sin(a) + y * Math.cos(a))];
  return {
    oval: (x, y, rx, ry, fill) => oval(place(x, y), rx * h, ry * h, fill, turned * m),
    line: (x1, y1, x2, y2, width, stroke) => line(place(x1, y1), place(x2, y2), width * h, stroke),
    path: (d, fill, edge) => ({
      d: d.replace(/(-?\d*\.?\d+) (-?\d*\.?\d+)/g, (_pair, x: string, y: string) => at(place(Number(x), Number(y)))),
      fill,
      ...(edge === undefined ? {} : { stroke: fill, width: n(edge * h) }),
    }),
  };
}

/**
 * The place part of the way between two places.
 * @param a - The one it starts at.
 * @param b - The other.
 * @param share - How much of the way.
 * @returns The place.
 */
function between(a: Point, b: Point, share: number): Point {
  return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
}

/**
 * A person's face, and the hair that hangs behind the shoulders of a woman seen from the front.
 * @param f - The person.
 * @param pen - The pen in the head's measure.
 * @returns The shapes behind the body, and the face.
 */
function personHead(f: PersonFigure, pen: HeadPen): { behind: Shape[]; face: Shape[] } {
  const male = f.gender === 'male';
  const [hair, parting] = f.age === 'elder' ? [HAIR.elder, HAIR.elderParting] : [HAIR.young, HAIR.youngParting];
  if (f.facing === 'front') {
    return {
      behind: male ? [] : [pen.path('M-.44 -.14C-.52 .3 -.56 .72 -.42 .86L.42 .86C.56 .72 .52 .3 .44 -.14Z', hair)],
      face: [
        pen.oval(0, 0, 0.42, 0.5, PART_COLORS.head),
        pen.path(male ? 'M-.44 -.06C-.5 -.69 .5 -.69 .44 -.06C.3 -.26 -.3 -.26 -.44 -.06Z' : 'M-.47 .12C-.56 -.75 .56 -.75 .47 .12C.4 -.2 .1 -.3 -.05 -.3C-.25 -.28 -.42 -.1 -.47 .12Z', hair),
        pen.oval(-0.16, 0.04, 0.045, 0.055, INK),
        pen.oval(0.16, 0.04, 0.045, 0.055, INK),
        pen.line(-0.1, 0.27, 0.1, 0.27, 0.035, INK),
      ],
    };
  }
  if (f.facing === 'back') {
    return {
      behind: [],
      face: [
        pen.oval(0, 0.02, 0.42, 0.5, PART_COLORS.head),
        pen.path(male ? 'M-.46 .16C-.56 -.78 .56 -.78 .46 .16C.4 .4 .2 .42 0 .42C-.2 .42 -.4 .4 -.46 .16Z' : 'M-.48 0C-.56 -.7 .56 -.7 .48 0C.52 .5 .5 .8 .4 .98L-.4 .98C-.5 .8 -.52 .5 -.48 0Z', hair),
        pen.line(0, -0.46, 0, male ? 0.2 : 0.8, 0.03, parting),
      ],
    };
  }
  return {
    behind: [],
    face: [
      pen.path('M.36 -.1L.56 .1L.36 .16Z', PART_COLORS.head),
      pen.oval(0, 0, 0.42, 0.5, PART_COLORS.head),
      pen.path(male ? 'M.3 -.3C.2 -.62 -.5 -.66 -.48 .02C-.47 .2 -.36 .26 -.26 .2C-.22 0 -.1 -.2 .3 -.3Z' : 'M.34 -.26C.2 -.66 -.54 -.66 -.52 .1C-.54 .5 -.6 .8 -.5 .92L-.14 .8C-.24 .5 -.2 .1 -.08 -.08C.02 -.2 .16 -.24 .34 -.26Z', hair),
      pen.oval(0.24, -0.02, 0.04, 0.055, INK),
      pen.line(0.2, 0.27, 0.33, 0.25, 0.035, INK),
    ],
  };
}

/**
 * A person's trunk, with the spine and shoulder blades when seen from behind.
 * @param f - The person.
 * @param j - Their joints.
 * @param u - The figure's unit, in pixels.
 * @returns The shapes.
 */
function personTorso(f: PersonFigure, j: Joints, u: number): Shape[] {
  const lean = f.bones.torso[0];
  const [tx, ty] = direction(lean);
  const m = sense(f.facing);
  const belly = between(j.hip, j.neck, 0.38);
  if (isSide(f.facing)) {
    const round = Math.max(0, f.build - 1);
    const radius = (0.07 + round * 0.07) * u;
    return [
      line(along(j.neck, 0.05 * u, lean + 180), j.hip, 0.125 * u * f.build ** 0.7, PART_COLORS.torso),
      ...(round > 0 ? [oval([belly[0] - ty * m * round * 0.09 * u, belly[1] + tx * m * round * 0.09 * u], radius, radius, PART_COLORS.torso)] : []),
    ];
  }
  const waist = (f.gender === 'male' ? 0.062 : 0.046) * u * f.build ** 1.25 * m;
  const outline = [j.rSh, j.lSh, [belly[0] - ty * waist, belly[1] + tx * waist], j.lHip, j.rHip, [belly[0] + ty * waist, belly[1] - tx * waist]] as Point[];
  const trunk: Shape = { d: `M${outline.map(at).join('L')}Z`, fill: PART_COLORS.torso, stroke: PART_COLORS.torso, width: n(0.05 * u) };
  if (f.facing === 'front') return [trunk];
  const thin = 0.011 * u;
  const low = between(j.neck, j.hip, 0.3);
  return [
    trunk,
    line(between(j.neck, j.hip, 0.12), between(j.neck, j.hip, 0.9), thin, PART_COLORS.spine),
    ...[j.rSh, j.lSh].map((shoulder) => line(between(j.neck, shoulder, 0.72), between(low, shoulder, 0.3), thin, PART_COLORS.spine)),
  ];
}

/**
 * A person, from the parts farthest away to the nearest.
 * @param f - The person.
 * @param j - Their joints.
 * @param u - The figure's unit, in pixels.
 * @returns The shapes.
 */
function personShapes(f: PersonFigure, j: Joints, u: number): Shape[] {
  const side = isSide(f.facing);
  const m = sense(f.facing);
  const thick = BODY[f.age].thick * f.build ** 0.8;
  /**
   * One leg with its foot.
   * @param s - The person's right or left.
   * @returns The shapes.
   */
  const leg = (s: 'r' | 'l'): Shape[] => {
    const shin = f.bones[`${s}S`][0];
    const foot = j[`${s}Fo`];
    const toe = side ? along(foot, 0.062 * u, shin + 80 * m) : along(foot, 0.014 * u, shin);
    return [
      line(j[`${s}Hip`], j[`${s}Kn`], 0.078 * u * thick, PART_COLORS[`${s}T`]),
      line(j[`${s}Kn`], foot, 0.058 * u * thick, PART_COLORS[`${s}S`]),
      line(foot, toe, (side ? 0.042 : 0.062) * u * Math.sqrt(thick), PART_COLORS[`${s}S`]),
    ];
  };
  /**
   * One arm with its hand.
   * @param s - The person's right or left.
   * @returns The shapes.
   */
  const arm = (s: 'r' | 'l'): Shape[] => [
    line(j[`${s}Sh`], j[`${s}El`], 0.054 * u * thick, PART_COLORS[`${s}UA`]),
    line(j[`${s}El`], j[`${s}Ha`], 0.043 * u * thick, PART_COLORS[`${s}FA`]),
    oval(j[`${s}Ha`], 0.029 * u, 0.029 * u, PART_COLORS[`${s}FA`]),
  ];
  const turned = 180 - f.bones.head[0] * (side ? m : 1);
  const { behind, face } = personHead(f, headPen(j.head, BODY[f.age].head * u, turned, side && m < 0));
  const neck = line(j.neck, j.head, 0.042 * u * Math.sqrt(thick), PART_COLORS.head);
  const torso = personTorso(f, j, u);
  if (side) {
    const [near, far] = m > 0 ? (['r', 'l'] as const) : (['l', 'r'] as const);
    return [...arm(far), ...leg(far), neck, ...torso, ...leg(near), ...face, ...arm(near)];
  }
  if (f.facing === 'back') return [...arm('r'), ...arm('l'), ...leg('r'), ...leg('l'), neck, ...torso, ...face];
  return [...behind, neck, ...leg('r'), ...leg('l'), ...torso, ...face, ...arm('r'), ...arm('l')];
}

type AnimalFigure = Exclude<PoseFigure, PersonFigure>;

/**
 * An animal's head seen from the side.
 * @param kind - The animal.
 * @param pen - The pen in the head's measure.
 * @returns The shapes.
 */
function animalProfile(kind: AnimalFigure['kind'], pen: HeadPen): Shape[] {
  const { head, ear } = PART_COLORS;
  if (kind === 'dog') {
    return [pen.line(0.25, 0.1, 0.82, 0.14, 0.34, head), pen.oval(0, 0, 0.5, 0.44, head), pen.oval(0.98, 0.06, 0.1, 0.09, INK), pen.oval(0.2, -0.1, 0.06, 0.06, INK), pen.line(-0.2, -0.2, -0.3, 0.3, 0.24, ear)];
  }
  if (kind === 'cat') {
    return [pen.path('M-.4 -.2L-.34 -.72L-.04 -.4Z', ear, 0.06), pen.path('M.02 -.4L.16 -.74L.34 -.28Z', ear, 0.06), pen.oval(0, 0, 0.48, 0.44, head), pen.oval(0.42, 0.12, 0.2, 0.16, head), pen.oval(0.6, 0.06, 0.05, 0.045, INK), pen.oval(0.22, -0.06, 0.06, 0.08, INK)];
  }
  return [pen.path('M-.2 -.2L-.16 -.62L.04 -.26Z', ear, 0.06), pen.line(0, 0, 0.95, 0.06, 0.44, head), pen.oval(0, 0, 0.38, 0.34, head), pen.oval(1.05, -0.02, 0.05, 0.05, INK), pen.oval(0.14, -0.1, 0.06, 0.06, INK)];
}

/**
 * An animal's head seen from the front, or from behind, where it has no eyes.
 * @param kind - The animal.
 * @param face - Whether it is seen from the front.
 * @param pen - The pen in the head's measure.
 * @returns The shapes.
 */
function animalFace(kind: AnimalFigure['kind'], face: boolean, pen: HeadPen): Shape[] {
  const { head, ear } = PART_COLORS;
  /**
   * What only shows from the front.
   * @param shapes - The shapes.
   * @returns Them, or none from behind.
   */
  const seen = (...shapes: Shape[]): Shape[] => (face ? shapes : []);
  /**
   * Both eyes.
   * @param x - How far each is from the middle.
   * @param y - How far down.
   * @returns The shapes, none from behind.
   */
  const eyes = (x: number, y: number): Shape[] => seen(pen.oval(-x, y, 0.06, 0.07, INK), pen.oval(x, y, 0.06, 0.07, INK));
  if (kind === 'dog') {
    return [pen.oval(0, 0, 0.44, 0.46, head), pen.line(-0.42, -0.2, -0.5, 0.26, 0.24, ear), pen.line(0.42, -0.2, 0.5, 0.26, 0.24, ear), ...eyes(0.17, -0.06), ...seen(pen.oval(0, 0.24, 0.24, 0.2, MUZZLE), pen.oval(0, 0.15, 0.1, 0.07, INK))];
  }
  if (kind === 'cat') {
    return [pen.path('M-.44 -.1L-.42 -.66L-.08 -.4Z', ear, 0.06), pen.path('M.44 -.1L.42 -.66L.08 -.4Z', ear, 0.06), pen.oval(0, 0, 0.48, 0.44, head), ...eyes(0.19, -0.04), ...seen(pen.oval(0, 0.18, 0.18, 0.13, MUZZLE), pen.oval(0, 0.12, 0.06, 0.045, INK))];
  }
  return [
    pen.path('M-.24 -.3L-.28 -.72L-.06 -.42Z', ear, 0.06), pen.path('M.24 -.3L.28 -.72L.06 -.42Z', ear, 0.06), pen.oval(0, 0.1, 0.32, 0.56, head),
    face ? pen.line(0, -0.36, 0, -0.1, 0.14, ear) : pen.line(0, -0.4, 0, 0.4, 0.2, ear),
    ...eyes(0.24, 0), ...seen(pen.oval(-0.1, 0.52, 0.04, 0.05, INK), pen.oval(0.1, 0.52, 0.04, 0.05, INK)),
  ];
}

/** How thick each animal's neck and tail are, as shares of the figure's unit. */
const ANIMAL_THICK = { dog: { neck: 0.085, tail: 0.035 }, cat: { neck: 0.06, tail: 0.028 }, horse: { neck: 0.15, tail: 0.07 } } as const;

/**
 * An animal, from the parts farthest away to the nearest. Its front legs take the arm colours and its hind legs the
 * leg colours.
 * @param f - The animal.
 * @param j - Its joints.
 * @param u - The figure's unit, in pixels.
 * @returns The shapes.
 */
function animalShapes(f: AnimalFigure, j: Joints, u: number): Shape[] {
  const parts = ANIMAL[f.kind];
  const side = isSide(f.facing);
  const m = sense(f.facing);
  const legWidth = parts.legWidth * u;
  const thick = f.build ** 0.6 * legWidth;
  const bones = bonesOf(f);
  /**
   * A paw or hoof, which shows from the side only.
   * @param joint - The end of the leg.
   * @param lower - The bone above it.
   * @param length - Its length in leg widths.
   * @param turn - How far it points forward of the leg, in degrees.
   * @param color - Its colour.
   * @returns The shape, or none.
   */
  const paw = (joint: Point, lower: string, length: number, turn: number, color: string): Shape[] =>
    side ? [line(joint, along(joint, legWidth * length, bones[lower][0] + turn * m), legWidth * 0.8, color)] : [];
  /**
   * One front leg.
   * @param s - The animal's right or left.
   * @returns The shapes.
   */
  const front = (s: 'r' | 'l'): Shape[] => [
    line(j[`${s}FT`], j[`${s}FK`], thick * 1.15, PART_COLORS[`${s}UA`]),
    line(j[`${s}FK`], j[`${s}FP`], thick, PART_COLORS[`${s}FA`]),
    ...paw(j[`${s}FP`], `${s}F2`, 1, 80, PART_COLORS[`${s}FA`]),
  ];
  /**
   * One hind leg.
   * @param s - The animal's right or left.
   * @returns The shapes.
   */
  const hind = (s: 'r' | 'l'): Shape[] => [
    line(j[`${s}HT`], j[`${s}HK`], thick * 1.6, PART_COLORS[`${s}T`]),
    line(j[`${s}HK`], j[`${s}HP`], thick, PART_COLORS[`${s}S`]),
    ...paw(j[`${s}HP`], `${s}H2`, 1.2, 90, PART_COLORS[`${s}S`]),
  ];
  const tail = line(j.hip, j.tail, ANIMAL_THICK[f.kind].tail * u, PART_COLORS.tail);
  const width = parts.bodyWidth * u * f.build;
  const torso = [
    line(j.hip, j.sh, side ? width : width * 1.05, PART_COLORS.torso),
    ...(f.facing === 'back' ? [line(j.hip, between(j.hip, j.sh, 0.5), 0.012 * u, PART_COLORS.spine)] : []),
  ];
  const behind = side ? 0.06 * u * m : 0;
  const mane = f.kind === 'horse' && f.facing !== 'front' ? [line([j.sh[0] - behind, j.sh[1] - 0.06 * u], [j.head[0] - behind, j.head[1] - 0.05 * u], 0.05 * u, PART_COLORS.ear)] : [];
  const neck = [line(j.sh, j.head, ANIMAL_THICK[f.kind].neck * u, PART_COLORS.head), ...mane];
  const height = parts.head * u;
  if (side) {
    const head = animalProfile(f.kind, headPen(j.head, height, 90 - bones.head[0] * m, m < 0));
    const [near, far] = m > 0 ? (['r', 'l'] as const) : (['l', 'r'] as const);
    return [tail, ...hind(far), ...front(far), ...neck, ...torso, ...hind(near), ...front(near), ...head];
  }
  const head = animalFace(f.kind, f.facing === 'front', headPen(j.head, height, 180 - bones.neck[0], false));
  return f.facing === 'front'
    ? [tail, ...hind('r'), ...hind('l'), ...neck, ...torso, ...front('r'), ...front('l'), ...head]
    : [...front('r'), ...front('l'), ...neck, ...head, ...torso, ...hind('r'), ...hind('l'), tail];
}

/**
 * One figure as it is drawn.
 * @param f - The figure.
 * @param frame - The picture's size.
 * @returns Its shapes, the farthest first.
 */
export function figureShapes(f: PoseFigure, frame: Frame): Shape[] {
  const j = jointsOf(f, frame);
  const u = unitOf(f, frame);
  return f.kind === 'person' ? personShapes(f, j, u) : animalShapes(f, j, u);
}

/**
 * The scene as a PNG file on white. It needs a real canvas, so a browser case covers it (jsdom draws nothing).
 * @param scene - The figures and the picture's size.
 * @returns The file.
 * @throws {Error} When the browser gives no canvas or no picture.
 */
export async function posePng(scene: PoseScene): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = scene.w;
  canvas.height = scene.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, scene.w, scene.h);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const shape of scene.figures.flatMap((f) => figureShapes(f, scene))) {
    const path = new Path2D(shape.d);
    if (shape.fill !== undefined) { ctx.fillStyle = shape.fill; ctx.fill(path); }
    if (shape.stroke !== undefined) { ctx.strokeStyle = shape.stroke; ctx.lineWidth = shape.width ?? 1; ctx.stroke(path); }
  }
  return new File([await pngOf(canvas)], `pose-${scene.w}x${scene.h}.png`, { type: 'image/png' });
}
