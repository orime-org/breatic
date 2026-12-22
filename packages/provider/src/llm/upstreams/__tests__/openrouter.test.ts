// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { deepseek } from "../deepseek.js";
import { google } from "../google.js";
import { openai } from "../openai.js";
import { openrouter } from "../openrouter.js";

/**
 * The context window an endpoint list answers.
 * @param endpoints - The endpoints as OpenRouter lists them.
 * @param only - The backends the model is held to.
 * @returns The window, or undefined.
 */
const windowOf = (endpoints: unknown, only?: readonly string[]): number | undefined => openrouter.catalog!.contextWindow.read({ data: { endpoints } }, only);

describe("OpenRouter's context window, from its endpoint list", () => {
  it("takes the smallest endpoint context length (H5)", () => {
    expect(windowOf([{ context_length: 1_048_576 }, { context_length: 1_000_000 }, { context_length: 1_040_000 }, { context_length: 1_048_575 }])).toBe(1_000_000);
  });

  it("ignores endpoints with no positive context length", () => {
    expect(windowOf([{ context_length: null }, {}, { context_length: 0 }, { context_length: -1 }, { context_length: 1_048_576 }, { context_length: 1_040_000 }])).toBe(1_040_000);
  });

  it("has no answer when no endpoint states a context length", () => {
    expect(windowOf([{ context_length: null }, {}, { context_length: 0 }])).toBeUndefined();
  });

  it("has no answer for an empty endpoint list, or an answer without one", () => {
    expect(windowOf([])).toBeUndefined();
    expect(openrouter.catalog!.contextWindow.read({ data: {} })).toBeUndefined();
    expect(openrouter.catalog!.contextWindow.read("<html>")).toBeUndefined();
  });

  it("reads only the backends a model is held to, by a tag that is the backend's name alone or before a slash", () => {
    const endpoints = [
      { tag: "perplexity", context_length: 262_144 }, { tag: "deepseek", context_length: 1_048_576 }, { tag: "deepseek/global", context_length: 1_040_000 },
      { tag: "deepseek-mirror", context_length: 1_000 }, { context_length: 2_000 }, null,
    ];
    expect(windowOf(endpoints, ["deepseek"])).toBe(1_040_000);
    expect(windowOf(endpoints, ["minimax"])).toBeUndefined();
  });

  it("asks for the model's own endpoint list", () => {
    expect(openrouter.catalog!.contextWindow.url({ kind: "openrouter", base_url: "https://or.test/api/v1", key_env: "K" }, "deepseek/deepseek-v4.1-flash-1214"))
      .toBe("https://or.test/api/v1/models/deepseek/deepseek-v4.1-flash-1214/endpoints");
  });
});

describe("the cache mark of an upstream that caches a repeated prefix on its own", () => {
  it.each([["deepseek", deepseek], ["google", google], ["openai", openai]] as const)("is nothing for %s", (_kind, vendor) => {
    expect(vendor.cache("x/y", "1h")).toEqual({});
  });
});
