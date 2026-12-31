// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a pose image means, in words (inner#1827). A model shown only the colored figures paints the colors as clothes
 * and mistakes a back for a front, so every prompt that names the picture says what it is and who is where. The words
 * are written from the figures each time they are read, in the interface language.
 */

import { getLocale, t, type PoseFigure, type PoseScene } from '@breatic/shared';

import { middleOf, movedBones } from '@web/spaces/canvas/pose/pose-figure';

/** How heavy a figure looks. */
export type BuildName = 'slim' | 'ordinary' | 'sturdy' | 'heavy';

/**
 * The word for a build.
 * @param build - The figure's build.
 * @returns Its name.
 */
export function buildName(build: number): BuildName {
  if (build < 0.9) return 'slim';
  if (build <= 1.12) return 'ordinary';
  return build <= 1.4 ? 'sturdy' : 'heavy';
}

/**
 * A height with its unit, as the interface language writes it.
 * @param height - Centimetres.
 * @returns The text.
 */
export function heightText(height: number): string {
  return new Intl.NumberFormat(getLocale(), { style: 'unit', unit: 'centimeter' }).format(height);
}

/** Low poses look like a short standing figure from the front, so they keep their name whatever was moved. */
const LOW: ReadonlySet<string> = new Set(['sit', 'squat', 'kneel', 'lie']);
const LEG = { person: /^[rl][TS]$/, animal: /^[rl][FH][12]$/ };

/**
 * A figure's pose in words. A pose the user changed is named only while its name still tells the truth, since a model
 * believes the word over the picture.
 * @param f - The figure.
 * @returns The words.
 */
function poseText(f: PoseFigure): string {
  const person = f.kind === 'person';
  /**
   * The word for a pose of this figure's kind.
   * @param preset - The pose.
   * @returns The word.
   */
  const name = (preset: string): string => t(`canvas.pose.words.pose.${!person && (preset === 'sit' || preset === 'lie') ? `${preset}Animal` : preset}`);
  const moved = movedBones(f);
  if (moved.length === 0) return name(f.preset);
  // Someone sat up from lying down no longer lies, nor does an animal whose body was pulled up or down.
  const raised = moved.includes('body') || (f.preset === 'lie' && moved.includes('torso'));
  if (raised || (!LOW.has(f.preset) && moved.some((bone) => LEG[person ? 'person' : 'animal'].test(bone)))) return t('canvas.pose.words.drawn');
  const waved = f.preset === 'wave' && moved.some((bone) => /^[rl][UF]A$/.test(bone));
  return t(person ? 'canvas.pose.words.placed' : 'canvas.pose.words.placedAnimal', { pose: name(waved ? 'stand' : f.preset) });
}

/**
 * One figure in words: who, how tall, how heavy, in which pose and facing where.
 * @param f - The figure.
 * @returns The words.
 */
function figureText(f: PoseFigure): string {
  // Someone lying on their back and seen from the side looks up, whichever way the side view faces.
  const lying = f.kind === 'person' && f.preset === 'lie' && (f.facing === 'left' || f.facing === 'right')
    && !movedBones(f).some((bone) => bone === 'torso' || bone === 'head');
  const facing = lying ? (f.facing === 'left' ? 'lieLeft' : 'lieRight') : f.facing;
  const common = { build: buildName(f.build), pose: poseText(f), facing: t(`canvas.pose.words.facing.${facing}`) };
  if (f.kind !== 'person') return t('canvas.pose.words.animal', { who: t(`canvas.pose.words.who.${f.kind}`), ...common });
  const age = f.age.charAt(0).toUpperCase() + f.age.slice(1);
  return t('canvas.pose.words.person', { who: t(`canvas.pose.words.who.${f.gender}${age}`), height: heightText(f.height), ...common });
}

/**
 * What a pose image means, for the model that is shown it.
 * @param scene - The figures of the picture.
 * @param image - What the words call the picture: its reference marker in a prompt, its name on screen.
 * @returns The paragraph.
 */
export function poseWords(scene: PoseScene, image: string): string {
  const figures = [...scene.figures].sort((a, b) => middleOf(a, scene) - middleOf(b, scene));
  const several = figures.length > 1;
  return t('canvas.pose.words.image', {
    image,
    people: figures.some((f) => f.kind === 'person') ? 'yes' : 'no',
    animals: figures.some((f) => f.kind !== 'person') ? 'yes' : 'no',
    several: several ? 'yes' : 'no',
    count: figures.length,
    figures: figures.map((f, i) => (several ? t('canvas.pose.words.nth', { n: i + 1, figure: figureText(f) }) : figureText(f))).join(t('canvas.pose.words.between')),
  });
}
