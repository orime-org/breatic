// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The role part of the system prompt (inner#2250 design 5.1, 8): who this
 * Agent is called (inner#2322 design 3) and how it works. Every Agent holds its own copy of a role
 * template, which its user may have rewritten in any language or emptied; the
 * section carries the name line and then that copy exactly as stored, so the
 * key of the template it came from never reaches the model. It is added after
 * the memory entries and before the progress note; an emptied copy leaves only
 * the name line, and the section is out only when no name is given either. The words around the copy say three things: the rules above
 * win where the role conflicts with them, spending credits included; the role
 * decides what is done first and in what order; the Project Instructions win
 * over the role.
 */
import { describe, expect, it } from "vitest";
import type { MemoryContext } from "@breatic/shared";
import * as instructions from "@domain/agent/instructions.js";
import { instructionsForAgentMemory, instructionsText } from "@domain/agent/instructions.js";

const A = "44444444-4444-4444-8444-444444444444";
const PROJECT_TEXT = "Reply in English.";
const DIRECTOR = "In this conversation you work as the user's director.\n\nYou lead with intent.";

/** The role argument as the contract carries it: the template it came from and the text the Agent holds. */
type Role = { template: "general" | "screenwriter" | "director" | "art_director" | "storyboard_artist" | "character"; prompt: string };

/**
 * Assemble with a role in the contract's shape, whatever the signature types today.
 * @param base - The base prompt.
 * @param memory - The memory, if any.
 * @param projectText - The Project Instructions, if any.
 * @param role - The Agent's role.
 * @returns The parts.
 */
function assemble(
  base: string,
  memory: MemoryContext | undefined,
  projectText: string | undefined,
  role: Role | undefined,
  ...name: [] | [string | null]
): instructions.Instructions {
  return (instructionsForAgentMemory as (...args: unknown[]) => instructions.Instructions)(base, memory, projectText, role, ...name);
}

/**
 * A memory context, empty unless a case fills it.
 * @param over - The fields a case sets.
 * @returns The context.
 */
function context(over: Partial<MemoryContext> = {}): MemoryContext {
  return { entries: [], migrated: [], olderCount: 0, progress: "", ...over };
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

/**
 * The words around the role text: everything between the heading and the tag.
 * @param section - The role section.
 * @returns Those words, whitespace folded.
 */
function frame(section: string): string {
  const inner = section.slice(section.indexOf("\n\n"), section.indexOf("<agent_role>"));
  return inner.replace(/\s+/g, " ").trim();
}

describe("the role templates in code", () => {
  it("are gone: every template's text lives in locales/agent-roles, and each Agent holds its own copy", () => {
    expect("ROLE_PRESETS" in instructions).toBe(false);
  });
});

describe("the role part of the system prompt", () => {
  it("carries the Agent's own text inside the agent_role tag, under the Agent Role heading", () => {
    const role = assemble("base", context(), undefined, { template: "director", prompt: DIRECTOR }).role ?? "";

    expect(role.startsWith("## Agent Role\n\n")).toBe(true);
    expect(role.endsWith(`<agent_role>\n${DIRECTOR}\n</agent_role>`)).toBe(true);
  });

  it("carries a rewritten text in any language exactly as stored", () => {
    const prompt = "  你是我的黑色电影对白教练。\nKeep lines short.  \n";

    expect(assemble("base", undefined, undefined, { template: "general", prompt }).role).toContain(`<agent_role>\n${prompt}\n</agent_role>`);
  });

  it("carries a text at the 12000 character limit in full", () => {
    const prompt = "r".repeat(12000);

    expect(assemble("base", undefined, undefined, { template: "general", prompt }).role).toContain(`<agent_role>\n${prompt}\n</agent_role>`);
  });

  it("reads only the text: the same text from two templates gives the same section, and the key never reaches the model", () => {
    const fromGeneral = assemble("base", context(), undefined, { template: "general", prompt: "Be my editor." }).role;
    const fromDirector = assemble("base", context(), undefined, { template: "director", prompt: "Be my editor." }).role;

    expect(fromDirector).toBe(fromGeneral);
    expect(fromDirector).not.toContain("director");
    expect(fromDirector).not.toContain("storyboard_artist");
  });

  it("says around the text that the rules above win over it, the rules on spending credits included", () => {
    const words = frame(assemble("base", undefined, undefined, { template: "director", prompt: DIRECTOR }).role ?? "");

    expect(words).toMatch(/rules above/i);
    expect(words).toMatch(/\bwin\b/i);
    expect(words).toMatch(/credits/i);
  });

  it("says around the text that the role decides what is done first and the order of the work", () => {
    const words = frame(assemble("base", undefined, undefined, { template: "director", prompt: DIRECTOR }).role ?? "");

    expect(words).toMatch(/what you do first/i);
    expect(words).toMatch(/order/i);
  });

  it("says around the text that the Project Instructions win over the role", () => {
    const words = frame(assemble("base", undefined, undefined, { template: "director", prompt: DIRECTOR }).role ?? "");

    expect(words).toMatch(/Project Instructions win/);
  });

  it("says around the text that the user chose it for this Agent and may have rewritten it", () => {
    const words = frame(assemble("base", undefined, undefined, { template: "director", prompt: DIRECTOR }).role ?? "");

    expect(words).toMatch(/rewritten/i);
  });

  it.each([
    ["no role", undefined],
    ["an emptied text", { template: "director" as const, prompt: "" }],
    ["a text of only whitespace", { template: "general" as const, prompt: " \n\t " }],
  ])("is left out for %s, leaving the prompt as it is without a role", (_name, role) => {
    const memory = context({ entries: [{ id: A, title: "t" }], progress: "p" });
    const parts = assemble("base", memory, PROJECT_TEXT, role);

    expect("role" in parts).toBe(false);
    expect(parts).toEqual(instructionsForAgentMemory("base", memory, PROJECT_TEXT));
  });

  it("reads after the memory entries and before the progress note and the Project Instructions", () => {
    const parts = assemble("base", { entries: [{ id: A, title: "t" }], migrated: [], olderCount: 0, progress: "p" }, PROJECT_TEXT, {
      template: "screenwriter",
      prompt: "Lead with the page.",
    });
    const text = instructionsText(parts);

    expect(text.startsWith(`base\n\n## Memory Entries\n\n- ${A} · t\n\n## Agent Role\n\n`)).toBe(true);
    expect(text.endsWith(`<agent_role>\nLead with the page.\n</agent_role>\n\n## Conversation So Far\n\np\n\n${projectSection(PROJECT_TEXT)}`)).toBe(true);
  });

  it("follows the base prompt straight away when there is no memory, and comes before the Project Instructions", () => {
    const text = instructionsText(assemble("base", undefined, PROJECT_TEXT, { template: "general", prompt: "Be my editor." }));

    expect(text.startsWith("base\n\n## Agent Role\n\n")).toBe(true);
    expect(text.endsWith(`<agent_role>\nBe my editor.\n</agent_role>\n\n${projectSection(PROJECT_TEXT)}`)).toBe(true);
  });

  it("reads last when nothing follows it", () => {
    const text = instructionsText(assemble("base", context(), undefined, { template: "storyboard_artist", prompt: "Lead with the shot list." }));

    expect(text.startsWith("base\n\n## Memory Entries\n\nNo entries yet.\n\n## Agent Role\n\n")).toBe(true);
    expect(text.endsWith("<agent_role>\nLead with the shot list.\n</agent_role>")).toBe(true);
  });
});

describe("the Agent's own name (inner#2322 design 3)", () => {
  const NAME_LINE = 'Your name in the user\'s Agent column is "阿甘".';
  const NO_NAME_LINE = "You have no name yet in the user's Agent column.";

  it("opens the section with the name the Agent has in the rail, before the role", () => {
    const section = assemble("base", context(), undefined, { template: "character", prompt: "Play Forrest." }, "阿甘").role ?? "";

    expect(section.startsWith(`## Agent Role\n\n${NAME_LINE}\n\n`)).toBe(true);
    expect(section.endsWith("<agent_role>\nPlay Forrest.\n</agent_role>")).toBe(true);
  });

  it("says the Agent has no name yet when it has none", () => {
    const section = assemble("base", context(), undefined, { template: "general", prompt: "Be my editor." }, null).role ?? "";

    expect(section.startsWith(`## Agent Role\n\n${NO_NAME_LINE}\n\n`)).toBe(true);
  });

  it("carries the name alone when the role text is empty, so every Agent knows what it is called", () => {
    expect(assemble("base", context(), undefined, { template: "director", prompt: " " }, "阿甘").role).toBe(`## Agent Role\n\n${NAME_LINE}`);
    expect(assemble("base", context(), undefined, undefined, null).role).toBe(`## Agent Role\n\n${NO_NAME_LINE}`);
  });

  it("carries a name exactly as stored, quotes and all, inside one line", () => {
    const section = assemble("base", undefined, undefined, undefined, 'The "Kid"').role ?? "";

    expect(section).toBe('## Agent Role\n\nYour name in the user\'s Agent column is "The \\"Kid\\"".');
  });
});
