// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Comparing extracted items with the setting cards in this document, and
 * merging them in (inner#2142 design 7). Pure functions over card models;
 * the editor reads its cards into this shape and writes the result back.
 *
 * A field keeps the value the user sees (`text`) apart from the value the AI
 * gave (`ai`), so a later extract can tell an edit of the user's from a
 * change in the script and keep the user's.
 */

import { matchKey, SETTING_FIELDS, type ExtractItem, type SettingField, type SettingKind } from '@breatic/shared';

/** One field of a card. */
export interface CardField {
  /** What the field holds. */
  readonly text: string;
  /** What the AI gave for it last. */
  readonly ai: string;
  /** Whether its cell holds a block the AI never writes there, such as a picture. */
  readonly ownBlocks: boolean;
  /** Whether the last extract changed it to a new value from the script. */
  readonly revised: boolean;
  /** The AI value before that change. */
  readonly revisedFrom: string;
  /** The AI's suggestion while the field is empty. */
  readonly suggestion: string;
  /** What the suggestion rests on. */
  readonly suggestionBasis: string;
}

/**
 * Whether the user changed a field (design 7.2): its words differ from the
 * AI's, or its cell holds something the AI never writes.
 * @param field - The field.
 * @returns True when the user changed it.
 */
export function fieldEdited(field: CardField): boolean {
  return field.text !== field.ai || field.ownBlocks;
}

/** A field of a card: its name or one of its kind's fields. */
export type CardFieldKey = 'name' | SettingField;

/** A setting card. */
export interface CardModel {
  readonly kind: SettingKind;
  /** Its fields; a field the card does not have is absent. */
  readonly fields: Partial<Record<CardFieldKey, CardField>>;
  /** The style written into it when it was inserted or last updated. */
  readonly styleName: string;
  readonly styleText: string;
  /** The scenes it appears in, such as "1, 3, 5". */
  readonly scenes: string;
  /** The Space it was extracted from. */
  readonly sourceSpaceId: string;
}

/** Which row of design 7.2 a field falls in, and the field after it. */
export interface FieldMerge {
  readonly row: 1 | 2 | 3 | 4;
  readonly next: CardField;
}

/**
 * One field merged with a new value (design 7.2): four rows, exactly one of
 * which holds for any field and value.
 * @param field - The field as stored.
 * @param value - The new value from the script, empty when it says nothing.
 * @param suggestion - The new suggestion, empty when there is none.
 * @param basis - What the suggestion rests on.
 * @returns The row and the field after it.
 */
export function mergeField(field: CardField, value: string, suggestion: string, basis: string): FieldMerge {
  const suggested = { suggestion, suggestionBasis: basis };
  if (value === field.ai || value === '') return { row: 1, next: { ...field, revised: false, ...suggested } };
  if (!fieldEdited(field)) {
    return { row: 2, next: { text: value, ai: value, ownBlocks: false, revised: true, revisedFrom: field.ai, ...suggested } };
  }
  return { row: field.text === value ? 3 : 4, next: { ...field, ai: value, revised: false, ...suggested } };
}

/** How one field of an item compares with its card, for the panel. */
export type CompareLine =
  | { readonly field: CardFieldKey; readonly change: 'new'; readonly from: string; readonly to: string }
  | { readonly field: CardFieldKey; readonly change: 'kept' };

/** How an item compares with the cards in this document. */
export interface Comparison {
  /** New: no card of its kind has its name; changed: some field takes a new value; same: neither. */
  readonly status: 'new' | 'changed' | 'same';
  /** The position of its card among the cards, null when it is new. */
  readonly index: number | null;
  /** The fields that take a new value, and those the user changed and keeps. */
  readonly lines: readonly CompareLine[];
}

/**
 * The fields of a kind's card, the name first.
 * @param kind - The kind.
 * @returns The field keys in card order.
 */
function keysOf(kind: SettingKind): readonly CardFieldKey[] {
  return ['name', ...SETTING_FIELDS[kind]];
}

/**
 * What an item says for one field of its card, and its suggestion.
 * @param item - The item.
 * @param key - The field.
 * @returns The value, the suggestion and its basis.
 */
function itemValue(item: ExtractItem, key: CardFieldKey): { value: string; suggestion: string; basis: string } {
  const value = key === 'name' ? item.name : (item.fields as Record<string, string>)[key] ?? '';
  const suggested = item.suggestions.find((s) => s.field === key);
  return { value, suggestion: suggested?.value ?? '', basis: suggested?.basis ?? '' };
}

/**
 * The first card of a kind whose name, or AI name, matches an item's (design 7.1).
 * @param cards - The cards in document order.
 * @param kind - The kind.
 * @param name - The item's name.
 * @returns Its position, or null.
 */
function cardFor(cards: readonly CardModel[], kind: SettingKind, name: string): number | null {
  const key = matchKey(name);
  const at = cards.findIndex(
    (card) => card.kind === kind && card.fields.name !== undefined && (matchKey(card.fields.name.text) === key || matchKey(card.fields.name.ai) === key),
  );
  return at < 0 ? null : at;
}

/**
 * Compare an item with the cards in this document, for the panel's tag and
 * the fields it lists (design 6.3, 7.2).
 * @param item - The item.
 * @param cards - The cards in this document, in document order.
 * @param kind - The kind being extracted.
 * @returns How it compares.
 */
export function compareItem(item: ExtractItem, cards: readonly CardModel[], kind: SettingKind): Comparison {
  const index = cardFor(cards, kind, item.name);
  if (index === null) return { status: 'new', index: null, lines: [] };
  const card = cards[index];
  const lines: CompareLine[] = [];
  for (const key of keysOf(kind)) {
    const field = card.fields[key];
    if (field === undefined) continue;
    const { value } = itemValue(item, key);
    const { row } = mergeField(field, value, '', '');
    if (row === 2) lines.push({ field: key, change: 'new', from: field.ai, to: value });
    else if (row === 4 || (row === 1 && fieldEdited(field))) lines.push({ field: key, change: 'kept' });
  }
  return { status: lines.some((line) => line.change === 'new') ? 'changed' : 'same', index, lines };
}

/** The style a merge writes into every card it inserts or updates. */
export interface MergeStyle {
  readonly name: string;
  readonly text: string;
}

/** Where the items were extracted from. */
export interface MergeSource {
  readonly spaceId: string;
}

/** What a merge writes. */
export interface MergeResult {
  /** Cards of this document updated in place, by position. */
  readonly updates: readonly { readonly index: number; readonly card: CardModel }[];
  /** New cards, in item order, for the end of the document. */
  readonly added: readonly CardModel[];
}

/**
 * A new card for an item (design 7.3).
 * @param item - The item.
 * @param kind - Its kind.
 * @param style - The style written into it.
 * @param source - Where it was extracted from.
 * @returns The card.
 */
function newCard(item: ExtractItem, kind: SettingKind, style: MergeStyle, source: MergeSource): CardModel {
  const fields: Partial<Record<CardFieldKey, CardField>> = {};
  for (const key of keysOf(kind)) {
    const { value, suggestion, basis } = itemValue(item, key);
    fields[key] = { text: value, ai: value, ownBlocks: false, revised: false, revisedFrom: '', suggestion, suggestionBasis: basis };
  }
  return { kind, fields, styleName: style.name, styleText: style.text, scenes: item.scenes, sourceSpaceId: source.spaceId };
}

/**
 * A card updated in place from an item (design 7.2, 7.3); a field the card
 * does not have is skipped.
 * @param card - The card.
 * @param item - The item.
 * @param style - The style written into it.
 * @param source - Where the item was extracted from.
 * @returns The card after.
 */
function updatedCard(card: CardModel, item: ExtractItem, style: MergeStyle, source: MergeSource): CardModel {
  const fields: Partial<Record<CardFieldKey, CardField>> = { ...card.fields };
  for (const key of keysOf(card.kind)) {
    const field = card.fields[key];
    if (field === undefined) continue;
    const { value, suggestion, basis } = itemValue(item, key);
    fields[key] = mergeField(field, value, suggestion, basis).next;
  }
  return { ...card, fields, styleName: style.name, styleText: style.text, scenes: item.scenes, sourceSpaceId: source.spaceId };
}

/**
 * Merge the checked items into this document's cards (design 7): an item
 * whose card is here updates it in place, any other becomes a new card. Each
 * card is merged once per insert: a second item of the same name is left out,
 * since merging twice would read the user's value, taken as the AI value by
 * the first, as unchanged and replace it.
 * @param cards - The cards in this document, in document order.
 * @param items - The checked items.
 * @param kind - The kind being extracted.
 * @param style - The style the user chose for this insert.
 * @param source - Where the items were extracted from.
 * @returns The updates and the new cards.
 */
export function applySettingMerge(
  cards: readonly CardModel[],
  items: readonly ExtractItem[],
  kind: SettingKind,
  style: MergeStyle,
  source: MergeSource,
): MergeResult {
  const working = [...cards];
  const updated = new Map<number, CardModel>();
  const merged = new Set<number>();
  for (const item of items) {
    const at = cardFor(working, kind, item.name);
    if (at === null) {
      merged.add(working.length);
      working.push(newCard(item, kind, style, source));
      continue;
    }
    if (merged.has(at)) continue;
    merged.add(at);
    working[at] = updatedCard(working[at], item, style, source);
    if (at < cards.length) updated.set(at, working[at]);
  }
  return {
    updates: [...updated].map(([index, card]) => ({ index, card })),
    added: working.slice(cards.length),
  };
}
