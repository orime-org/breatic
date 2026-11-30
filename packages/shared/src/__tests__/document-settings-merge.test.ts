// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Merging extracted items across the sections of a long document (inner#2142
 * design 17.6). The server lists what earlier sections found by this rule and
 * the extract panel folds arriving items by it, so both read it here.
 */

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeExtractItems, sectionMergeTarget, type ExtractItem } from "@shared/document-settings.js";

/**
 * A character item.
 * @param name - Its name.
 * @param scenes - Its scenes.
 * @param fields - The fields it fills.
 * @param suggestions - Its suggestions.
 * @returns The item.
 */
function character(
  name: string,
  scenes: string,
  fields: Partial<Record<string, string>> = {},
  suggestions: { field: string; value: string; basis: string }[] = [],
): ExtractItem<"character"> {
  return {
    name,
    scenes,
    fields: { age: "", gender: "", identity: "", look: "", outfit: "", personality: "", ...fields },
    suggestions,
  } as ExtractItem<"character">;
}

describe("mergeExtractItems", () => {
  it("joins the scenes in the order they first appear", () => {
    expect(mergeExtractItems(character("Lin", "1, 3"), character("Lin", "3, 7, 9")).scenes).toBe("1, 3, 7, 9");
  });

  it("keeps a filled field and fills an empty one from the later item", () => {
    const merged = mergeExtractItems(character("Lin", "1", { age: "17" }), character("Lin", "5", { age: "18", outfit: "coat" }));
    expect(merged.fields).toMatchObject({ age: "17", outfit: "coat" });
  });

  it("keeps suggestions only for fields still empty, the earlier one winning", () => {
    const merged = mergeExtractItems(
      character("Lin", "1", {}, [{ field: "look", value: "short hair", basis: "scene 1" }]),
      character("Lin", "5", { outfit: "coat" }, [
        { field: "look", value: "long hair", basis: "scene 5" },
        { field: "outfit", value: "scarf", basis: "scene 5" },
        { field: "age", value: "about 17", basis: "scene 5" },
      ]),
    );
    expect(merged.suggestions).toEqual([
      { field: "look", value: "short hair", basis: "scene 1" },
      { field: "age", value: "about 17", basis: "scene 5" },
    ]);
  });

  it("drops an earlier suggestion once the later item fills that field", () => {
    const merged = mergeExtractItems(
      character("Lin", "1", {}, [{ field: "outfit", value: "scarf", basis: "scene 1" }]),
      character("Lin", "5", { outfit: "coat" }),
    );
    expect(merged.suggestions).toEqual([]);
  });
});

describe("sectionMergeTarget", () => {
  const entries = [
    { item: character("Lin", "1"), sections: [0] },
    { item: character("Zhou", "2"), sections: [0, 1] },
  ];

  it("finds the entry of the same name from another section", () => {
    expect(sectionMergeTarget(entries, "character", character("Lin", "8"), 1)).toBe(0);
  });

  it("leaves an item of the same name from the same section apart", () => {
    expect(sectionMergeTarget(entries, "character", character("Lin", "2"), 0)).toBe(-1);
    expect(sectionMergeTarget(entries, "character", character("Zhou", "4"), 1)).toBe(-1);
  });

  it("leaves an item of a new name apart", () => {
    expect(sectionMergeTarget(entries, "character", character("Mei", "8"), 1)).toBe(-1);
  });

  it("never merges shots", () => {
    const shots = [{ item: { name: "Shot 1", scenes: "1", fields: {}, suggestions: [] } as unknown as ExtractItem, sections: [0] }];
    expect(sectionMergeTarget(shots, "shot", shots[0]!.item, 1)).toBe(-1);
  });

  it("keeps every item of a one-section document as its own entry", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("Lin", "Zhou", "Mei"), { maxLength: 12 }), (names) => {
        const folded: { item: ExtractItem; sections: number[] }[] = [];
        for (const name of names) {
          const item = character(name, "1");
          const at = sectionMergeTarget(folded, "character", item, 0);
          if (at === -1) folded.push({ item, sections: [0] });
          else folded[at] = { item: mergeExtractItems(folded[at]!.item, item), sections: [...folded[at]!.sections, 0] };
        }
        expect(folded.map((entry) => entry.item.name)).toEqual(names);
      }),
    );
  });
});
