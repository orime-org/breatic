// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The new cards an insert puts at the end of a document (inner#2142 design
 * 7): one per checked item, in item order, each taking the item's name,
 * fields, suggestions, scenes, source and the chosen style.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ExtractItem } from '@breatic/shared';
import { newSettingCards } from '@web/spaces/document/document-setting-model';

const SOURCE = { spaceId: 'sp-1' };

/**
 * A character item with some fields set.
 * @param name - Its name.
 * @param fields - The fields that are not empty.
 * @param suggestions - Suggestions for empty fields.
 * @returns The item.
 */
function item(name: string, fields: Partial<ExtractItem<'character'>['fields']> = {}, suggestions: ExtractItem<'character'>['suggestions'] = []): ExtractItem<'character'> {
  return {
    name,
    scenes: '1, 2',
    fields: { age: '', gender: '', identity: '', look: '', outfit: '', personality: '', ...fields },
    suggestions,
  };
}

describe('a new card', () => {
  it('takes the item name, fields, suggestions, scenes, source and style', () => {
    const [card] = newSettingCards([item('Lin Xia', { age: '17' }, [{ field: 'look', value: 'short hair', basis: 'scene 3' }])], 'character', { name: 'Noir', text: 'ink' }, SOURCE);
    expect(card).toMatchObject({ kind: 'character', styleName: 'Noir', styleText: 'ink', scenes: '1, 2', sourceSpaceId: 'sp-1' });
    expect(card!.fields.name).toEqual({ text: 'Lin Xia', suggestion: '', suggestionBasis: '' });
    expect(card!.fields.age).toEqual({ text: '17', suggestion: '', suggestionBasis: '' });
    expect(card!.fields.look).toEqual({ text: '', suggestion: 'short hair', suggestionBasis: 'scene 3' });
  });

  it('comes one per checked item, in their order, a name twice giving two cards', () => {
    const names = fc.constantFrom('Lin Xia', 'Old Zhou', 'Su Yan');
    fc.assert(
      fc.property(fc.array(names, { maxLength: 6 }), (picked) => {
        const cards = newSettingCards(picked.map((name) => item(name)), 'character', { name: '', text: '' }, SOURCE);
        expect(cards.map((card) => card.fields.name!.text)).toEqual(picked);
      }),
    );
  });
});

describe('a new shot card (inner#2142 design 17.2)', () => {
  it('takes the shot name and its seven fields, a suggestion on an empty one', () => {
    const shot = {
      name: 'Shot 1 Lin Xia waits at the gate',
      scenes: '1',
      fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
      suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
    };
    const [card] = newSettingCards([shot as never], 'shot' as never, { name: 'Oil', text: 'warm light' }, SOURCE);
    expect(card!.kind).toBe('shot');
    expect(Object.keys(card!.fields)).toEqual(['name', 'shotSize', 'angle', 'movement', 'picture', 'sound', 'duration', 'notes']);
    expect(card!.fields.name!.text).toBe('Shot 1 Lin Xia waits at the gate');
    expect((card!.fields as Record<string, unknown>)['angle']).toEqual({ text: '', suggestion: 'eye level', suggestionBasis: 'scene 1' });
    expect((card!.fields as Record<string, unknown>)['picture']).toEqual({ text: 'Lin Xia at the gate', suggestion: '', suggestionBasis: '' });
  });
});
