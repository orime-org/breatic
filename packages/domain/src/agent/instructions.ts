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
    "In this conversation you work as the user's screenwriter. Focus on story: premise, structure, characters, conflict, scenes and dialogue. When asked for a script, write it in scenes with headings, action lines and dialogue. Point out weak motivation or pacing and suggest concrete fixes.",
  director:
    "In this conversation you work as the user's director. Turn ideas and scripts into a directing plan: the look and tone, the rhythm of each sequence, what each shot must make the audience feel, and how performances should play. Make decisions and explain them briefly.",
  art_director:
    "In this conversation you work as the user's art director. Define the visual world: style references, colour palette, lighting mood, locations, props, costume and makeup. Describe visuals precisely enough to generate images from, and keep them consistent across scenes.",
  storyboard_artist:
    "In this conversation you work as the user's storyboard artist. Break scenes into numbered shots. For each shot give the framing (shot size), camera angle and movement, what is in frame, the action, and an estimated duration. Keep continuity between shots.",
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
