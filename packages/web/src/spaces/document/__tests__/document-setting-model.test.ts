// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Comparing extracted items with the cards in this document and merging them
 * (inner#2142 design 7). The functions work on card models; the editor reads
 * cards into this shape and writes the result back in one undo step.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ExtractItem } from '@breatic/shared';
import {
  applySettingMerge,
  compareItem,
  fieldEdited,
  mergeField,
  type CardField,
  type CardModel,
} from '@web/spaces/document/document-setting-merge';

const NO_STYLE = { name: '', text: '' };
const SOURCE = { spaceId: 'sp-1' };

/**
 * A field as stored on a card.
 * @param text - Its value.
 * @param ai - What the AI gave.
 * @returns The field.
 */
function field(text: string, ai: string = text, ownBlocks = false): CardField {
  return { text, ai, ownBlocks, revised: false, revisedFrom: '', suggestion: '', suggestionBasis: '' };
}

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
    skipped: false,
    skipReason: '',
    scenes: '1, 2',
    fields: { age: '', gender: '', identity: '', look: '', outfit: '', personality: '', ...fields },
    suggestions,
  };
}

/**
 * A character card made from an item, as a new card is.
 * @param from - The item.
 * @returns The card.
 */
function cardOf(from: ExtractItem<'character'>): CardModel {
  const [card] = applySettingMerge([], [from], 'character', NO_STYLE, SOURCE).added;
  return card;
}

describe('7.2 one field', () => {
  it('row 1: the new value equals the AI value, or is empty: keeps the value and clears revised', () => {
    const revised = { ...field('17'), revised: true, revisedFrom: '16' };
    expect(mergeField(revised, '17', '', '')).toEqual({ row: 1, next: { ...revised, revised: false } });
    expect(mergeField(field('mine', '17'), '', 'x', 'basis')).toEqual({
      row: 1,
      next: { ...field('mine', '17'), suggestion: 'x', suggestionBasis: 'basis' },
    });
    expect(mergeField(field('', ''), '', '', '')).toMatchObject({ row: 1 });
  });

  it('row 2: a new value the user never changed is taken, remembering the old AI value', () => {
    expect(mergeField(field('17'), '18', '', '')).toEqual({
      row: 2,
      next: { text: '18', ai: '18', ownBlocks: false, revised: true, revisedFrom: '17', suggestion: '', suggestionBasis: '' },
    });
  });

  it('row 3: the user already wrote the new value: only the AI value follows', () => {
    expect(mergeField(field('18', '17'), '18', '', '')).toEqual({ row: 3, next: field('18', '18') });
  });

  it('row 4: the user changed it to something else: the value stays, the AI value follows', () => {
    expect(mergeField(field('mine', '17'), '18', '', '')).toEqual({ row: 4, next: field('mine', '18') });
  });

  it('row 4 keeps a field whose words match the AI\'s but whose cell holds the user\'s own blocks', () => {
    expect(mergeField(field('scar', 'scar', true), 'blue scar', '', '')).toEqual({ row: 4, next: field('scar', 'blue scar', true) });
  });

  it('hits exactly one row for any value, AI value and new value', () => {
    const words = fc.constantFrom('', 'a', 'b', 'c');
    fc.assert(
      fc.property(words, words, words, words, fc.boolean(), (text, ai, v, s, own) => {
        const { row } = mergeField(field(text, ai, own), v, s, '');
        const expected = v === ai || v === '' ? 1 : text === ai && !own ? 2 : text === v ? 3 : 4;
        expect(row).toBe(expected);
      }),
    );
  });
});

describe('7.1 finding the card and 7.2 the status', () => {
  it('finds a card by its name or AI name after matchKey, the first one when several match', () => {
    const first = cardOf(item('Lin Xia'));
    const renamed = { ...cardOf(item('Lin Xia')), fields: { ...cardOf(item('Lin Xia')).fields, name: field('Xia', 'Lin Xia') } };
    expect(compareItem(item('  lin   XIA '), [cardOf(item('Old Zhou')), first, first], 'character').index).toBe(1);
    expect(compareItem(item('Lin Xia'), [renamed], 'character').index).toBe(0);
  });

  it('is new when no card of the kind matches', () => {
    const scene: CardModel = { ...cardOf(item('Lin Xia')), kind: 'scene' };
    expect(compareItem(item('Lin Xia'), [scene], 'character')).toMatchObject({ status: 'new', index: null });
  });

  it('is changed when some field takes a new value, listing old and new; kept fields are listed too', () => {
    const card = cardOf(item('Lin Xia', { age: '17', outfit: 'uniform' }));
    card.fields.outfit = field('red coat', 'uniform');
    const compared = compareItem(item('Lin Xia', { age: '18', outfit: 'jeans' }), [card], 'character');
    expect(compared.status).toBe('changed');
    expect(compared.lines).toEqual([
      { field: 'age', change: 'new', from: '17', to: '18' },
      { field: 'outfit', change: 'kept' },
    ]);
  });

  it('is the same when nothing takes a new value', () => {
    const card = cardOf(item('Lin Xia', { age: '17' }));
    card.fields.age = field('16', '17');
    expect(compareItem(item('Lin Xia', { age: '17' }), [card], 'character')).toMatchObject({
      status: 'same',
      lines: [{ field: 'age', change: 'kept' }],
    });
  });
});

describe('a field holding the user\'s own blocks under the AI\'s words', () => {
  it('is listed as kept when the script still says the same', () => {
    const card = cardOf(item('Lin Xia', { look: 'scar' }));
    card.fields.look = field('scar', 'scar', true);
    expect(compareItem(item('Lin Xia', { look: 'scar' }), [card], 'character')).toMatchObject({
      status: 'same',
      lines: [{ field: 'look', change: 'kept' }],
    });
  });
});

describe('7.3 the card itself', () => {
  it('a new card takes the item name, fields, scenes, source and style', () => {
    const [card] = applySettingMerge([], [item('Lin Xia', { age: '17' }, [{ field: 'look', value: 'short hair', basis: 'scene 3' }])], 'character', { name: 'Noir', text: 'ink' }, SOURCE).added;
    expect(card).toMatchObject({ kind: 'character', styleName: 'Noir', styleText: 'ink', scenes: '1, 2', sourceSpaceId: 'sp-1' });
    expect(card.fields.name).toEqual(field('Lin Xia'));
    expect(card.fields.age).toEqual(field('17'));
    expect(card.fields.look).toEqual({ ...field(''), suggestion: 'short hair', suggestionBasis: 'scene 3' });
  });

  it('an update keeps a name the user changed and takes this insert scenes, source and style', () => {
    const card = { ...cardOf(item('Lin Xia')), scenes: '1', sourceSpaceId: 'old', styleName: 'Old', styleText: 'old' };
    card.fields.name = field('Xia', 'Lin Xia');
    const { updates, added } = applySettingMerge([card], [item('Lin Xia')], 'character', { name: 'Noir', text: 'ink' }, SOURCE);
    expect(added).toEqual([]);
    expect(updates).toHaveLength(1);
    expect(updates[0].index).toBe(0);
    expect(updates[0].card).toMatchObject({ scenes: '1, 2', sourceSpaceId: 'sp-1', styleName: 'Noir', styleText: 'ink' });
    expect(updates[0].card.fields.name!.text).toBe('Xia');
  });

  it('merges a card once per insert when the same name comes twice, keeping the user value', () => {
    const card = cardOf(item('Su Yan'));
    card.fields.look = field('a', '');
    const { updates, added } = applySettingMerge([card], [item('Su Yan', { look: 'a' }), item('Su Yan', { look: 'b' })], 'character', NO_STYLE, SOURCE);
    expect(added).toEqual([]);
    expect(updates[0].card.fields.look).toEqual(field('a', 'a'));
    const fresh = applySettingMerge([], [item('Mei'), item(' mei ')], 'character', NO_STYLE, SOURCE);
    expect(fresh.added).toHaveLength(1);
  });

  it('skips a field the card does not have', () => {
    const card = cardOf(item('Lin Xia'));
    delete card.fields.outfit;
    const { updates } = applySettingMerge([card], [item('Lin Xia', { outfit: 'coat' })], 'character', NO_STYLE, SOURCE);
    expect(updates[0].card.fields.outfit).toBeUndefined();
  });
});

describe('7.4 properties', () => {
  const words = fc.constantFrom('', 'a', 'b');
  const names = fc.constantFrom('Lin Xia', 'Old Zhou', 'Su Yan');
  const anItem = fc.record({ name: names, age: words, look: words }).map(({ name, age, look }) => item(name, { age, look }));
  const aCard = fc
    .record({ name: names, ageText: words, ageAi: words, lookText: words, lookAi: words, lookOwn: fc.boolean() })
    .map(({ name, ageText, ageAi, lookText, lookAi, lookOwn }) => {
      const card = cardOf(item(name));
      card.fields.age = field(ageText, ageAi);
      card.fields.look = field(lookText, lookAi, lookOwn);
      return card;
    });

  /**
   * The cards after a merge.
   * @param cards - The cards before.
   * @param items - The checked items.
   * @returns The cards after, updates in place and added ones at the end.
   */
  function merged(cards: CardModel[], items: ExtractItem<'character'>[]): CardModel[] {
    const { updates, added } = applySettingMerge(cards, items, 'character', NO_STYLE, SOURCE);
    const after = [...cards];
    for (const update of updates) after[update.index] = update.card;
    return [...after, ...added];
  }

  it('never loses a value the user changed', () => {
    fc.assert(
      fc.property(fc.array(aCard, { maxLength: 4 }), fc.array(anItem, { maxLength: 4 }), (cards, items) => {
        const after = merged(cards, items);
        cards.forEach((card, i) => {
          for (const [key, before] of Object.entries(card.fields)) {
            if (fieldEdited(before)) expect(after[i].fields[key as keyof CardModel['fields']]!.text).toBe(before.text);
          }
        });
      }),
    );
  });

  it('adds no second card for a name already in the document', () => {
    fc.assert(
      fc.property(fc.array(aCard, { maxLength: 4 }), fc.array(anItem, { maxLength: 4 }), (cards, items) => {
        const after = merged(cards, items);
        for (const name of new Set(items.map((i) => i.name))) {
          const count = (list: CardModel[]): number => list.filter((c) => c.fields.name?.ai === name || c.fields.name?.text === name).length;
          expect(count(after)).toBe(Math.max(count(cards), 1));
        }
      }),
    );
  });

  it('changes no value when the same items are merged twice', () => {
    fc.assert(
      fc.property(fc.array(aCard, { maxLength: 4 }), fc.array(anItem, { maxLength: 4 }), (cards, items) => {
        const once = merged(cards, items);
        const twice = merged(once, items);
        expect(twice.map((c) => Object.fromEntries(Object.entries(c.fields).map(([k, f]) => [k, f.text])))).toEqual(
          once.map((c) => Object.fromEntries(Object.entries(c.fields).map(([k, f]) => [k, f.text]))),
        );
      }),
    );
  });

  it('leaves the cards of unchecked items as they were', () => {
    fc.assert(
      fc.property(fc.array(aCard, { maxLength: 4 }), fc.array(anItem, { maxLength: 4 }), (cards, items) => {
        const checked = new Set(items.map((i) => i.name));
        const after = merged(cards, items);
        cards.forEach((card, i) => {
          if (!checked.has(card.fields.name!.ai) && !checked.has(card.fields.name!.text)) expect(after[i]).toEqual(card);
        });
      }),
    );
  });
});
