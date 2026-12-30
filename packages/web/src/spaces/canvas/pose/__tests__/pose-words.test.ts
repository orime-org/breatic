// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { INTERFACE_LOCALE_CODES, extractPromptText, setLocale, type PoseFigure, type PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { FACINGS, jointsOf, newFigure, posesOf, pullHandle, turnFigure, withPreset, type Frame, type PoseKind, type Preset } from '../pose-figure';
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
    expect(words).toContain('Each colored figure in it stands for one real person.');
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

  it('speaks of no person when there are only animals', () => {
    expect(poseWords(scene(newFigure('horse', 0.5, FRAME, [])), 'P')).not.toContain('real person');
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
    ['a moved paw of a lying cat', 'cat', 'lie', 'rFP', 'lying down, with the hands and feet'],
    ['a moved paw of a running dog', 'dog', 'run', 'lHP', 'in the pose the picture shows'],
    ['a moved tail of a rearing horse', 'horse', 'rear', 'tail', 'rearing up with the front legs in the air, with the hands and feet'],
  ])('names the pose of %s', (_name, kind, preset, drag, words) => {
    expect(poseWords(scene(posed(kind, preset, drag)), 'P')).toContain(words);
  });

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

  it('writes the height in the unit of the interface language', () => {
    setLocale('zh-CN');
    expect(poseWords(scene(newFigure('person', 0.5, FRAME, [])), '图片 1')).toContain('图片里是成年女性，身高约 172厘米，站着，正面朝向镜头。');
  });
});
