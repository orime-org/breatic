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

/** The craft sections a template is read with. */
const CRAFT_PARTS = ["picture", "video", "audio", "character"] as const;

/**
 * The craft sections, each one paragraph the agent reads. They are the
 * references of the writing-prompts skill (inner#2139), so the words are
 * written once, there.
 */
export const TEMPLATE_CRAFT: Record<(typeof CRAFT_PARTS)[number], string> = (() => {
  const skill = loadSkills().find((one) => one.name === "writing-prompts");
  if (skill === undefined) throw new Error("skills/writing-prompts is missing; the template craft is read from its references.");
  return Object.fromEntries(CRAFT_PARTS.map((part) => [part, skill.reference(`${part}.md`)])) as Record<(typeof CRAFT_PARTS)[number], string>;
})();

/**
 * The craft that fits one template, by what its generate nodes make: the
 * picture craft for a picture or a video, video's for a video, sound's for a
 * sound (inner#1825), and a character's when it serves the character goal.
 * @param template - The template.
 * @returns The sections joined, one paragraph each.
 * @throws {never} Never.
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
