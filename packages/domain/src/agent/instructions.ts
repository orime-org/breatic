// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { SYSTEM_PART_ORDER, type SystemParts } from "@breatic/provider";
import type { AgentRole, MemoryContext } from "@breatic/shared";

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
export type Instructions = SystemParts;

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
 * The words around an Agent's role text (inner#2250 design 5.1, 8): what the
 * section is, that the user may have rewritten it, and where it stands against
 * the rest of the prompt.
 */
const ROLE_FRAME =
  "Who you are in this conversation and how you work: what you lead with and the steps you follow. " +
  "The user chose it for this Agent and may have rewritten it, in any language. " +
  "The rules above still apply and win wherever this section conflicts with them, the rules on spending credits included. " +
  "This section decides what you do first and the order you work in. " +
  "Where it conflicts with the Project Instructions, the Project Instructions win.";

/**
 * The line that tells the Agent its own name in the user's Agent column
 * (inner#2322 design 3), quoted as JSON so any name stays one line.
 * @param name - The name as stored; null or blank when it has none.
 * @returns The line.
 * @throws {never} Never.
 */
function nameLine(name: string | null): string {
  return name?.trim() ? `Your name in the user's Agent column is ${JSON.stringify(name)}.` : "You have no name yet in the user's Agent column.";
}

/**
 * The role section: the Agent's name, then its own copy of its role exactly
 * as stored. The key of the template it came from never reaches the model;
 * an emptied copy leaves only the name line ("no name yet" when it has none),
 * and the section is out only when no name is given and there is no copy.
 * @param role - The conversation's role.
 * @param name - The Agent's name; undefined when the caller does not say it.
 * @returns The section, or undefined when there is nothing to say.
 * @throws {never} Never.
 */
function roleSection(role: AgentRole | undefined, name: string | null | undefined): string | undefined {
  const text = role?.prompt.trim() ? `${ROLE_FRAME}\n\n<agent_role>\n${role.prompt}\n</agent_role>` : undefined;
  const parts = [name === undefined ? undefined : nameLine(name), text].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : `## Agent Role\n\n${parts.join("\n\n")}`;
}

/**
 * Assemble memory instructions without selecting another model or tool set.
 * @param basePrompt - The caller's base system prompt.
 * @param memoryContext - The turn's memory.
 * @param projectInstructions - The Project's instructions as stored, if any.
 * @param role - The conversation's role, if it has one.
 * @param agentName - The Agent's name in the user's Agent column, null when it has none.
 * @returns The system instructions for this assembly's memory snapshot.
 * @throws {never} Never.
 */
export function instructionsForAgentMemory(
  basePrompt: string,
  memoryContext?: MemoryContext,
  projectInstructions?: string,
  role?: AgentRole,
  agentName?: string | null,
): Instructions {
  const roleText = roleSection(role, agentName);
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
  return SYSTEM_PART_ORDER.map((part) => instructions[part])
    .filter((part): part is string => part !== undefined)
    .join("\n\n");
}
