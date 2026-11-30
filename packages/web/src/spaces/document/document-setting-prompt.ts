// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The generation prompt a setting card shows and copies (inner#2142 design
 * 10): the fields a picture shows, in card order, never the name, then the
 * card's style on a line of its own.
 */

import type { SettingKind } from '@breatic/shared';

/** The fields of each kind that go into its prompt, in card order. */
const PROMPT_FIELDS = {
  character: ['age', 'gender', 'look', 'outfit'],
  scene: ['place', 'interiorExterior', 'time', 'lightWeather', 'mood', 'setDressing'],
  prop: ['shape', 'material', 'color'],
  shot: ['shotSize', 'angle', 'movement', 'picture'],
} as const satisfies Record<SettingKind, readonly string[]>;

/** One field in a prompt; empty where the card has nothing yet. */
export interface PromptPart {
  readonly field: string;
  readonly text: string;
}

/** A card's prompt. */
export interface SettingPrompt {
  /** Every prompt field, empty ones included, for the card to show with a placeholder. */
  readonly parts: readonly PromptPart[];
  /** The card's style text, empty when it has none. */
  readonly style: string;
  /** What "Copy" puts on the clipboard: the filled fields, then the style on its own line. */
  readonly copy: string;
}

/**
 * The prompt of a card.
 * @param kind - The card's kind.
 * @param values - The card's field values, by field.
 * @param style - The card's style text.
 * @param separator - What goes between two fields, from the interface language.
 * @returns The prompt.
 */
export function settingPrompt(kind: SettingKind, values: Readonly<Record<string, string>>, style: string, separator: string): SettingPrompt {
  const parts = PROMPT_FIELDS[kind].map((field) => ({ field, text: (values[field] ?? '').replace(/\s*\n\s*/g, ' ').trim() }));
  const joined = parts.filter((part) => part.text !== '').map((part) => part.text).join(separator);
  return { parts, style, copy: style === '' ? joined : `${joined}\n${style}` };
}
