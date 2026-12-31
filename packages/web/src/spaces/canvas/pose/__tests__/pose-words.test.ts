// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { INTERFACE_LOCALE_CODES, extractPromptText, setLocale, type PoseFigure, type PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { FACINGS, flipFigure, jointsOf, newFigure, posesOf, pullHandle, turnFigure, withPreset, type Frame, type PoseKind, type Preset } from '../pose-figure';
import { referenceNote } from '@web/spaces/canvas/generate/reference-mention';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { poseWords } from '../pose-words';

const FRAME: Frame = { w: 1024, h: 1024 };
function scene(...figures: PoseFigure[]): PoseScene {
  return { v: 1, ...FRAME, figures };
}
function posed(kind: PoseKind, preset: Preset, drag?: string): PoseFigure {
  const f = withPreset(newFigure(kind, 0.5, FRAME, []), preset, FRAME);
  if (drag === undefined) return f;
  const [x, y] = jointsOf(f, FRAME)[drag];
  return pullHandle(f, drag, [x + 60, y - 90], FRAME);
}

describe('poseWords', () => {
  it('says what the picture is, who is in it and what the prompt decides', () => {
    const words = poseWords(scene(newFigure('person', 0.5, FRAME, [])), 'Picture 1');
    expect(words).toMatch(/^Picture 1 is a pose diagram/);
    expect(words).toContain('Each colored human figure in it stands for one real person.');
    expect(words).toContain('It shows an adult woman, about 172 cm tall, standing, facing the camera.');
    expect(words).toMatch(/follow the prompt\.$/);
  });

  it('counts several figures from left to right, whatever is in front', () => {
    const right = { ...newFigure('person', 0.78, FRAME, []), gender: 'male', height: 188, build: 1.3 } as PoseFigure;
    const left = turnFigure(newFigure('dog', 0.2, FRAME, [right]), 'right', FRAME);
    expect(poseWords(scene(right, left), 'P')).toContain(
      'From left to right there are 2: number 1, a dog, standing, side view, facing right; number 2, an adult man, about 188 cm tall, sturdy build, standing, facing the camera.',
    );
  });

  it('speaks of animals alone as animals, with no person, arm or clothes', () => {
    const words = poseWords(scene(newFigure('horse', 0.5, FRAME, [])), 'P');
    expect(words).not.toMatch(/person|people|arm|sleeve|trouser|clothes|wear/);
    expect(words).toContain('gray torso, blue right front leg, red left front leg, green right hind leg, purple left hind leg');
  });

  it('says which colours the front legs of an animal beside a person take', () => {
    const one = newFigure('person', 0.5, FRAME, []);
    expect(poseWords(scene(one, newFigure('dog', 0.2, FRAME, [one])), 'P')).toContain('on an animal, the front legs take the arm colors');
    expect(poseWords(scene(one), 'P')).not.toContain('animal');
  });

  it.each([['right', 'left'], ['left', 'right']] as const)('says someone lying seen from the side, feet to the %s, looks up', (facing, head) => {
    const f = turnFigure(posed('person', 'lie'), facing, FRAME);
    const j = jointsOf(f, FRAME);
    expect(Math.sign(j.crown[0] - j.rFo[0])).toBe(head === 'left' ? -1 : 1);
    expect(poseWords(scene(f), 'P')).toContain(`lying down, seen from the side, face up, head on the ${head} of the picture`);
  });

  it('says neither lying nor face up of someone sat up from lying down, nor face up of one whose head was turned', () => {
    const f = turnFigure(posed('person', 'lie'), 'right', FRAME);
    const { hip, head } = jointsOf(f, FRAME);
    const up = pullHandle(f, 'neck', [hip[0], hip[1] - 300], FRAME);
    for (const sat of [up, { ...up, bones: { ...up.bones, head: f.bones.head } } as PoseFigure]) {
      expect(poseWords(scene(sat), 'P')).toContain('in the pose the picture shows, side view, facing right');
    }
    expect(poseWords(scene(pullHandle(f, 'head', [head[0], head[1] - 300], FRAME)), 'P')).toContain('lying down, with the hands and feet exactly where the picture puts them, side view, facing right');
  });

  it.each(['left', 'right'] as const)('still says face up of someone lying, facing %s, whose head or trunk was only nudged', (facing) => {
    const f = turnFigure(posed('person', 'lie'), facing, FRAME);
    const head = facing === 'right' ? 'left' : 'right';
    for (const [handle, joint] of [['head', 'crown'], ['neck', 'neck']] as const) {
      for (const by of [-12, 12, -40]) {
        const [x, y] = jointsOf(f, FRAME)[joint];
        expect(poseWords(scene(pullHandle(f, handle, [x, y + by], FRAME)), 'P')).toContain(`seen from the side, face up, head on the ${head} of the picture`);
      }
    }
    // Bent so far forward that the trunk lies along the legs.
    const { hip } = jointsOf(f, FRAME);
    for (const by of [-60, 0, 6, 60]) {
      const folded = pullHandle(f, 'neck', [hip[0] + (facing === 'right' ? 440 : -440), hip[1] + by], FRAME);
      expect(poseWords(scene(folded), 'P')).toContain(`side view, facing ${facing}`);
    }
  });

  it.each(['left', 'right'] as const)('says face up of someone lying, facing %s, until the head or the trunk is raised past 45 degrees', (facing) => {
    const f = turnFigure(posed('person', 'lie'), facing, FRAME);
    const j = jointsOf(f, FRAME);
    for (const [handle, joint, root] of [['head', 'crown', 'neck'], ['neck', 'neck', 'hip']] as const) {
      for (const [degrees, words] of [[44, 'face up'], [46, 'side view']] as const) {
        const by = ((facing === 'right' ? degrees : -degrees) * Math.PI) / 180;
        const [x, y] = [j[joint][0] - j[root][0], j[joint][1] - j[root][1]];
        const raised = pullHandle(f, handle, [j[root][0] + x * Math.cos(by) - y * Math.sin(by), j[root][1] + x * Math.sin(by) + y * Math.cos(by)], FRAME);
        expect(poseWords(scene(raised), 'P')).toContain(words);
      }
    }
  });

  it('describes someone lying without agreeing with a gender', () => {
    for (const [locale, words] of [['es', 'en vista lateral'], ['pt-BR', 'em vista lateral']] as const) {
      setLocale(locale);
      for (const facing of ['left', 'right'] as const) expect(poseWords(scene(turnFigure(posed('person', 'lie'), facing, FRAME)), 'P')).toContain(words);
    }
  });

  // A name a model believes over the picture: it stays only while it is still true.
  it.each<[string, PoseKind, Preset, string | undefined, string]>([
    ['an untouched pose', 'person', 'run', undefined, 'running, facing'],
    ['a moved arm of someone standing', 'person', 'stand', 'rHa', 'standing, with the hands and feet exactly where the picture puts them'],
    ['a moved leg of someone standing', 'person', 'stand', 'rFo', 'in the pose the picture shows'],
    ['a moved leg of someone running', 'person', 'run', 'lKn', 'in the pose the picture shows'],
    ['a moved arm of someone waving', 'person', 'wave', 'rHa', 'standing, with the hands and feet'],
    ['a moved head of someone waving', 'person', 'wave', 'head', 'waving, with the hands and feet'],
    ['a moved hand of someone sitting', 'person', 'sit', 'rHa', 'sitting on a chair or stool, with the hands and feet'],
    ['a moved foot of someone kneeling', 'person', 'kneel', 'rFo', 'kneeling, with the hands and feet'],
    ['a sitting dog', 'dog', 'sit', undefined, 'a dog, sitting, side view'],
    ['a moved paw of a lying cat', 'cat', 'lie', 'rFP', 'lying down, with the legs exactly where the picture puts them'],
    ['a moved paw of a running dog', 'dog', 'run', 'lHP', 'in the pose the picture shows'],
    ['a lying dog pulled up by its shoulders', 'dog', 'lie', 'sh', 'a dog, in the pose the picture shows'],
    ['a moved tail of a rearing horse', 'horse', 'rear', 'tail', 'rearing up with the front legs in the air, with the legs exactly where the picture puts them'],
  ])('names the pose of %s', (_name, kind, preset, drag, words) => {
    expect(poseWords(scene(posed(kind, preset, drag)), 'P')).toContain(words);
  });

  it.each([['person', 'wave', 'waving'], ['person', 'walk', 'walking'], ['person', 'run', 'running'], ['person', 'lie', 'lying down'], ['dog', 'run', 'running']] as const)(
    'names the pose of a %s in %s after it is flipped', (kind, preset, word) => {
      expect(poseWords(scene(flipFigure(turnFigure(posed(kind, preset), 'front', FRAME), FRAME)), 'P')).toContain(`${word}, facing the camera`);
    },
  );

  it('says a back shows no face', () => {
    expect(poseWords(scene(turnFigure(newFigure('person', 0.5, FRAME, []), 'back', FRAME)), 'P')).toContain('face not visible');
  });

  it('has every word in every interface language, and keeps the marker of the picture', () => {
    const everyone = (['person', 'dog', 'cat', 'horse'] as const).flatMap((kind) => posesOf(kind).map((preset, i) => turnFigure(posed(kind, preset), FACINGS[i % 4], FRAME)));
    const ages = (['child', 'teen', 'adult', 'elder'] as const).flatMap((age) => (['female', 'male'] as const).map((gender) => ({ ...newFigure('person', 0.5, FRAME, []), age, gender }) as PoseFigure));
    const read = new Set<string>();
    for (const locale of INTERFACE_LOCALE_CODES) {
      setLocale(locale);
      for (const figures of [everyone, ages]) {
        const words = poseWords(scene(...figures), '{{ref:n1}}');
        expect(words).not.toContain('canvas.pose');
        expect(extractPromptText(words)).toContain('{{ref:n1}}');
        read.add(words);
      }
    }
    expect(read.size).toBe(INTERFACE_LOCALE_CODES.length * 2);
  });

  it('sets a name apart in a language written the other way, so the note reads its own way', () => {
    const row = { sourceNodeName: 'photo.png', pose: scene(newFigure('person', 0.5, FRAME, [])) } as unknown as ReferenceRailItem;
    setLocale('ar');
    expect(referenceNote(row)).toMatch(/^\u2068photo\.png\u2069 /);
    setLocale('en');
    expect(referenceNote(row)).toMatch(/^photo\.png is a pose diagram/);
  });

  it('writes the height in the unit of the interface language', () => {
    setLocale('zh-CN');
    expect(poseWords(scene(newFigure('person', 0.5, FRAME, [])), '图片 1')).toContain('图片里是成年女性，身高约 172厘米，站着，正面朝向镜头。');
  });
});
