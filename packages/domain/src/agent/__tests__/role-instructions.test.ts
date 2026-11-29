// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The role part of the system prompt (inner#2250): who this Agent works as in
 * its conversation. It is added to the base prompt, never replaces it, and
 * reads after the memory entries and before the progress note. A preset role
 * is resolved to its English prompt from the table in code; a custom role is
 * the user's own text. A general Agent has no role part at all.
 */
import { describe, expect, it } from "vitest";
import type { MemoryContext } from "@breatic/shared";
import { ROLE_PRESETS, instructionsForAgentMemory, instructionsText } from "@domain/agent/instructions.js";

const A = "44444444-4444-4444-8444-444444444444";
const PROJECT_TEXT = "Reply in English.";

/**
 * A memory context, empty unless a case fills it.
 * @param over - The fields a case sets.
 * @returns The context.
 */
function context(over: Partial<MemoryContext> = {}): MemoryContext {
  return { entries: [], migrated: [], olderCount: 0, progress: "", ...over };
}

/**
 * The section the role part holds for a role text.
 * @param text - The role's prompt text.
 * @returns The section.
 */
function roleSection(text: string): string {
  return `## Agent Role\n\n<agent_role>\n${text}\n</agent_role>`;
}

/**
 * The Project Instructions section, as the existing tests spell it.
 * @param text - What the members wrote.
 * @returns The section.
 */
function projectSection(text: string): string {
  return (
    "## Project Instructions\n\n" +
    "Standing requirements the members of this Project wrote for it. Follow them in every reply here; where they conflict with a memory entry, these win.\n\n" +
    "<project_instructions>\n" + text + "\n</project_instructions>"
  );
}

describe("the role presets", () => {
  it("are exactly the four default roles", () => {
    expect(Object.keys(ROLE_PRESETS).sort()).toEqual(["art_director", "director", "screenwriter", "storyboard_artist"]);
  });

  it.each([
    ["screenwriter", "screenwriter"],
    ["director", "director"],
    ["art_director", "art director"],
    ["storyboard_artist", "storyboard artist"],
  ])("give %s a prompt that says who the Agent works as in this conversation", (key, noun) => {
    const prompt = (ROLE_PRESETS as Record<string, string>)[key];

    expect(typeof prompt).toBe("string");
    expect(prompt.startsWith(`In this conversation you work as the user's ${noun}. `)).toBe(true);
    expect(prompt.trim().length > `In this conversation you work as the user's ${noun}.`.length).toBe(true);
  });

  it("never state the product identity the base prompt already states", () => {
    const repeating = Object.entries(ROLE_PRESETS as Record<string, string>)
      .filter(([, prompt]) => prompt.includes("You are the AI core of Breatic") || prompt.includes("AI core of Breatic"))
      .map(([key]) => key);

    expect(repeating).toEqual([]);
  });
});

describe("the role part of the system prompt", () => {
  it("carries a preset role as its prompt text from the table", () => {
    expect(instructionsForAgentMemory("base", context(), undefined, { kind: "preset", key: "director" })).toEqual({
      base: "base",
      project: "## Memory Entries\n\nNo entries yet.",
      role: roleSection((ROLE_PRESETS as Record<string, string>).director),
    });
  });

  it("carries a custom role as the user's text, exactly as written", () => {
    const prompt = "  You are my noir dialogue coach.\nKeep lines short.  \n";

    expect(instructionsForAgentMemory("base", context(), undefined, { kind: "custom", prompt }).role).toBe(roleSection(prompt));
  });

  it("carries a custom role at the 4000 character limit in full", () => {
    const prompt = "r".repeat(4000);

    expect(instructionsForAgentMemory("base", undefined, undefined, { kind: "custom", prompt }).role).toBe(roleSection(prompt));
  });

  it.each([
    ["no role", undefined],
    ["the general role", { kind: "general" as const }],
    ["a custom role of only whitespace", { kind: "custom" as const, prompt: " \n\t " }],
  ])("is left out for %s, leaving the prompt as it is without a role", (_name, role) => {
    const memory = context({ entries: [{ id: A, title: "t" }], progress: "p" });
    const parts = instructionsForAgentMemory("base", memory, PROJECT_TEXT, role);

    expect("role" in parts).toBe(false);
    expect(parts).toEqual(instructionsForAgentMemory("base", memory, PROJECT_TEXT));
    expect(instructionsText(parts)).toBe(
      `base\n\n## Memory Entries\n\n- ${A} · t\n\n## Conversation So Far\n\np\n\n${projectSection(PROJECT_TEXT)}`,
    );
  });

  it("reads after the memory entries and before the progress note and the Project Instructions", () => {
    const parts = instructionsForAgentMemory(
      "base",
      context({ entries: [{ id: A, title: "t" }], progress: "p" }),
      PROJECT_TEXT,
      { kind: "preset", key: "screenwriter" },
    );

    expect(instructionsText(parts)).toBe(
      `base\n\n## Memory Entries\n\n- ${A} · t\n\n${roleSection((ROLE_PRESETS as Record<string, string>).screenwriter)}` +
        `\n\n## Conversation So Far\n\np\n\n${projectSection(PROJECT_TEXT)}`,
    );
  });

  it("follows the base prompt straight away when there is no memory, and comes before the Project Instructions", () => {
    const parts = instructionsForAgentMemory("base", undefined, PROJECT_TEXT, { kind: "custom", prompt: "Be my editor." });

    expect(instructionsText(parts)).toBe(`base\n\n${roleSection("Be my editor.")}\n\n${projectSection(PROJECT_TEXT)}`);
  });

  it("reads last when nothing follows it", () => {
    const parts = instructionsForAgentMemory("base", context(), undefined, { kind: "preset", key: "storyboard_artist" });

    expect(instructionsText(parts)).toBe(
      `base\n\n## Memory Entries\n\nNo entries yet.\n\n${roleSection((ROLE_PRESETS as Record<string, string>).storyboard_artist)}`,
    );
  });
});
