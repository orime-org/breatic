// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a node's shots add to a run on Multi-shot: they are written into the
 * prompt.
 */

import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { storyboardSpec, type ParamDescriptor } from '@breatic/shared';

import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { storyboardRun } from '@web/spaces/canvas/generate/storyboard-run';
import { freshScene } from '@web/spaces/canvas/pose/pose-figure';
import { poseWords } from '@web/spaces/canvas/pose/pose-words';

const WAN: Record<string, ParamDescriptor> = {
  duration: { description: '', default: 5, min: 2, max: 30, fill: 'panel' },
  shots: {
    description: '',
    default: null,
    type: 'items',
    modes: ['t2v'],
    into_prompt: 'Shot {n} [{start}-{end}s]: {prompt}',
    fill: 'storyboard',
    fields: { prompt: { type: 'text' }, duration: { values: [1, 2, 3, 4, 5] } },
  },
};

/**
 * A shot holding one line.
 * @param id - Its id.
 * @param text - Its words.
 * @param duration - Its seconds.
 * @returns The shot.
 */
function shot(id: string, text: string, duration: number): { id: string; prompt: Y.XmlFragment; duration: number } {
  const doc = new Y.Doc();
  const prompt = doc.getXmlFragment(id);
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  prompt.insert(0, [paragraph]);
  return { id, prompt, duration };
}

const SHOTS = [shot('a', 'a paper boat', 2), shot('b', 'the pond', 3)];
const GATE = {
  shots: [{ text: 'a paper boat', duration: 2 }, { text: 'the pond', duration: 3 }],
  total: 5,
  maxShots: 6,
};

describe('the shots part of a run', () => {
  it('adds nothing and keeps the main prompt off Multi-shot', () => {
    expect(storyboardRun(undefined, SHOTS, 5, [], {})).toEqual({
      writtenPrompt: undefined,
      gate: undefined,
    });
  });

  it('writes the shots into the prompt in place of the main one, and hands the gate the same shots', () => {
    expect(storyboardRun(storyboardSpec(WAN, 't2v'), SHOTS, 5, [], {})).toEqual({
      writtenPrompt: 'Shot 1 [0-2s]: a paper boat\nShot 2 [2-5s]: the pond',
      gate: GATE,
    });
  });

  it('says what a pose image means once, ahead of every shot, and leaves the shots themselves alone (inner#1827)', () => {
    const shots = SHOTS.map((one) => {
      const mention = new Y.XmlElement('referenceMention');
      mention.setAttribute('sourceNodeId', 'p1');
      mention.setAttribute('kind', 'image');
      const line = shot(one.id, 'as in ', one.duration);
      (line.prompt.get(0) as Y.XmlElement).insert(1, [mention]);
      return line;
    });
    const pool = [{ sourceNodeId: 'p1', sourceNodeType: 'image', pose: freshScene() }] as unknown as ReferenceRailItem[];
    const run = storyboardRun(storyboardSpec(WAN, 't2v'), shots, 5, pool, { p1: 'IMAGE' });
    expect(run.writtenPrompt).toBe(`${poseWords(freshScene(), 'IMAGE')}\n\nShot 1 [0-2s]: as in IMAGE\nShot 2 [2-5s]: as in IMAGE`);
    expect(run.gate?.shots.map((one) => one.text)).toEqual(['as in IMAGE', 'as in IMAGE']);
  });
});
