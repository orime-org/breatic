// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { accountKeys } from "../../__tests__/keys-harness.js";
import { createProvider, type Provider } from "../../provider.js";
import { estimateCost, type EstimateInput, type PricingRules } from "../estimate.js";

const pricing = (base: number): Record<string, unknown> => ({ kind: "formula", base_price: base, formula: '{"total_price": base_price}', discount_rate: 100 });

/**
 * A provider with the exclusive gateway and two resellers, each with input limits of its own beyond the vendor's.
 * @param keys - The deployment's keys.
 * @returns The provider.
 */
function provider(keys: Record<string, string> = { ORIME_API_KEY: "og", WAVESPEED_API_KEY: "k", RESELLER_API_KEY: "k" }): Provider {
  return createProvider({
    config: {
      upstreams: {
        // A loopback port nothing answers: the gateway publishes no price here.
        orime: { kind: "orime", base_url: "http://127.0.0.1:9/v1", key_env: "ORIME_API_KEY", exclusive: true },
        wavespeed: { kind: "wavespeed", base_url: "https://w.example", key_env: "WAVESPEED_API_KEY" },
        reseller: { kind: "openrouter", base_url: "https://f.example", key_env: "RESELLER_API_KEY" },
      },
      media: {
        models: {
          plain: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "plain", prompt_field: "text", pricing: pricing(100_000) }] },
          m: {
            rejects: [{ when: "$length(prompt) > 30", reason: "vendor prompt maxLength 30", source: "https://vendor.example" }],
            upstreams: [
              { upstream: "wavespeed", weight: 1, model_id: "m", prompt_field: "text", pricing: pricing(100_000), rejects: [{ when: "$length(text) > 10", reason: "WaveSpeed text maxLength 10" }] },
              { upstream: "reseller", weight: 2, model_id: "m", api: "video", prompt_field: "prompt", pricing: pricing(200_000), rejects: [{ when: "$length(prompt) > 20", reason: "reseller prompt maxLength 20" }] },
            ],
          },
        },
      },
    },
    keyOf: (name) => keys[name],
    llmMaxRetries: 0,
    cleanText: (t) => t,
  });
}

const run = (prompt: string): EstimateInput => ({ params: {}, prompt, durations: {}, placeholders: [], durationsMissing: [] });
const PINNED = { mode: "upstream", upstream: "wavespeed" } as const;

describe("estimates and refusals on the exclusive gateway (inner#2339)", () => {
  it("says a model runs on the gateway alone, marked exclusive, on the deployment's keys that hold its key", () => {
    expect(provider().availability("m")).toEqual({ upstreams: [{ upstream: "orime", weight: 0, configured: true, envVar: "ORIME_API_KEY" }], exclusive: "orime" });
  });

  it("says as before what a deployment without the gateway's key, or an account's own keys, can run", () => {
    const direct = provider({ WAVESPEED_API_KEY: "k", RESELLER_API_KEY: "k" }).availability("m");
    expect(direct.exclusive).toBeUndefined();
    expect(direct.upstreams.map((u) => u.upstream)).toEqual(["wavespeed", "reseller"]);
    const own = provider().availability("m", accountKeys({ wavespeed: "user" }));
    expect(own.exclusive).toBeUndefined();
    expect(own.upstreams.map((u) => [u.upstream, u.configured])).toEqual([["wavespeed", true], ["reseller", false]]);
  });

  it("keeps each reseller's pricing for an account's own keys", () => {
    expect(provider().pricingRules("m").upstreams.map((u) => (u as { upstream: string }).upstream)).toEqual(["wavespeed", "reseller"]);
  });

  it("estimates nothing while the gateway has published no price for the model, pinned to a reseller or not", async () => {
    const p = provider();
    expect(await p.estimate("m", run("a fox"), { mode: "default" })).toBeNull();
    expect(await p.estimate("m", run("a fox"), PINNED)).toBeNull();
  });

  it("refuses a run only past the vendor's own limit: each reseller's limits are the gateway's to apply", async () => {
    const p = provider();
    expect(await p.refusal("m", run("a".repeat(25)), { mode: "default" })).toBeNull();
    expect(await p.refusal("m", run("a".repeat(25)), PINNED)).toBeNull();
    expect(await p.refusal("m", run("a".repeat(35)), { mode: "default" })).toMatchObject({ reason: "vendor prompt maxLength 30" });
    expect(await p.refusal("m", run("a".repeat(35)), PINNED)).toMatchObject({ reason: "vendor prompt maxLength 30" });
    expect(await p.refusal("m", run(""), { mode: "default" })).toBeNull();
    expect(await p.refusal("plain", run("a".repeat(500)), { mode: "default" })).toBeNull();
  });

  it("prices a run pinned to a reseller at the gateway's price once the gateway has one, as the browser does", async () => {
    const rules: PricingRules = {
      model: "m",
      upstreams: [
        { upstream: "wavespeed", fields: {}, pricing: pricing(100_000), steps: [] },
        { upstream: "orime", prompt_field: "prompt", fields: {}, pricing: pricing(40_000), steps: [] },
      ],
    };
    const availability = { upstreams: [{ upstream: "orime", weight: 0, configured: true, envVar: "ORIME_API_KEY" }], exclusive: "orime" };
    expect(await estimateCost(rules, availability, run("a fox"), PINNED)).toEqual({ usd: 0.04, bound: "exact", upstream: "orime" });
    expect(await estimateCost(rules, availability, run("a fox"), { mode: "default" })).toEqual({ usd: 0.04, bound: "exact", upstream: "orime" });
  });
});
