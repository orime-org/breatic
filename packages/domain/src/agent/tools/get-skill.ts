// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Read one skill (inner#2139). The description indexes every skill in one
 * line, the way the proposal tool indexes templates; the full text, or one of
 * its references, is read only when the agent means to follow it.
 */
import { tool, type Tool } from "ai";
import { z } from "zod";

import { loadSkills, type Skill } from "@domain/agent/skills/skill-loader.js";

/**
 * One skill's line in the index.
 * @param skill - The skill.
 * @returns Its line.
 * @throws {never} Never.
 */
function indexLine(skill: Skill): string {
  return (
    `${skill.name} (${skill.kind}): ${skill.description} ` +
    `The user asks for it with words like: ${skill.asks.join("; ")}.` +
    (skill.offerWhen.length === 0 ? "" : ` It also fits when: ${skill.offerWhen.join("; ")}.`)
  );
}

/**
 * The skill tool over a set of skills.
 * @param skills - The skills it reads.
 * @returns The tool.
 * @throws {Error} When, left to read the repository's skills, a skill does not hold.
 */
export function makeGetSkill(skills: readonly Skill[] = loadSkills()): Tool<{ name: string; file?: string | undefined }, string> {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  return tool({
    description:
      "Read a skill: how a kind of work is usually done here, for reference. A flow describes how a whole piece of its " +
      "kind is usually made and why, what only the user knows, which templates fit each part and where the work tends " +
      "to go wrong; a method gives the craft of one kind of step. Read the one that fits before planning that work, and a " +
      "reference it names when the work calls for it. What it describes is weighed against what the user has, wants and " +
      "is in a hurry for; the order it gives is the usual one. A template it names is read with " +
      "get_generation_template before it is proposed, and a part made with a template is proposed from it " +
      "(propose_canvas_action's template). The working rules and the Project Instructions come first. " +
      `Skills: ${skills.map(indexLine).join(" | ")}`,
    metadata: { runningLine: "chat.tool.readingSkill" },
    inputSchema: z.object({
      name: z.string().describe("The skill's name, from the list in this description."),
      file: z.string().optional().describe("One of the skill's references, by the file name its text lists."),
    }),
    // The signal is unused: reads cached text and returns, so there is nothing to abandon.
    execute: async ({ name, file }, _options: { abortSignal?: AbortSignal }) => {
      const skill = byName.get(name);
      if (skill === undefined) throw new Error(`No skill "${name}". The skills are: ${[...byName.keys()].join(", ")}.`);
      if (file !== undefined) {
        const text = skill.references.get(file);
        if (text === undefined) {
          throw new Error(`Skill "${name}" has no reference "${file}". Its references are: ${[...skill.references.keys()].join(", ") || "none"}.`);
        }
        return text;
      }
      const files = [...skill.references.keys()];
      return files.length === 0 ? skill.body : `${skill.body}\n\nReferences, read with file: ${files.join(", ")}`;
    },
  });
}
