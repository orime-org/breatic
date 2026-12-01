// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project's style settings (inner#2142 design 9.1).
 *
 * Every client and collab read the style list with the same function, so two
 * collab instances that each add an entry at once leave every client seeing
 * the same four entries and the same default.
 */

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  DOCUMENT_STYLES_MAX,
  SETTING_FIELDS,
  SETTING_KINDS,
  extractElementSchema,
  readDocumentStyles,
} from "@shared/document-settings.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

/**
 * One stored style entry.
 * @param id - Its id.
 * @param presetId - Its preset, or null for one the user wrote.
 * @returns The entry as meta stores it.
 */
function entry(id: string, presetId: string | null): Record<string, unknown> {
  return { id, presetId, name: null, text: null };
}

describe("readDocumentStyles", () => {
  it("reads nothing from nothing", () => {
    expect(readDocumentStyles([], undefined)).toEqual({ styles: [], defaultId: null, dropped: [] });
  });

  it("skips entries that do not match the schema", () => {
    const read = readDocumentStyles([{ id: "not-a-uuid", presetId: null, name: null, text: null }, entry(A, null), 7], undefined);
    expect(read.styles.map((style) => style.id)).toEqual([A]);
    expect(read.dropped).toEqual([0, 2]);
  });

  it("keeps the first entry of an id and of a preset, and every entry the user wrote", () => {
    const read = readDocumentStyles(
      [entry(A, "film-noir"), entry(B, null), entry(A, "ukiyo-e"), entry(C, "film-noir"), entry(D, null)],
      undefined,
    );
    expect(read.styles.map((style) => style.id)).toEqual([A, B, D]);
    expect(read.dropped).toEqual([2, 3]);
  });

  it("keeps the first four", () => {
    const read = readDocumentStyles([entry(A, null), entry(B, null), entry(C, null), entry(D, null), entry(E, null)], undefined);
    expect(read.styles.map((style) => style.id)).toEqual([A, B, C, D]);
    expect(read.dropped).toEqual([4]);
  });

  it("puts the default first and the rest in stored order", () => {
    const read = readDocumentStyles([entry(A, null), entry(B, null), entry(C, null)], C);
    expect(read.defaultId).toBe(C);
    expect(read.styles.map((style) => style.id)).toEqual([C, A, B]);
  });

  it("falls back to the first entry when the default key points at no kept entry", () => {
    const fifth = readDocumentStyles([entry(A, null), entry(B, null), entry(C, null), entry(D, null), entry(E, null)], E);
    expect(fifth.defaultId).toBe(A);
    expect(readDocumentStyles([entry(A, null), entry(B, null)], "gone").defaultId).toBe(A);
    expect(readDocumentStyles([entry(A, null)], 42).defaultId).toBe(A);
  });

  it("reads any stored sequence into at most four distinct entries, keeping what the user wrote", () => {
    const ids = fc.constantFrom(A, B, C, D, E);
    const presets = fc.constantFrom(null, "film-noir", "ukiyo-e");
    const stored = fc.array(fc.record({ id: ids, presetId: presets }).map(({ id, presetId }) => entry(id, presetId)), { maxLength: 12 });
    fc.assert(
      fc.property(stored, fc.option(ids, { nil: undefined }), (entries, defaultId) => {
        const read = readDocumentStyles(entries, defaultId);
        const kept = read.styles.map((style) => style.id);
        expect(kept.length).toBeLessThanOrEqual(DOCUMENT_STYLES_MAX);
        expect(new Set(kept).size).toBe(kept.length);
        const presetIds = read.styles.flatMap((style) => (style.presetId === null ? [] : [style.presetId]));
        expect(new Set(presetIds).size).toBe(presetIds.length);
        expect(read.styles.length + read.dropped.length).toBe(entries.length);
        expect(read.defaultId === null).toBe(read.styles.length === 0);
        if (read.styles.length > 0) expect(read.styles[0]!.id).toBe(read.defaultId);
        // Entries the user wrote with distinct ids all stay, up to the cap.
        const written = new Set(entries.filter((e) => e.presetId === null).map((e) => e.id as string));
        if (entries.every((e) => e.presetId === null)) expect(kept.length).toBe(Math.min(written.size, DOCUMENT_STYLES_MAX));
      }),
    );
  });
});

describe("the setting kinds (inner#2142 design 17.2)", () => {
  it("offers shots after props", () => {
    expect([...SETTING_KINDS]).toEqual(["character", "scene", "prop", "shot"]);
  });

  it("gives a shot its seven fields, in card order", () => {
    expect((SETTING_FIELDS as Record<string, readonly string[]>)["shot"]).toEqual([
      "shotSize",
      "angle",
      "movement",
      "picture",
      "sound",
      "duration",
      "notes",
    ]);
  });
});

describe("one extracted item (inner#2142 design 17.1, 17.2)", () => {
  const SHOT = {
    name: "Shot 1 Lin Xia waits at the school gate",
    scenes: "1",
    fields: { shotSize: "wide", angle: "eye level", movement: "static", picture: "Lin Xia leans on the gate", sound: "school bell", duration: "4s", notes: "" },
    suggestions: [{ field: "notes", value: "establishes the place", basis: "scene 1 opens here" }],
  };

  it("parses a shot with its seven fields and a suggestion for an empty one", () => {
    const schema = extractElementSchema("shot" as never);
    expect(schema.parse(SHOT)).toEqual(SHOT);
  });

  it("refuses a shot that leaves out one of its fields", () => {
    const schema = extractElementSchema("shot" as never);
    const { notes: _notes, ...fewer } = SHOT.fields;
    expect(schema.safeParse({ ...SHOT, fields: fewer }).success).toBe(false);
  });

  it("asks for no skipped flag or skip reason: every item listed is one to extract", () => {
    const item = {
      name: "Lin Xia",
      scenes: "1, 3",
      fields: { age: "17", gender: "female", identity: "student", look: "", outfit: "uniform", personality: "quiet" },
      suggestions: [],
    };
    const schema = extractElementSchema("character");
    expect(schema.safeParse(item).success).toBe(true);
    // An item that still carries the old keys parses, and they do not come through.
    const parsed = schema.parse({ ...item, skipped: true, skipReason: "only in scene 4" }) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty("skipped");
    expect(parsed).not.toHaveProperty("skipReason");
  });
});
