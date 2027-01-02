// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** OpenAI's API, its models' official upstream. */

import { createOpenAI } from "@ai-sdk/openai";
import { aiSdkFetch } from "@provider/http/request.js";
import { asWritten, cachesOnItsOwn, errorOf, type Vendor } from "@provider/llm/upstreams/common.js";

export const openai: Vendor = {
  sdkName: "openai",
  build: (decl, apiKey) => createOpenAI({ baseURL: decl.base_url, apiKey, fetch: aiSdkFetch }),
  vendorId: asWritten,
  gateway: false,
  // Stored, a response is replayed by its id and OpenAI drops it after 30 days, or at once under Zero Data Retention.
  // Unstored, the AI SDK replays each earlier item whole, its reasoning encrypted.
  reasoning: { on: () => ({ reasoningEffort: "high", store: false }), off: { reasoningEffort: "none", store: false } },
  cache: cachesOnItsOwn,
  // Measured 2026-10-27.
  refusal: (status, body) => {
    if (status === 404 && errorOf(body).code === "model_not_found") return "model_not_found";
    return status === 429 && errorOf(body).type === "insufficient_quota" ? "insufficient_balance" : undefined;
  },
};
