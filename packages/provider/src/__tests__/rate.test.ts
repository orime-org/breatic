// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { charge, costSchema, rate, type Cost } from "../cost.js";

// Raw amounts are powers of two, so a fee applied twice can never land on the value applied once.
const rawUsd = fc.integer({ min: -20, max: 4 }).map((exponent) => 2 ** exponent);
const fee = fc.constantFrom(0, 0.055, 0.08, 0.05);
const owner = fc.constantFrom("deployment" as const, "account" as const);

describe("rate: where an upstream's raw amount becomes a Cost", () => {
  it("multiplies a deployment-paid charge by one plus the fee, once, and keeps the raw amount beside it", () => {
    fc.assert(fc.property(rawUsd, fee, (usd, rateOfFee) => {
      const cost = rate(charge.known(usd, "reported"), { upstream: "openrouter", owner: "deployment", fee: rateOfFee });
      if (rateOfFee === 0) {
        expect(cost).toEqual({ state: "known", usd, source: "reported", upstream: "openrouter" });
      } else {
        expect(cost).toEqual({ state: "known", usd: usd * (1 + rateOfFee), source: "reported", upstream: "openrouter", upstreamUsd: usd });
      }
    }));
  });

  it("never multiplies what an account's own key paid", () => {
    fc.assert(fc.property(rawUsd, fee, (usd, rateOfFee) => {
      const cost = rate(charge.known(usd, "billing"), { upstream: "openrouter", owner: "account", fee: rateOfFee });
      expect(cost).toEqual({ state: "known", usd, source: "billing", upstream: "openrouter" });
    }));
  });

  it("carries the token buckets of a charge through", () => {
    const tokens = { input: 10, cachedInput: 2, output: 5, reasoning: 1 };
    expect(rate(charge.known(1, "price_table", tokens), { upstream: "deepseek", owner: "deployment", fee: 0 }))
      .toEqual({ state: "known", usd: 1, source: "price_table", tokens, upstream: "deepseek" });
  });

  it("passes a pending charge on as a pending cost under its lookup", () => {
    const lookup = { upstream: "openrouter", generationId: "gen-1" };
    expect(rate(charge.pending(lookup), { upstream: "openrouter", owner: "deployment", fee: 0.055 })).toEqual({ state: "pending", lookup });
  });

  it("names the upstream on a missing cost", () => {
    expect(rate(charge.missing("no usage"), { upstream: "wavespeed", owner: "deployment", fee: 0 }))
      .toEqual({ state: "missing", reason: "no usage", upstream: "wavespeed" });
  });

  it("produces costs that cross a process boundary as JSON unchanged", () => {
    fc.assert(fc.property(rawUsd, fee, owner, (usd, rateOfFee, who) => {
      const cost: Cost = rate(charge.known(usd, "reported"), { upstream: "openrouter", owner: who, fee: rateOfFee });
      expect(costSchema.parse(JSON.parse(JSON.stringify(cost)))).toEqual(cost);
    }));
  });

  it("refuses a Cost where a charge belongs, so a fee cannot be applied twice", () => {
    const once = rate(charge.known(1, "reported"), { upstream: "openrouter", owner: "deployment", fee: 0.055 });
    // @ts-expect-error a Cost is not an UpstreamCharge
    expect(() => rate(once, { upstream: "openrouter", owner: "deployment", fee: 0.055 })).toThrow();
  });
});
