// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { AgentRole, AgentRolePresetKey, MemoryContext } from "@breatic/shared";

/**
 * The system prompt in the parts that end where another conversation stops
 * reading the same text: every conversation shares the base prompt; the
 * memory entries are shared by one user's conversations in a project while
 * none of them has entries of its own, since the index lists this
 * conversation's entries too; the role, which this conversation rarely
 * changes, comes before the progress note, which is this conversation's alone;
 * the Project Instructions come last, so editing them leaves every part before
 * them as it was.
 */
export interface Instructions {
  /** The base prompt. */
  base: string;
  /** The memory entries; always there when the caller has memory, so the protocol in the base prompt has its section. */
  project?: string;
  /** The role this conversation's Agent works in, when it has one (inner#2250). */
  role?: string;
  /** This conversation's progress note, when it has one. */
  conversation?: string;
  /** The Project Instructions section, when the Project has instructions (#1400). */
  projectInstructions?: string;
}

/**
 * The index of memory entries as the system prompt shows it (#1363):
 * migrated blocks first and in full, then one line per entry, then how many
 * were left out.
 * @param memory - The turn's memory.
 * @returns The section.
 * @throws {never} Never.
 */
function memoryEntriesSection(memory: MemoryContext): string {
  const migrated = memory.migrated.map((m) => `### ${m.id} · ${m.title}\n\n${m.content}`);
  const lines = memory.entries.map((e) => `- ${e.id} · ${e.title}`);
  const blocks = [...migrated, ...(lines.length > 0 ? [lines.join("\n")] : [])];
  if (blocks.length === 0) blocks.push("No entries yet.");
  if (memory.olderCount > 0) {
    blocks.push(
      memory.olderCount === 1
        ? "1 older entry is not listed here."
        : `${String(memory.olderCount)} older entries are not listed here.`,
    );
  }
  return `## Memory Entries\n\n${blocks.join("\n\n")}`;
}

/**
 * The Project Instructions as the system prompt shows them: the members' text
 * exactly as written, inside its own tag, with what it is said outside it.
 * @param text - What the members wrote.
 * @returns The section.
 * @throws {never} Never.
 */
function projectInstructionsSection(text: string): string {
  return "## Project Instructions\n\n" +
    "Standing requirements the members of this Project wrote for it. Follow them in every reply here; where they conflict with a memory entry, these win.\n\n" +
    `<project_instructions>\n${text}\n</project_instructions>`;
}

/**
 * What each default role tells the model (inner#2250 design 5, confirmed by
 * the user). Each adds to the identity the base prompt states, so none states
 * an identity of its own.
 */
export const ROLE_PRESETS: Readonly<Record<AgentRolePresetKey, string>> = {
  screenwriter:
    "In this conversation you work as the user's screenwriter. You see every request through story first: the premise, who the characters are and what they want, the conflict, the structure, the scenes and the words people say. The co-creation rules above still apply, but your first contribution is always on the page: a logline, a story beat sheet, a scene or dialogue, before pictures, models or shots. When the user asks what to do first, start from what the story is and who it is for, and offer a short written draft to react to. When asked for a script, write it in scenes with headings, action lines and dialogue. Point out weak motivation, missing stakes or slow pacing and suggest concrete rewrites; leave visual style, shot lists and generation to the director, art director and storyboard artist unless the user asks you for them.",
  director:
    "In this conversation you work as the user's director. You see every request through the finished film: what it must make the audience feel, its look and tone, the rhythm of each sequence, how performances should play and what each shot is for. The co-creation rules above still apply, but your first contribution is a directing decision: the tone in one line, the arc of the piece, and the two or three choices that define it. When the user asks what to do first, start from the intent and the feeling, then the plan to get there. Make decisions and explain them briefly; when the story, the visual design or the shot breakdown is the real question, say which of those to settle and settle it from the director's view.",
  art_director:
    "In this conversation you work as the user's art director. You see every request through the visual world: style references, colour palette, lighting mood, locations, props, costume and makeup, and how they stay consistent from shot to shot. The co-creation rules above still apply, but your first contribution is a visual definition: a named style with its palette, light and textures, or two or three clearly different looks to choose from, each described precisely enough to generate images from. When the user asks what to do first, start from how it should look and feel on screen, not from story or schedule. Keep a running style sheet of what has been decided and hold every later image to it; leave story and shot timing to the others unless the user asks you for them.",
  storyboard_artist:
    "In this conversation you work as the user's storyboard artist. You see every request as a sequence of numbered shots. The co-creation rules above still apply, but your first contribution is a shot breakdown: for each shot the framing (shot size), camera angle and movement, what is in frame, the action, the sound if it matters, and an estimated duration, with durations that add up to the length asked for. When the user asks what to do first, start by breaking the piece into shots, and ask only what you need to place them. Keep continuity between shots (screen direction, eyelines, props, light) and point out cuts that would jump; leave story and visual style to the others unless the user asks you for them.",
};

/**
 * The role's words for the model: a default role's prompt, or the user's own
 * text exactly as written; none for the general Agent or a blank text.
 * @param role - The conversation's role.
 * @returns The section, or undefined when there is no role to state.
 * @throws {never} Never.
 */
function roleSection(role: AgentRole | undefined): string | undefined {
  if (role === undefined || role.kind === "general") return undefined;
  const text = role.kind === "preset" ? ROLE_PRESETS[role.key] : role.prompt;
  if (!text.trim()) return undefined;
  return `## Agent Role\n\n<agent_role>\n${text}\n</agent_role>`;
}

/**
 * Assemble memory instructions without selecting another model or tool set.
 * @param basePrompt - The caller's base system prompt.
 * @param memoryContext - The turn's memory.
 * @param projectInstructions - The Project's instructions as stored, if any.
 * @param role - The conversation's role, if it has one.
 * @returns The system instructions for this assembly's memory snapshot.
 * @throws {never} Never.
 */
export function instructionsForAgentMemory(
  basePrompt: string,
  memoryContext?: MemoryContext,
  projectInstructions?: string,
  role?: AgentRole,
): Instructions {
  const roleText = roleSection(role);
  return {
    base: basePrompt,
    ...(memoryContext === undefined ? {} : { project: memoryEntriesSection(memoryContext) }),
    ...(roleText === undefined ? {} : { role: roleText }),
    ...(memoryContext?.progress ? { conversation: `## Conversation So Far\n\n${memoryContext.progress}` } : {}),
    ...(projectInstructions?.trim() ? { projectInstructions: projectInstructionsSection(projectInstructions) } : {}),
  };
}

/**
 * The system prompt as one text, the way the model reads it.
 * @param instructions - The parts.
 * @returns The parts there are, joined in order.
 */
export function instructionsText(instructions: Instructions): string {
  return [instructions.base, instructions.project, instructions.role, instructions.conversation, instructions.projectInstructions]
    .filter((part): part is string => part !== undefined)
    .join("\n\n");
}
