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
export const SETTING_KINDS = ["character", "scene", "prop", "shot"] as const;

/** A kind of setting card. */
export type SettingKind = (typeof SETTING_KINDS)[number];

/** Each kind's fields after its name, in the order a card shows them. */
export const SETTING_FIELDS = {
  character: ["age", "gender", "identity", "look", "outfit", "personality"],
  scene: ["place", "interiorExterior", "time", "lightWeather", "mood", "setDressing"],
  prop: ["shape", "material", "color", "owner", "storyRole"],
  shot: ["shotSize", "angle", "movement", "picture", "sound", "duration", "notes"],
} as const satisfies Record<SettingKind, readonly string[]>;

/** A field of a kind of setting card. */
export type SettingField<K extends SettingKind = SettingKind> = (typeof SETTING_FIELDS)[K][number];

/**
 * One item the extract tool returns for one kind. A type rather than an
 * interface, so a parsed item reads as a plain record.
 */
export type ExtractItemOf<K extends SettingKind> = {
  /** What the script calls it. */
  name: string;
  /** The scenes it appears in, such as "1, 3, 5". */
  scenes: string;
  /** Every field of the kind; empty where the script says nothing. */
  fields: Record<SettingField<K>, string>;
  /** Suggestions for empty fields, each with what it rests on. */
  suggestions: { field: SettingField<K>; value: string; basis: string }[];
};

/** One item the extract tool returns: for a kind, or for any kind as a union of them all. */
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
    scenes: z.string(),
    fields: z.object(shape).strict(),
    suggestions: z.array(z.object({ field: z.enum(fields), value: z.string(), basis: z.string() })),
  });
}

/** An extracted item and the extract calls it has taken items from. */
export interface MergeEntry {
  readonly item: ExtractItem;
  readonly calls: readonly number[];
}

/**
 * Where an item from one extract call merges (inner#2142 design 17.6): into
 * the entry of the same name that has taken nothing from this call yet. Each
 * section's first call and each follow-up is a call of its own; items of one
 * call stay apart, so a run of a single call lists every item as the model
 * returned it; shots never merge.
 * @param entries - The entries so far.
 * @param kind - The kind being extracted.
 * @param item - The arriving item.
 * @param call - The call it came from.
 * @returns The entry's index, or -1 when the item is a new entry.
 */
export function mergeTarget(entries: readonly MergeEntry[], kind: SettingKind, item: ExtractItem, call: number): number {
  if (kind === "shot") return -1;
  return entries.findIndex((entry) => entry.item.name === item.name && !entry.calls.includes(call));
}

/**
 * One item made of an entry and a later item of the same name (inner#2142
 * design 17.6): the scenes joined in the order they first appear, every
 * filled field kept and every empty one taken from the later item, and
 * suggestions kept only for fields still empty, the earlier one per field.
 * @param earlier - The entry's item.
 * @param later - The arriving item.
 * @returns The merged item.
 */
export function mergeExtractItems(earlier: ExtractItem, later: ExtractItem): ExtractItem {
  const scenes = [...new Set([earlier.scenes, later.scenes].flatMap((text) => text.split(",").map((scene) => scene.trim()).filter(Boolean)))];
  const before = earlier.fields as Record<string, string>;
  const after = later.fields as Record<string, string>;
  const fields = Object.fromEntries(Object.keys(before).map((field) => [field, before[field] !== "" ? before[field] : (after[field] ?? "")]));
  const suggestions: { field: string; value: string; basis: string }[] = [];
  for (const suggestion of [...earlier.suggestions, ...later.suggestions]) {
    if (fields[suggestion.field] === "" && !suggestions.some((kept) => kept.field === suggestion.field)) suggestions.push(suggestion);
  }
  return { ...earlier, scenes: scenes.join(", "), fields, suggestions } as ExtractItem;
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
  /** Null: the film style's name in the user's interface language. */
  name: z.string().min(1).max(DOCUMENT_STYLE_NAME_MAX).nullable(),
  /** Null: the film style's subject text in the user's interface language. */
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
