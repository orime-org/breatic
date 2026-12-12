// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How to write a template's prompts well (inner#1807), handed to the agent
 * with the template it reads. The craft is shared by every template of a kind,
 * so it is joined to a template by the node types it generates and the goal
 * it serves, rather than repeated in each template.
 */

import type { GenerationTemplate } from "@breatic/shared";

import { loadSkills } from "@domain/agent/skills/skill-loader.js";

/**
 * One craft section: a reference of the writing-prompts skill (inner#2139),
 * so the words are written once, there. Read on first use, so importing this
 * module touches no file.
 * @param part - The section.
 * @returns Its paragraph.
 * @throws {Error} When the writing-prompts skill or that reference is missing.
 */
function craftPart(part: "picture" | "video" | "audio" | "character"): string {
  const skill = loadSkills().find((one) => one.name === "writing-prompts");
  if (skill === undefined) throw new Error("skills/writing-prompts is missing; the template craft is read from its references.");
  const text = skill.references.get(`${part}.md`);
  if (text === undefined) throw new Error(`skills/writing-prompts/references/${part}.md is missing; the template craft is read from it.`);
  return text;
}

/** The craft sections, each one paragraph the agent reads. */
export const TEMPLATE_CRAFT = {
  get picture(): string {
    return craftPart("picture");
  },
  get video(): string {
    return craftPart("video");
  },
  get audio(): string {
    return craftPart("audio");
  },
  get character(): string {
    return craftPart("character");
  },
};

/**
 * The craft that fits one template, by what its generate nodes make: the
 * picture craft for a picture or a video, video's for a video, sound's for a
 * sound (inner#1825), and a character's when it serves the character goal.
 * @param template - The template.
 * @returns The sections joined, one paragraph each.
 * @throws {Error} When the writing-prompts skill or one of its references is missing.
 */
export function templateCraft(template: GenerationTemplate): string {
  const makes = new Set(template.nodes.flatMap((node) => (node.role === "generate" ? [node.type] : [])));
  return [
    ...(makes.has("image") || makes.has("video") ? [TEMPLATE_CRAFT.picture] : []),
    ...(makes.has("video") ? [TEMPLATE_CRAFT.video] : []),
    ...(makes.has("audio") ? [TEMPLATE_CRAFT.audio] : []),
    ...(template.goal === "character" ? [TEMPLATE_CRAFT.character] : []),
  ].join("\n\n");
}
