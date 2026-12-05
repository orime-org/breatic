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
      "Read a skill: the way a kind of work is done here. A flow gives a whole piece's recommended stages, the templates " +
      "each stage uses and where the user confirms before the next; a method gives the craft of one kind of step. Read the " +
      "one that fits before planning that work, and a reference it names when a stage calls for it. Before a flow's " +
      "first stage is proposed, its route is laid out whole: the stages the user asks for and the earlier stages they are " +
      "built on, no others, a result the user has brought needing none of the stages it is built on; each stage " +
      "on it has its template picked for what the user has and wants and read with get_generation_template. An earlier stage then plans to what the later templates take (their " +
      "inputs, their parts and lengths) and does not make what they draw themselves, and what they need from the user is " +
      "known from the start. A stage made with a template is proposed from it (propose_canvas_action's template), and " +
      "what the user confirmed goes in as its input or into its pool. A stage is done when every piece planned for it " +
      "(each scene, video, shot or picture) has a result, and the work goes on from the first piece on the route still " +
      "missing. A skill's stages are a recommendation: the " +
      "working rules and the Project Instructions come first, and what the user has and asks for decides where to start. " +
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
