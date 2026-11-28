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

/** One item the extract tool returns for one kind. */
export interface ExtractItemOf<K extends SettingKind> {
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

/** One item the extract tool returns: for a kind, or for any kind as a union of the three. */
export type ExtractItem<K extends SettingKind = SettingKind> = K extends SettingKind ? ExtractItemOf<K> : never;

/**
 * The schema of one item the extract tool returns for a kind.
 * @param kind - The kind being extracted.
 * @returns The item schema, every field of the kind required as a string.
 */
export function extractElementSchema<K extends SettingKind>(kind: K): z.ZodType<ExtractItemOf<K>> {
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

/** The most styles a Project keeps (inner#2142 design 9.1). */
export const DOCUMENT_STYLES_MAX = 4;

/** The longest name of a style. */
export const DOCUMENT_STYLE_NAME_MAX = 80;

/** The longest text of a style. */
export const DOCUMENT_STYLE_TEXT_MAX = 2000;

/** The meta document array holding the Project's styles, in the order they were added. */
export const META_DOCUMENT_STYLES = "documentStyles";

/** The meta document map holding the default style's id under `id`. */
export const META_DOCUMENT_STYLES_DEFAULT = "documentStylesDefault";

/** One stored style: a film style when `presetId` is set, else one the user wrote. */
export const documentStyleEntrySchema = z.object({
  id: z.uuid(),
  presetId: z.string().min(1).max(120).nullable(),
  /** Null: the film style's name in the reader's interface language. */
  name: z.string().min(1).max(DOCUMENT_STYLE_NAME_MAX).nullable(),
  /** Null: the film style's subject text in the reader's interface language. */
  text: z.string().max(DOCUMENT_STYLE_TEXT_MAX).nullable(),
});

/** One stored style. */
export type DocumentStyle = z.infer<typeof documentStyleEntrySchema>;

/** The Project's styles as every client and collab read them. */
export interface DocumentStyles {
  /** The kept styles, the default first and the rest in stored order. */
  styles: DocumentStyle[];
  /** The default style's id, null when there is none. */
  defaultId: string | null;
  /** The stored positions the reading leaves out, which collab deletes on its next write. */
  dropped: number[];
}

/**
 * A name as two names are compared (inner#2142 design 7.1): NFKC, trimmed,
 * runs of white space as one space, lower case.
 * @param name - The name.
 * @returns The key it compares by.
 */
export function matchKey(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The Project's styles as stored in meta, read the one way every client and
 * collab read them (inner#2142 design 9.1). Entries that do not match the
 * schema are skipped; the first entry of an id, and of a film style, is kept;
 * only the first four are kept; the default is the stored default id when it
 * names a kept entry, else the first. Two collab instances writing at once can
 * store a fifth entry or a repeated film style, and every reader leaves it out
 * the same way.
 * @param entries - The stored entries, in stored order.
 * @param storedDefault - The stored default id.
 * @returns The styles, their default and the stored positions left out.
 */
export function readDocumentStyles(entries: readonly unknown[], storedDefault: unknown): DocumentStyles {
  const kept: DocumentStyle[] = [];
  const dropped: number[] = [];
  const ids = new Set<string>();
  const presets = new Set<string>();
  entries.forEach((raw, at) => {
    const parsed = documentStyleEntrySchema.safeParse(raw);
    const style = parsed.success ? parsed.data : null;
    const repeated = style !== null && (ids.has(style.id) || (style.presetId !== null && presets.has(style.presetId)));
    if (style === null || repeated || kept.length >= DOCUMENT_STYLES_MAX) {
      dropped.push(at);
      return;
    }
    kept.push(style);
    ids.add(style.id);
    if (style.presetId !== null) presets.add(style.presetId);
  });
  const chosen = kept.find((style) => style.id === storedDefault) ?? kept[0];
  if (chosen === undefined) return { styles: [], defaultId: null, dropped };
  return { styles: [chosen, ...kept.filter((style) => style !== chosen)], defaultId: chosen.id, dropped };
}
