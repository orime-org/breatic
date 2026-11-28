// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Document setting cards (inner#2142): the kinds, each kind's fields in the
 * order a card shows them, and the shape of one item the extract tool
 * returns. The server asks the model for this shape and web lays cards out
 * from the same lists, so both read them here.
 */

import { z } from "zod";

/** The kinds of setting card, in the order the rail offers them. */
export const SETTING_KINDS = ["character", "scene", "prop"] as const;

/** A kind of setting card. */
export type SettingKind = (typeof SETTING_KINDS)[number];

/** Each kind's fields after its name, in the order a card shows them. */
export const SETTING_FIELDS = {
  character: ["age", "gender", "identity", "look", "outfit", "personality"],
  scene: ["place", "interiorExterior", "time", "lightWeather", "mood", "setDressing"],
  prop: ["shape", "material", "color", "owner", "storyRole"],
} as const satisfies Record<SettingKind, readonly string[]>;

/** A field of a kind of setting card. */
export type SettingField<K extends SettingKind = SettingKind> = (typeof SETTING_FIELDS)[K][number];

/** The most names of existing cards one extract request carries. */
export const EXTRACT_EXISTING_MAX = 200;

/** The longest name of an existing card one extract request carries. */
export const EXTRACT_EXISTING_NAME_MAX = 80;

/** One item the extract tool returns for a kind. */
export interface ExtractItem<K extends SettingKind = SettingKind> {
  /** What the script calls it. */
  name: string;
  /** Whether the item was left out by the kind's rule. */
  skipped: boolean;
  /** Why it was left out, empty when it was not. */
  skipReason: string;
  /** The scenes it appears in, such as "1, 3, 5". */
  scenes: string;
  /** Every field of the kind; empty where the script says nothing. */
  fields: Record<SettingField<K>, string>;
  /** Suggestions for empty fields, each with what it rests on. */
  suggestions: { field: SettingField<K>; value: string; basis: string }[];
}

/**
 * The schema of one item the extract tool returns for a kind.
 * @param kind - The kind being extracted.
 * @returns The item schema, every field of the kind required as a string.
 */
export function extractElementSchema<K extends SettingKind>(kind: K): z.ZodType<ExtractItem<K>> {
  const fields = SETTING_FIELDS[kind] as readonly SettingField<K>[] as [SettingField<K>, ...SettingField<K>[]];
  const shape = Object.fromEntries(fields.map((field) => [field, z.string()]));
  return z.object({
    name: z.string(),
    skipped: z.boolean(),
    skipReason: z.string(),
    scenes: z.string(),
    fields: z.object(shape).strict(),
    suggestions: z.array(z.object({ field: z.enum(fields), value: z.string(), basis: z.string() })),
  });
}
