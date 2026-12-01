// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The text tool prompts of the document AI menu (inner#1860, design §5.1):
 * the selection is sent as Markdown and the whole answer comes back as
 * Markdown, so the rewrite commands keep its structure,
 * and custom may change it. The shot list is gone (inner#2142 design 17.3), and
 * extract lists every item of its kind with no rule on how often it appears.
 */

import { describe, expect, it } from "vitest";

import { getPromptForTool } from "@server/config/text-tools.js";

/** The document AI menu's rewrite commands. */
const FIXED_TOOLS = ["polish", "expand", "shorten", "translate", "rewrite"] as const;

/** The sentence asking for the same Markdown structure. */
const SAME_STRUCTURE = "Return Markdown with the same structure (headings, lists, emphasis, links) unless the task says otherwise.";

describe("text tool prompts", () => {
  it.each(FIXED_TOOLS)("%s takes and returns Markdown with the same structure", (tool) => {
    const prompt = getPromptForTool(tool);
    expect(prompt).toContain("The selected text is Markdown.");
    expect(prompt).toContain(SAME_STRUCTURE);
  });

  it("lets custom change the structure as the instruction says", () => {
    const prompt = getPromptForTool("custom");
    expect(prompt).not.toContain(SAME_STRUCTURE);
    expect(prompt).toMatch(/markdown/i);
  });

  it("lets expand write a paragraph as several", () => {
    expect(getPromptForTool("expand")).toMatch(/several paragraphs/i);
  });

  it("has no storyboard prompt any more: it falls back to the generic one", () => {
    expect(getPromptForTool("storyboard")).toBe(getPromptForTool("no-such-tool"));
  });

  it("asks extract for every item of the kind, with no rule and no items left out", () => {
    const prompt = getPromptForTool("extract");
    expect(prompt).not.toMatch(/skipped|skipReason|rule the request gives/);
    expect(prompt).toMatch(/shot/i);
  });

  it.each([...FIXED_TOOLS, "custom", "summarize", "continue", "generate", "character", "script"])("asks %s for no unit tags", (tool) => {
    expect(getPromptForTool(tool)).not.toContain("<u id=");
  });
});
