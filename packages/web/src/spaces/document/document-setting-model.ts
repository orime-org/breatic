// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Setting cards as models, and the new cards an insert puts at the end of a
 * document (inner#2142 design 7). Every insert makes fresh cards from the
 * checked items; the cards already in a document are never read or changed,
 * and the user edits whatever does not suit.
 */

import { SETTING_FIELDS, type ExtractItem, type SettingField, type SettingKind } from '@breatic/shared';

/** One field of a card. */
export interface CardField {
  /** What the field holds. */
  readonly text: string;
  /** The AI's suggestion while the field is empty. */
  readonly suggestion: string;
  /** What the suggestion rests on. */
  readonly suggestionBasis: string;
}

/** A field of a card: its name or one of its kind's fields. */
export type CardFieldKey = 'name' | SettingField;

/** A setting card. */
export interface CardModel {
  readonly kind: SettingKind;
  /** Its fields; a field the card does not have is absent. */
  readonly fields: Partial<Record<CardFieldKey, CardField>>;
  /** The style written into it when it was inserted. */
  readonly styleName: string;
  readonly styleText: string;
  /** The scenes it appears in, such as "1, 3, 5". */
  readonly scenes: string;
  /** The Space it was extracted from. */
  readonly sourceSpaceId: string;
}

/** The style an insert writes into every card it puts in. */
export interface CardStyle {
  readonly name: string;
  readonly text: string;
}

/** Where the items were extracted from. */
export interface CardSource {
  readonly spaceId: string;
}

/**
 * A new card for each checked item, in item order (design 7).
 * @param items - The checked items.
 * @param kind - The kind being extracted.
 * @param style - The style the user chose for this insert.
 * @param source - Where the items were extracted from.
 * @returns The cards.
 */
export function newSettingCards(items: readonly ExtractItem[], kind: SettingKind, style: CardStyle, source: CardSource): CardModel[] {
  return items.map((item) => {
    const fields: Partial<Record<CardFieldKey, CardField>> = {};
    for (const key of ['name', ...SETTING_FIELDS[kind]] as const) {
      const suggested = item.suggestions.find((s) => s.field === key);
      fields[key] = {
        text: key === 'name' ? item.name : (item.fields as Record<string, string>)[key] ?? '',
        suggestion: suggested?.value ?? '',
        suggestionBasis: suggested?.basis ?? '',
      };
    }
    return { kind, fields, styleName: style.name, styleText: style.text, scenes: item.scenes, sourceSpaceId: source.spaceId };
  });
}
