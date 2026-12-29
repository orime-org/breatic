// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a charge says was done (inner#1680). Every charge's ledger rows store
 * one of the texts written here, and a Studio's ledger reads it back as a
 * {@link CreditActivity} its page has words for.
 */

import type { CreditActivity } from "@breatic/shared";

/** The texts that name one kind of work outright. Stored rows hold them, so none may be reworded. */
export const CHARGE_DESCRIPTIONS = {
  agentChat: "Agent chat",
  memory: "Memory consolidation",
  promptRewrite: "Task: prompt rewrite",
  videoMiniTool: "Video mini-tool",
  webAnimation: "timeline_web_animation",
} as const;

const TASK_PREFIX = "Task: ";
const TEXT_TOOL_PREFIX = "Text tool: ";

const FIXED_ACTIVITIES: ReadonlyMap<string, CreditActivity> = new Map([
  [CHARGE_DESCRIPTIONS.agentChat, "agent_chat"],
  [CHARGE_DESCRIPTIONS.memory, "memory"],
  [CHARGE_DESCRIPTIONS.promptRewrite, "prompt_rewrite"],
  [CHARGE_DESCRIPTIONS.videoMiniTool, "video_tool"],
  [CHARGE_DESCRIPTIONS.webAnimation, "motion"],
]);

const TASK_ACTIVITIES: ReadonlyMap<string, CreditActivity> = new Map([
  ["image", "image_generation"],
  ["video", "video_generation"],
  ["audio", "audio_generation"],
  ["tts", "audio_generation"],
  ["three_d", "three_d_generation"],
  ["understand", "understand"],
]);

const MINI_TOOL_ACTIVITIES: ReadonlyMap<string, CreditActivity> = new Map([
  ["image", "image_tool"],
  ["video", "video_tool"],
  ["audio", "audio_tool"],
]);

/**
 * The text a task's charge is written with.
 * @param taskType - The task's type.
 * @returns The text.
 */
export function taskChargeDescription(taskType: string): string {
  return `${TASK_PREFIX}${taskType}`;
}

/**
 * The text a text tool's charge is written with.
 * @param tool - The tool.
 * @returns The text.
 */
export function textToolChargeDescription(tool: string): string {
  return `${TEXT_TOOL_PREFIX}${tool}`;
}

/**
 * What a ledger row's text says was done.
 * @param description - The text the row was written with.
 * @param miniToolTaskType - The type of the task the row was charged for when that task was a mini-tool's: such a run
 *   is written with the same text as a generation.
 * @returns The activity, or null for a text none of these wrote.
 */
export function activityOf(description: string | null, miniToolTaskType?: string): CreditActivity | null {
  if (description === null) return null;
  const fixed = FIXED_ACTIVITIES.get(description);
  if (fixed !== undefined) return fixed;
  if (description.startsWith(TEXT_TOOL_PREFIX)) return "text_tool";
  if (!description.startsWith(TASK_PREFIX)) return null;
  const tool = miniToolTaskType === undefined ? undefined : MINI_TOOL_ACTIVITIES.get(miniToolTaskType);
  return tool ?? TASK_ACTIVITIES.get(description.slice(TASK_PREFIX.length)) ?? null;
}
