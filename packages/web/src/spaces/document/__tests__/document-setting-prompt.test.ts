// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The generation prompt a setting card shows (inner#2142 design 10): the
 * visible fields of its kind, never its name, then the card's style.
 */

import { describe, expect, it } from 'vitest';
import { settingPrompt } from '@web/spaces/document/document-setting-prompt';

describe('settingPrompt', () => {
  it('joins a character age, gender, look and outfit, leaving out the name and the rest', () => {
    const prompt = settingPrompt(
      'character',
      { name: 'Lin Xia', age: '17', gender: 'female', identity: 'student', look: 'short hair', outfit: 'uniform', personality: 'quiet' },
      '',
      ', ',
    );
    expect(prompt.copy).toBe('17, female, short hair, uniform');
    expect(prompt.parts).toEqual([
      { field: 'age', text: '17' },
      { field: 'gender', text: 'female' },
      { field: 'look', text: 'short hair' },
      { field: 'outfit', text: 'uniform' },
    ]);
  });

  it('joins every scene field and a prop shape, material and color', () => {
    const scene = settingPrompt(
      'scene',
      { name: 'Gate', place: 'school gate', interiorExterior: 'exterior', time: 'morning', lightWeather: 'rain', mood: 'calm', setDressing: 'bikes' },
      '',
      ', ',
    );
    expect(scene.copy).toBe('school gate, exterior, morning, rain, calm, bikes');
    const prop = settingPrompt('prop', { name: 'Note', shape: 'folded', material: 'paper', color: 'white', owner: 'Lin Xia', storyRole: 'clue' }, '', '，');
    expect(prop.copy).toBe('folded，paper，white');
  });

  it('marks an empty field in the parts and skips it when copied', () => {
    const prompt = settingPrompt('character', { name: 'A', age: '', gender: 'male', look: '', outfit: 'coat' }, '', ', ');
    expect(prompt.parts).toEqual([
      { field: 'age', text: '' },
      { field: 'gender', text: 'male' },
      { field: 'look', text: '' },
      { field: 'outfit', text: 'coat' },
    ]);
    expect(prompt.copy).toBe('male, coat');
  });

  it('turns line breaks inside a value into spaces', () => {
    expect(settingPrompt('prop', { shape: 'long\nthin', material: 'wood', color: '' }, '', ', ').copy).toBe('long thin, wood');
  });

  it('puts the style on a line of its own at the end', () => {
    const prompt = settingPrompt('prop', { shape: 'round', material: '', color: 'red' }, 'Ink wash, soft edges', ', ');
    expect(prompt.copy).toBe('round, red\nInk wash, soft edges');
    expect(prompt.style).toBe('Ink wash, soft edges');
  });
});
