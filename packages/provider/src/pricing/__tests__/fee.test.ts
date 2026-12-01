// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { accountKeys } from "../../__tests__/keys-harness.js";
import { createProvider } from "../../provider.js";
import { estimateCost, orderByPrice, type EstimateInput } from "../estimate.js";

// The top-up fee our keys pay on an upstream's credits is part of what a run costs there: every estimate on our keys
// carries it, so the cheapest upstream is the one that is cheapest after it; an account's own key pays no fee of ours.

const input: EstimateInput = { params: {}, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] };

/**
 * A provider whose one model is bound to WaveSpeed and a fee-carrying upstream named for OpenRouter (an adapter-agnostic
 * stand-in: the fee is the upstream declaration's, whatever kind speaks to it), at flat prices.
 * @param prices - Each upstream's price, in millionths of a dollar: WaveSpeed's at weight 1, then OpenRouter's at weight 2.
 * @param fee - OpenRouter's top-up fee.
 * @returns The provider.
 */
function priced(prices: readonly [number, number], fee: number): ReturnType<typeof createProvider> {
  const names = ["wavespeed", "openrouter"] as const;
  return createProvider({
    config: {
      upstreams: {
        wavespeed: { kind: "wavespeed", base_url: "https://x.example", key_env: "WAVESPEED_API_KEY" },
        openrouter: { kind: "wavespeed", base_url: "https://y.example", key_env: "OPENROUTER_API_KEY", top_up_fee: fee },
      },
      media: {
        models: {
          m: {
            upstreams: names.map((upstream, i) => ({
              upstream,
              weight: i + 1,
              model_id: "m",
              pricing: { kind: "formula", base_price: prices[i]!, formula: "", discount_rate: 100 },
            })),
          },
        },
      },
    },
    keyOf: () => "k",
    llmMaxRetries: 0,
    cleanText: (t) => t,
  });
}

const ACCOUNT = accountKeys({ wavespeed: "acct-ws", openrouter: "acct-or" });

describe("the top-up fee in an estimate", () => {
  it("is named on our keys' availability only for the upstream that carries one, and never on an account's", () => {
    const p = priced([100_000, 100_000], 0.055);
    expect(p.availability("m").upstreams.map((u) => [u.upstream, u.fee])).toEqual([["wavespeed", undefined], ["openrouter", 0.055]]);
    expect(p.availability("m").upstreams[0]).not.toHaveProperty("fee");
    for (const u of p.availability("m", ACCOUNT).upstreams) expect(u).not.toHaveProperty("fee");
  });

  it("multiplies the upstream's estimate by one plus its fee on our keys, and leaves it as it is on an account's", async () => {
    const p = priced([100_000, 500_000], 0.5);
    const route = { mode: "upstream", upstream: "openrouter" } as const;
    expect(await estimateCost(p.pricingRules("m"), p.availability("m"), input, route)).toEqual({ usd: 0.75, bound: "exact", upstream: "openrouter" });
    expect(await estimateCost(p.pricingRules("m"), p.availability("m", ACCOUNT), input, route)).toEqual({ usd: 0.5, bound: "exact", upstream: "openrouter" });
    expect(await p.estimate("m", input, route)).toEqual({ usd: 0.75, bound: "exact", upstream: "openrouter" });
    expect(await p.estimate("m", input, route, ACCOUNT)).toEqual({ usd: 0.5, bound: "exact", upstream: "openrouter" });
  });

  it("lets OpenRouter, cheapest before the fee, lose to WaveSpeed after it on our keys, and win on an account's", async () => {
    // 0.1 on OpenRouter is 0.1055 after its 5.5% fee, above WaveSpeed's 0.104.
    const p = priced([104_000, 100_000], 0.055);
    const rules = p.pricingRules("m");
    const ours = await orderByPrice(rules, p.availability("m"), input);
    expect(ours.map((e) => e.upstream)).toEqual(["wavespeed", "openrouter"]);
    expect(ours[1]!.usd).toBeCloseTo(0.1055, 12);
    expect(await estimateCost(rules, p.availability("m"), input, { mode: "cheapest" })).toMatchObject({ upstream: "wavespeed", usd: 0.104 });
    const theirs = await orderByPrice(rules, p.availability("m", ACCOUNT), input);
    expect(theirs.map((e) => e.upstream)).toEqual(["openrouter", "wavespeed"]);
    expect(await estimateCost(rules, p.availability("m", ACCOUNT), input, { mode: "cheapest" })).toEqual({ upstream: "openrouter", usd: 0.1, bound: "exact" });
  });

  it("keeps equal prices after the fee in weight order", async () => {
    // 0.5 on OpenRouter is 0.75 after a 50% fee, WaveSpeed's own price; WaveSpeed has the smaller weight.
    const p = priced([750_000, 500_000], 0.5);
    const order = await orderByPrice(p.pricingRules("m"), p.availability("m"), input);
    expect(order.map((e) => [e.upstream, e.usd])).toEqual([["wavespeed", 0.75], ["openrouter", 0.75]]);
    expect(await estimateCost(p.pricingRules("m"), p.availability("m"), input, { mode: "default" })).toMatchObject({ upstream: "wavespeed" });
  });
});
