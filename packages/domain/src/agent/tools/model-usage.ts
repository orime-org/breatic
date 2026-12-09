// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Model usage tool — a generation model's usage notes, read before the agent
 * picks the model or writes its prompt (inner#2040).
 */
import { tool, type Tool } from "ai";
import { z } from "zod";

import { findCatalogEntry } from "@domain/model-catalog/model-catalog.js";
import { modelUsage, type ModelUsage } from "@domain/model-catalog/model-usage.js";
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
 * @param name - The model name.
 * @param usage - Its notes.
 * @returns The model's block of text.
 */
function render(name: string, usage: ModelUsage): string {
  const label = findCatalogEntry(name)?.display_name ?? name;
  const inputs = Object.entries(usage.inputs);
  const inputLines = inputs.length === 0
    ? ["  Takes no material; the prompt is all it reads."]
    : inputs.map(([slot, meaning]) => `  ${slot}: ${meaning}`);
  return [
    `## ${label} (${name})`,
    `Strengths: ${usage.strengths}`,
    `Limits: ${usage.limits}`,
    "Inputs:",
    ...inputLines,
    `Prompt: ${usage.prompt}`,
  ].join("\n");
}

export const modelUsageTool: Tool<z.infer<typeof inputSchema>, string> = tool({
  description:
    "Usage notes of generation models, taken from each maker's documentation: what a model does well, what it cannot do, " +
    "what each place it takes material is to it, and what its prompt can point at. " +
    "Before proposing a model or writing its prompt, read its usage here. " +
    "Choose between models by what their notes say they do and say why. " +
    "Something no model's notes say it can do, such as using one cell of a storyboard grid, is not asked of a model: " +
    "plan Canvas steps that get there, such as cropping the cell out first. " +
    `How a prompt names material, writes shot lines or camera commands is in ${LIST_GENERATION_MODELS}, not here.`,
  inputSchema,
  metadata: { runningLine: "chat.tool.readingModelUsage" },
  execute: async (
    { models }: z.infer<typeof inputSchema>,
    // Unused: builds text and returns, so there is nothing to abandon.
    // Declared so every tool has the same shape.
    _options: { abortSignal?: AbortSignal },
  ): Promise<string> => {
    const unknown = models.filter((name) => modelUsage(name) === undefined);
    if (unknown.length > 0) {
      throw new Error(
        `Not in the model catalog: ${unknown.join(", ")}. Model names are the ones ${LIST_GENERATION_MODELS} gives.`,
      );
    }
    return models.map((name) => render(name, modelUsage(name)!)).join("\n\n");
  },
});
