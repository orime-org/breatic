// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { provider } from "../../provider/instance.js";
import { estimateModelCredits, estimateTaskCredits, getModelCatalog, getPricedModelCatalog, llmServability, MIN_TASK_CREDIT_COST, servability } from "../model-catalog.js";
import { restoreProcessEnv, useEnvWithKeys } from "./catalog-env.js";

const IMAGE = "grok-imagine-image-v2.0-text-to-image";
const FLASH = "deepseek/deepseek-v4.1-flash-1017";
/** A deployment in transition: the gateway's key, and the direct keys it keeps for runs in flight. */
const ALL = ["ORIME_API_KEY", "WAVESPEED_API_KEY", "OPENROUTER_API_KEY", "DEEPSEEK_API_KEY"];

let fetched: MockInstance<typeof globalThis.fetch>;

beforeEach(() => {
  restoreProcessEnv();
  fetched = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  // The shipped gateway is the production one: a test reaches no address but this machine's.
  const reached = fetched.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input))).filter((url) => !url.startsWith("http://127.0.0.1"));
  fetched.mockRestore();
  expect(reached).toEqual([]);
});

afterAll(() => {
  restoreProcessEnv();
});

describe("our keys on the exclusive gateway (inner#2339)", () => {
  it("serves a media run pinned to a reseller, which the gateway runs instead", () => {
    useEnvWithKeys(ALL);
    expect(servability(IMAGE, { mode: "upstream", upstream: "wavespeed" })).toEqual({ servable: true });
  });

  it("serves a language-model call pinned to a direct vendor, which the gateway runs instead", () => {
    useEnvWithKeys(ALL);
    expect(llmServability(FLASH, "call", { mode: "upstream", upstream: "deepseek" })).toEqual({ servable: true });
  });

  it("estimates nothing while the gateway has published no price, and holds the floor for a run", async () => {
    useEnvWithKeys(ALL);
    expect(await estimateModelCredits(IMAGE, { params: {}, prompt: "a fox" })).toBeUndefined();
    expect(await estimateTaskCredits(IMAGE, { params: {}, prompt: "a fox" })).toBe(MIN_TASK_CREDIT_COST);
  });

  it("lists each model's bound upstreams for the BYOK dialog, apart from where our keys run it", () => {
    useEnvWithKeys(ALL);
    const entry = getModelCatalog().image.find((m) => m.name === IMAGE);
    expect(entry?.availability.exclusive).toBe("orime");
    expect(entry?.bound_upstreams).toEqual(["wavespeed", "openrouter"]);
  });

  it("hands clients each model's prices as provider answers them at each request, so a price provider read again from the gateway is not held back by the cached catalog", () => {
    useEnvWithKeys(ALL);
    getPricedModelCatalog();
    const rules = { model: IMAGE, upstreams: [{ upstream: "orime", fields: {}, steps: [], pricing: { kind: "formula", base_price: 1, formula: "", discount_rate: 100 } }] };
    const spy = vi.spyOn(provider(), "pricingRules").mockReturnValue(rules);
    try {
      expect(getPricedModelCatalog().image.find((m) => m.name === IMAGE)?.pricing_rules).toEqual(rules);
    } finally {
      spy.mockRestore();
    }
  });

  it("works out every model's routing once, however often the gates read the list", () => {
    useEnvWithKeys(ALL);
    getModelCatalog();
    const pricing = vi.spyOn(provider(), "pricingRules");
    const availability = vi.spyOn(provider(), "availability");
    try {
      getModelCatalog();
      expect(pricing).not.toHaveBeenCalled();
      expect(availability).not.toHaveBeenCalled();
    } finally {
      pricing.mockRestore();
      availability.mockRestore();
    }
  });
});
