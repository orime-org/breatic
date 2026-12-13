// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The English product guide names a project role only as the capitalised product noun: Owner, Editor, Commenter,
 * Viewer (inner#2291 R4-2), as the English catalog must (web `frozen-product-terms.test.ts`, "English names a project
 * role only as the capitalised product noun"). The Agent reads the guide and repeats its words to the user, so a
 * lowercase "viewer" here becomes a lowercase role in the Agent's answer.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { loadLocales } from "@breatic/core";

import { renderProductGuide } from "@domain/agent/tools/product-guide.js";
import { initGuideProvider } from "./guide-provider.js";

/** A lowercase project role word, singular or plural. */
const LOWERCASE_ROLE = /\b(?:owners?|editors?|commenters?|viewers?)\b/;

/**
 * Phrases of the rendered guide whose lowercase word is not a project role, each with what the word means there. A
 * phrase whose word does name a role belongs in the fix, not here.
 */
const NON_ROLE_USES: ReadonlyMap<string, string> = new Map([
  // Another member's in-flight task line replaces the red line of whoever is looking at the node, whatever their role.
  ["the viewer's own red line", "the person looking at the screen"],
  // The keys a personal studio's runs use: the account that owns that studio, not the project's Owner role.
  ["the owner's own on a personal studio", "the account owning a personal studio"],
  // The Motion / Timeline editing surface getting narrow.
  ["When the editor is narrow", "the editing surface"],
  // Document content from newer editor software.
  ["a newer version of the editor", "the editor software"],
  // The document Space's loading line, quoted from the catalog (web NON_ROLE_USES `spaces.document.loading`).
  ["Loading editor…", "the text editor component"],
  // A page running older document editor software, and the catalog headline that says so
  // (web NON_ROLE_USES `spaces.document.schemaOutdated.headline`).
  ["older than the document editor", "the editor software"],
  ["Document editor updated", "the editor software"],
]);

beforeAll(() => {
  initGuideProvider();
  loadLocales();
});

describe("the English product guide names a project role only as the capitalised product noun", () => {
  it("every non-role phrase is still in the guide with its lowercase word, so the list never goes stale", () => {
    const guide = renderProductGuide();
    for (const phrase of NON_ROLE_USES.keys()) {
      expect(guide.includes(phrase), phrase).toBe(true);
      expect(phrase, phrase).toMatch(LOWERCASE_ROLE);
    }
  });

  it("no sentence outside the non-role phrases carries a lowercase role word", () => {
    let guide = renderProductGuide();
    for (const phrase of NON_ROLE_USES.keys()) guide = guide.split(phrase).join(" ");
    const offenders = guide
      .split("\n")
      .flatMap((line) => line.split(/(?<=[.!?])\s+/))
      .filter((sentence) => LOWERCASE_ROLE.test(sentence));
    expect(offenders).toEqual([]);
  });
});
