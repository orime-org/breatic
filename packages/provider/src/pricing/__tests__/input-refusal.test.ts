// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1521: a run no configured upstream on its route can take is refused with the limit it broke, so the application
 * can say which one before anything is held.
 */

import { describe, expect, it } from "vitest";
import { createProvider } from "../../provider.js";
import { parseProviderConfig } from "../../config/schema.js";
import { inputRefusal, inputRefusals, type EstimateInput } from "../estimate.js";

const pricing = { kind: "formula", base_price: 100, formula: '{"total_price": base_price}', discount_rate: 100 };

/**
 * A provider whose one model is on WaveSpeed (text up to 10 characters) and the reseller (up to 20), each with a stated limit,
 * and a vendor limit of 30.
 * @param configured - Which of WaveSpeed and the reseller have a key.
 * @returns The provider.
 */
function bound(configured: readonly [boolean, boolean] = [true, true]): ReturnType<typeof createProvider> {
  return createProvider({
    config: {
      upstreams: {
        wavespeed: { kind: "wavespeed", base_url: "https://w.example", key_env: "WAVESPEED_API_KEY" },
        reseller: { kind: "openrouter", base_url: "https://f.example", key_env: "RESELLER_API_KEY" },
      },
      media: {
        models: {
          m: {
            rejects: [{ when: "$length(prompt) > 30", reason: "vendor prompt maxLength 30", source: "https://vendor.example", limit: { field: "prompt", measure: "characters", max: 30 } }],
            upstreams: [
              {
                upstream: "wavespeed", weight: 1, model_id: "m", prompt_field: "text", pricing,
                rejects: [{ when: "$length(text) > 10", reason: "WaveSpeed text maxLength 10", limit: { field: "prompt", measure: "characters", max: 10 } }],
              },
              {
                upstream: "reseller", weight: 2, model_id: "m", api: "video", prompt_field: "prompt", pricing,
                rejects: [{ when: "$length(prompt) > 20", reason: "reseller prompt maxLength 20" }],
              },
            ],
          },
        },
      },
    },
    keyOf: (env) => ((env === "WAVESPEED_API_KEY" ? configured[0] : configured[1]) ? "k" : undefined),
    llmMaxRetries: 0,
    cleanText: (t) => t,
  });
}

/**
 * A run of this prompt.
 * @param prompt - The prompt.
 * @returns The input.
 */
const run = (prompt: string): EstimateInput => ({ params: {}, prompt, durations: {}, placeholders: [], durationsMissing: [] });

/**
 * What the route refuses a prompt for.
 * @param p - The provider.
 * @param prompt - The prompt.
 * @param route - The route.
 * @returns The refusal, or null.
 */
const refusal = (p: ReturnType<typeof createProvider>, prompt: string, route: Parameters<typeof inputRefusal>[3] = { mode: "default" }) =>
  inputRefusal(p.pricingRules("m"), p.availability("m"), run(prompt), route);

describe("inputRefusal", () => {
  it("refuses nothing while some configured upstream on the route takes the run", async () => {
    expect(await refusal(bound(), "x".repeat(15))).toBeNull();
    expect(await refusal(bound(), "x".repeat(5))).toBeNull();
  });

  it("gives the first upstream's refusal, with its limit, when none takes the run", async () => {
    expect(await refusal(bound(), "x".repeat(25))).toEqual({
      reason: "WaveSpeed text maxLength 10",
      limit: { field: "prompt", measure: "characters", max: 10 },
      size: 25,
    });
  });

  it("reads the model vendor's limit first, as routing does", async () => {
    expect(await refusal(bound(), "x".repeat(31))).toEqual({
      reason: "vendor prompt maxLength 30",
      limit: { field: "prompt", measure: "characters", max: 30 },
      size: 31,
    });
  });

  it("reads only the upstreams with a key, in weight order", async () => {
    expect(await refusal(bound([false, true]), "x".repeat(15))).toBeNull();
    expect(await refusal(bound([false, true]), "x".repeat(25))).toEqual({ reason: "reseller prompt maxLength 20" });
  });

  it("reads only the upstream a route names", async () => {
    expect(await refusal(bound(), "x".repeat(15), { mode: "upstream", upstream: "wavespeed" })).toMatchObject({ limit: { max: 10 } });
    expect(await refusal(bound(), "x".repeat(15), { mode: "upstream", upstream: "reseller" })).toBeNull();
  });

  it("reads every configured upstream on the cheapest route", async () => {
    expect(await refusal(bound(), "x".repeat(15), { mode: "cheapest" })).toBeNull();
    expect(await refusal(bound(), "x".repeat(25), { mode: "cheapest" })).toMatchObject({ limit: { max: 10 } });
  });

  it("refuses nothing when no upstream has a key, which servability answers instead", async () => {
    expect(await refusal(bound([false, false]), "x".repeat(25))).toBeNull();
  });

  it("passes over a configured upstream the model has no pricing on", async () => {
    const p = bound();
    const rules = { ...p.pricingRules("m"), upstreams: p.pricingRules("m").upstreams.filter((u) => (u as { upstream: string }).upstream === "reseller") };
    expect(await inputRefusal(rules, p.availability("m"), run("x".repeat(25)), { mode: "default" })).toEqual({ reason: "reseller prompt maxLength 20" });
  });

  it("is what the provider answers for a model", async () => {
    const p = bound();
    expect(await p.refusal("m", run("x".repeat(25)), { mode: "default" })).toMatchObject({ limit: { max: 10 } });
    expect(await p.refusal("m", run("x"), { mode: "default" })).toBeNull();
  });
});

describe("inputRefusals", () => {
  /**
   * Every refusal the route gives a run.
   * @param p - The provider.
   * @param input - The run.
   * @returns Each upstream's refusals, or null.
   */
  const refusals = (p: ReturnType<typeof createProvider>, input: EstimateInput) => inputRefusals(p.pricingRules("m"), p.availability("m"), input, { mode: "default" });

  it("refuses nothing while some configured upstream on the route takes the run", async () => {
    expect(await refusals(bound(), run("x".repeat(15)))).toBeNull();
    expect(await refusals(bound([false, false]), run("x".repeat(25)))).toBeNull();
  });

  it("gives every upstream in route order, each with every limit the run breaks there, the vendor's first", async () => {
    const vendor = { reason: "vendor prompt maxLength 30", limit: { field: "prompt", measure: "characters", max: 30 }, size: 31 };
    expect(await refusals(bound(), run("x".repeat(31)))).toEqual([
      { upstream: "wavespeed", refusals: [vendor, { reason: "WaveSpeed text maxLength 10", limit: { field: "prompt", measure: "characters", max: 10 }, size: 31 }] },
      { upstream: "reseller", refusals: [vendor, { reason: "reseller prompt maxLength 20" }] },
    ]);
  });

  it("lists every value an upstream does not take before the limits the run breaks, and is what inputRefusal reads first", async () => {
    const p = bound([true, false]);
    const [wavespeed] = p.pricingRules("m").upstreams as Array<Record<string, unknown>>;
    const rules = { ...p.pricingRules("m"), upstreams: [{ ...wavespeed, limits: { size: ["s"], tone: ["warm"] } }] } as ReturnType<typeof p.pricingRules>;
    const input = { ...run("x".repeat(15)), params: { size: "l", tone: "cold" } };
    expect(await inputRefusals(rules, p.availability("m"), input, { mode: "default" })).toEqual([{
      upstream: "wavespeed",
      refusals: [{ param: "size", value: "l" }, { param: "tone", value: "cold" }, { reason: "WaveSpeed text maxLength 10", limit: { field: "prompt", measure: "characters", max: 10 }, size: 15 }],
    }]);
    expect(await inputRefusal(rules, p.availability("m"), input, { mode: "default" })).toEqual({ param: "size", value: "l" });
  });

  it("is what the provider answers for a model", async () => {
    const p = bound();
    expect(await p.refusals("m", run("x".repeat(25)), { mode: "default" })).toEqual(await refusals(p, run("x".repeat(25))));
    expect(await p.refusals("m", run("x"), { mode: "default" })).toBeNull();
  });
});

describe("a reject's limit", () => {
  const config = (limit: unknown) => ({
    upstreams: { wavespeed: { kind: "wavespeed", base_url: "https://w.example", key_env: "WAVESPEED_API_KEY" } },
    media: { models: { m: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "m", pricing, rejects: [{ when: "true", reason: "r", limit }] }] } } },
  });

  it("takes a count of characters or lines, at most or at least, of a field, whole or per line or item", () => {
    for (const limit of [
      { field: "prompt", measure: "characters", max: 1 },
      { field: "prompt", measure: "characters", min: 3 },
      { field: "prompt", measure: "characters", max: 8000, per: "line" },
      { field: "prompt", measure: "lines", max: 100 },
      { field: "multi_prompt", measure: "characters", max: 512, per: "item" },
    ]) {
      expect(() => parseProviderConfig(config(limit) as never)).not.toThrow();
    }
  });

  it("refuses a limit with neither or both bounds, an unknown measure or an unknown key", () => {
    for (const limit of [
      { field: "prompt", measure: "characters" },
      { field: "prompt", measure: "characters", max: 1, min: 1 },
      { field: "prompt", measure: "words", max: 1 },
      { field: "prompt", measure: "characters", max: 1, unit: "x" },
    ]) {
      expect(() => parseProviderConfig(config(limit) as never)).toThrow();
    }
  });
});
