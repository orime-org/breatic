// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one place an agent's three things are decided: model, instructions,
 * tools.
 *
 * The chat turn is its one caller. It runs inside a request, and the tool set
 * is built per call: some tools hold state for one turn or bind what the turn
 * knows (`TOOL_MAP`).
 *
 * Execution, step ceilings and temperature stay with the caller, which makes
 * its own model call with this config.
 */
import type { Tool } from "ai";
import { getAgentConfig } from "@breatic/core";
import type { AgentRole, MemoryContext } from "@breatic/shared";
import { instructionsForAgentMemory, type Instructions } from "@domain/agent/instructions.js";
import { provider } from "@domain/provider/instance.js";
import type { AgentPicturePolicy } from "@domain/agent/project-agent-request.js";
import {
  BASELINE_TOOLS,
  CANVAS_TOOLS,
  buildToolSet,
  type ToolContext,
} from "@domain/agent/tools/index.js";

export { instructionsForAgentMemory } from "@domain/agent/instructions.js";

/** What a caller tells the factory about the run it is about to start. */
export interface AgentConfigRequest {
  /**
   * The base system prompt, already assembled by the caller.
   *
   * Passed in rather than built here because what belongs in it is an
   * application decision.
   */
  basePrompt: string;
  /** The turn's memory, when the caller has any. */
  memoryContext?: MemoryContext;
  /** The Project's instructions as stored, when it has any (#1400). */
  projectInstructions?: string;
  /** The role this conversation's Agent works in, when it has one (inner#2250). */
  role?: AgentRole;
  /** The Agent's name in the user's Agent column, null when it has none (inner#2322). */
  agentName?: string | null;
  /**
   * The model this turn is answered by, as the route resolved it from the
   * user's pick (#1363); `default_model` when the caller names none.
   */
  modelId?: string;
  /** What the turn knows that a tool needs when it is built. */
  toolContext?: ToolContext;
  /** Stop this turn's wait without cancelling the shared model-directory query. */
  signal?: AbortSignal;
}

/** The three things, resolved. */
export interface ResolvedAgentConfig {
  /**
   * The model identifier, not an instantiated provider.
   *
   * A string so two configs can be compared, and so the resolution stays in
   * one place.
   */
  modelId: string;
  /** The system prompt in its parts; the prepared call's `system` decides whether they go as separate blocks. */
  instructions: Instructions;
  /** Tools, ready for the AI SDK's `tools` option. */
  tools: Record<string, Tool>;
  /** Fixed native-picture capability shared by messages and tools for this turn. */
  seesPictures: boolean;
  /** Fixed request-projection policy, also included in the history prefix seed. */
  picturePolicy?: AgentPicturePolicy;
  /**
   * The main model's context window in tokens: the smallest among the
   * endpoints it may use (those of the backends it is held to, or all), or
   * `context_window_fallback_tokens` when the directory could not say.
   */
  contextWindow: number;
  /** Set when `contextWindow` is the configured fallback, so the caller can say so. */
  contextWindowFallback?: true;
}

/**
 * Resolve model, instructions and tools for one agent run.
 * @param request - What the caller knows about this run.
 * @returns The three things, decided in one place.
 * @throws {unknown} The turn's stop reason when capability resolution is cancelled.
 */
export async function buildAgentConfig(
  request: AgentConfigRequest,
): Promise<ResolvedAgentConfig> {
  const { basePrompt, memoryContext, projectInstructions, role, agentName, toolContext } = request;
  const config = getAgentConfig();
  const modelId = request.modelId ?? config.default_model;
  const { pictures: seesPictures, contextWindow: resolvedWindow } = await provider().llm.capabilities(
    modelId,
    {
      override: config.main_model_sees_pictures,
      timeoutMs: config.model_catalog_timeout_ms,
      ttlMs: config.model_catalog_ttl_ms,
      retryMs: config.model_catalog_retry_ms,
    },
    request.signal,
  );
  const picturePolicy: AgentPicturePolicy = {
    seesPictures,
    maxPictures: config.chat_pictures_max,
    maxBytes: config.chat_pictures_max_bytes,
    pictureTokensEstimate: config.picture_tokens_estimate,
  };
  const toolNames = [...BASELINE_TOOLS, ...CANVAS_TOOLS];
  return {
    modelId,
    instructions: instructionsForAgentMemory(basePrompt, memoryContext, projectInstructions, role, agentName),
    tools: buildToolSet(toolNames, { ...toolContext, mediaUrlAllowed: toolContext?.mediaUrlAllowed ?? (() => false), seesPictures }),
    seesPictures,
    picturePolicy,
    contextWindow: resolvedWindow ?? config.context_window_fallback_tokens,
    ...(resolvedWindow === undefined ? { contextWindowFallback: true as const } : {}),
  };
}
