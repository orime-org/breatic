// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Google's Gemini API, Gemini's official upstream. */

import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { aiSdkFetch } from "@provider/http/request.js";
import { asWritten, cachesOnItsOwn, errorOf, type Vendor, type VendorOptions } from "@provider/llm/upstreams/common.js";

/**
 * How Gemini is told a named thinking level.
 * @param level - The level.
 * @returns The option.
 */
const atLevel = (level: "low" | "medium" | "high"): VendorOptions => ({ thinkingConfig: { thinkingLevel: level, includeThoughts: true } });

export const google: Vendor = {
  sdkName: "google",
  build: (decl, apiKey) => createGoogleGenerativeAI({ baseURL: decl.base_url, apiKey, fetch: aiSdkFetch }),
  vendorId: asWritten,
  gateway: false,
  reasoning: {
    // From Gemini 3 on a named level takes the place of a budget (Google's Gemini 3.8 migration guide: replace
    // thinking_budget with thinking_level); sending both is an error. Gemini 2.5 takes only a budget.
    on: (modelId) => (modelId.includes("gemini-2.5") ? { thinkingConfig: { thinkingBudget: -1, includeThoughts: true } } : atLevel("high")),
    off: { thinkingConfig: { thinkingBudget: 0 } },
    at: atLevel,
  },
  cache: cachesOnItsOwn,
  // Gemini 4 writes 65,536 tokens a request (Google's long-decode page) and ends a longer reply with this.
  requestLimitReason: "CONTINUATION",
  // Measured 2026-10-27; the free tier never answered with a balance refusal.
  refusal: (status, body) => (status === 404 && errorOf(body).status === "NOT_FOUND" ? "model_not_found" : undefined),
};
