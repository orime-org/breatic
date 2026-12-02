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
 */
export function makeGetSkill(skills: readonly Skill[] = loadSkills()): Tool<{ name: string; file?: string | undefined }, string> {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  return tool({
    description:
      "Read a skill: the way a kind of work is done here. A flow gives a whole piece's recommended stages, the templates " +
      "each stage uses and where the user confirms before the next; a method gives the craft of one kind of step. Read the " +
      "one that fits before planning that work, and a reference it names when a stage calls for it. A flow's stage is " +
      "proposed from the template it names (propose_canvas_action's template), and takes of a stage are versions of that " +
      "template. " +
      `Skills: ${skills.map(indexLine).join(" | ")}`,
    inputSchema: z.object({
      name: z.string().describe("The skill's name, from the list in this description."),
      file: z.string().optional().describe("One of the skill's references, by the file name its text lists."),
    }),
    // The signal is unused: reads cached text and returns, so there is nothing to abandon.
    execute: async ({ name, file }, _options: { abortSignal?: AbortSignal }) => {
      const skill = byName.get(name);
      if (skill === undefined) throw new Error(`No skill "${name}". The skills are: ${[...byName.keys()].join(", ")}.`);
      if (file !== undefined) {
        if (!skill.references.includes(file)) {
          throw new Error(`Skill "${name}" has no reference "${file}". Its references are: ${skill.references.join(", ") || "none"}.`);
        }
        return skill.reference(file);
      }
      return skill.references.length === 0 ? skill.body : `${skill.body}\n\nReferences, read with file: ${skill.references.join(", ")}`;
    },
  });
}

/** The skill tool over the repository's skills, built on first use. */
let shared: ReturnType<typeof makeGetSkill> | undefined;

/**
 * The skill tool over the repository's skills.
 * @returns The tool.
 * @throws {Error} When a skill does not hold.
 */
export function getSkill(): ReturnType<typeof makeGetSkill> {
  shared ??= makeGetSkill();
  return shared;
}
