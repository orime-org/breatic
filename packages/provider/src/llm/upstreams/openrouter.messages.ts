// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** OpenRouter's Anthropic-compatible Messages endpoint, and its refusal forms, which its chat endpoint shares. */

import { charge } from "@provider/cost.js";
import { errorOf, messageOf, messagesTokens, type MessagesSpeaker, type Refusal } from "@provider/llm/upstreams/common.js";

/**
 * What OpenRouter's refusal means beyond its status.
 * @param status - The status.
 * @param body - The parsed body.
 * @returns The refusal, or undefined.
 */
export function openRouterRefusal(status: number, body: unknown): Refusal | undefined {
  // The missing model measured 2026-10-26; 402 and the 403 of a spent key, workspace or guardrail budget, which names
  // its `metadata.limit_source`, from OpenRouter's error docs (https://openrouter.ai/docs/api-reference/errors).
  if (status === 400 && messageOf(body).endsWith(" is not a valid model ID")) return "model_not_found";
  if (status === 403) return typeof metadataOf(body, "limit_source") === "string" ? "insufficient_balance" : undefined;
  // A 402 naming `metadata.provider_name` is that provider's, behind OpenRouter: measured 2026-11-29, OpenAI out of
  // its own credits while the OpenRouter account had them (inner#2160).
  if (status === 402) return typeof metadataOf(body, "provider_name") === "string" ? "provider_unavailable" : "insufficient_balance";
  return undefined;
}

/**
 * One field of the `error.metadata` of a parsed OpenRouter error body.
 * @param body - The parsed body.
 * @param field - The field.
 * @returns Its value, when the body names one.
 */
export function metadataOf(body: unknown, field: "limit_source" | "provider_name" | "raw"): unknown {
  const metadata = errorOf(body).metadata;
  return typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)[field] : undefined;
}

export const openRouterMessages: MessagesSpeaker = {
  url: (baseUrl) => `${baseUrl}/messages`,
  auth: (key) => ({ authorization: `Bearer ${key}` }),
  rewrite(body) {
    // DeepSeek's thinking without a budget, which OpenRouter takes as adaptive.
    const thinking = body["thinking"];
    if (typeof thinking === "object" && thinking !== null && (thinking as Record<string, unknown>)["type"] === "enabled" && (thinking as Record<string, unknown>)["budget_tokens"] === undefined) {
      body["thinking"] = { type: "adaptive" };
    }
  },
  refusal: openRouterRefusal,
  cost(call) {
    const reported = call.usage?.["cost"];
    if (call.usage !== undefined && typeof reported === "number" && Number.isFinite(reported) && reported >= 0) {
      const { written: _written, ...tokens } = messagesTokens(call.usage);
      return charge.known(reported, "reported", tokens);
    }
    // Its message id is the generation its cost is looked up by.
    if (call.messageId?.startsWith("gen-") === true) return charge.pending({ upstream: call.upstream, generationId: call.messageId });
    return charge.missing(`${call.upstream} reported no cost and no generation for the call`);
  },
};
