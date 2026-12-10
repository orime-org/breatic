// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Model usage tool — generation models' usage notes, for when the agent's
 * choice of a model or its prompt turns on what a model can do (inner#2040).
 */
import { tool, type Tool } from "ai";
import { z } from "zod";

import { fullModelEntry, type FullModelEntry } from "@domain/model-catalog/model-catalog.js";
import { LIST_GENERATION_MODELS } from "@domain/agent/tools/tool-names.js";

/** The most models one call reads; the agent compares a few candidates at a time. */
const MAX_MODELS = 4;

const inputSchema = z.object({
  models: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_MODELS)
    .describe(`Model names as ${LIST_GENERATION_MODELS} gives them, at most ${MAX_MODELS}.`),
});

/**
 * One model's notes as the agent reads them; the sources stay in the yaml for
 * whoever checks the notes.
 * @param entry - The model's catalog entry.
 * @returns The model's block of text.
 */
function render(entry: FullModelEntry): string {
  const { usage } = entry;
  const inputs = Object.entries(usage.inputs);
  return [
    `## ${entry.display_name ?? entry.name} (${entry.name})`,
    `Strengths: ${usage.strengths}`,
    `Limits: ${usage.limits}`,
    ...(inputs.length === 0 ? [] : ["Inputs:", ...inputs.map(([slot, meaning]) => `  ${slot}: ${meaning}`)]),
    `Prompt: ${usage.prompt}`,
  ].join("\n");
}

export const modelUsageTool: Tool<z.infer<typeof inputSchema>, string> = tool({
  description:
    "Usage notes of generation models, taken from each maker's documentation: what a model does well, what it cannot do, " +
    "what each place it takes material is to it, and what its prompt can point at. " +
    `A line of ${LIST_GENERATION_MODELS} only tells models apart; the notes say more, for when a choice or a prompt ` +
    "turns on what a model can or cannot do. " +
    `How a prompt names material, writes shot lines or camera commands is in ${LIST_GENERATION_MODELS}, not here.`,
  inputSchema,
  metadata: { runningLine: "chat.tool.readingModelUsage" },
  execute: async (
    { models }: z.infer<typeof inputSchema>,
    // Unused: builds text and returns, so there is nothing to abandon.
    // Declared so every tool has the same shape.
    _options: { abortSignal?: AbortSignal },
  ): Promise<string> => {
    const entries = models.map(fullModelEntry);
    const unknown = models.filter((_, index) => entries[index] === undefined);
    if (unknown.length > 0) {
      throw new Error(
        `Not in the model catalog: ${unknown.join(", ")}. Model names are the ones ${LIST_GENERATION_MODELS} gives.`,
      );
    }
    return entries.flatMap((entry) => (entry === undefined ? [] : [render(entry)])).join("\n\n");
  },
});
