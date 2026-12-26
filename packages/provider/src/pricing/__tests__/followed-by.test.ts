// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { assertBindsCatalog, parseProviderConfig, type ProviderConfigInput } from "../../config/schema.js";
import { createProvider, type Provider } from "../../provider.js";
import { estimateCost, parsePricingRules, type EstimateInput, type FollowedBy, type Route } from "../estimate.js";

const price = (formula: string): Record<string, unknown> => ({ kind: "formula", base_price: 0, formula: `{"total_price": ${formula}}`, discount_rate: 100 });

/** The first drawing is followed by a repair, at a size its own resolution decides. */
const FOLLOWED = { param: "images", model: "repair", params: { quality: "low" }, values: { resolution: { "1k": "1k", "2k": "2k" } } };

/**
 * A model a repair follows when a picture is given, on two upstreams: OpenRouter draws cheaper and repairs only at 1K.
 * @param followedBy - The model's `followed_by`.
 * @returns The raw configuration.
 */
function config(followedBy: FollowedBy = FOLLOWED): ProviderConfigInput {
  return {
    upstreams: {
      wavespeed: { kind: "wavespeed", base_url: "https://w.example", key_env: "WS_KEY" },
      openrouter: { kind: "openrouter", base_url: "https://o.example", key_env: "OR_KEY", top_up_fee: 0.5 },
    },
    media: {
      models: {
        draw: {
          followed_by: followedBy,
          upstreams: [
            { upstream: "wavespeed", weight: 1, model_id: "draw", prompt_field: "prompt", params: { resolution: { field: "resolution" }, images: { field: "images" } }, pricing: price('resolution = "2k" ? 40000 : 30000') },
            { upstream: "openrouter", weight: 2, model_id: "draw", api: "image", prompt_field: "prompt", params: { resolution: { field: "resolution" }, images: { field: "input_references" } }, pricing: price("1000") },
          ],
        },
        repair: {
          upstreams: [
            { upstream: "wavespeed", weight: 1, model_id: "repair", prompt_field: "prompt", params: { resolution: { field: "resolution" }, images: { field: "images" }, quality: { field: "quality" } }, pricing: price('(resolution = "2k" ? 70000 : 50000) + (quality = "low" ? 0 : 900000) + ($count(images) - 1) * 900000') },
            { upstream: "openrouter", weight: 2, model_id: "repair", api: "image", prompt_field: "prompt", params: { images: { field: "input_references" }, quality: { field: "quality" } }, drops: { resolution: { values: ["1k"], equivalent: "it draws at 1K" } }, pricing: price("3000") },
          ],
        },
      },
    },
  };
}

/**
 * A provider over the two upstreams.
 * @param keys - The deployment's keys.
 * @returns The provider.
 */
const provider = (keys: Record<string, string> = { WS_KEY: "k", OR_KEY: "k" }): Provider => createProvider({ config: config(), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });

const run = (resolution: string, images: string[] | undefined): EstimateInput =>
  ({ params: { resolution, ...(images === undefined ? {} : { images }) }, prompt: "a room", durations: {}, placeholders: [], durationsMissing: [] });
const PICTURE = ["https://a.example/room.png"];
const DEFAULT: Route = { mode: "default" };

describe("a model another model's call follows (inner#1696)", () => {
  it("names the call that follows a filled run, with the params it is given, and none on an empty one", () => {
    const p = provider();
    expect(p.followedRun("draw", run("2k", PICTURE).params)).toEqual({ model: "repair", params: { quality: "low", resolution: "2k", images: PICTURE } });
    // A setting the run leaves out is left out of the second call too, which then runs at that model's own default.
    expect(p.followedRun("draw", { images: PICTURE })).toEqual({ model: "repair", params: { quality: "low", images: PICTURE } });
    expect(p.followedRun("draw", run("2k", undefined).params)).toBeUndefined();
    expect(p.followedRun("draw", run("2k", []).params)).toBeUndefined();
    expect(p.followedRun("repair", run("2k", PICTURE).params)).toBeUndefined();
    expect(p.followedRun("toString", {})).toBeUndefined();
  });

  it("estimates both calls together on the upstream cheapest for the two, each upstream's fee on both", async () => {
    const p = provider();
    expect(await p.estimate("draw", run("1k", PICTURE), DEFAULT)).toEqual({ usd: 0.006, bound: "exact", upstream: "openrouter" });
    expect(await p.estimate("draw", run("1k", undefined), DEFAULT)).toEqual({ usd: 0.0015, bound: "exact", upstream: "openrouter" });
    expect(await p.estimate("draw", run("1k", PICTURE), { mode: "upstream", upstream: "wavespeed" })).toEqual({ usd: 0.08, bound: "exact", upstream: "wavespeed" });
  });

  it("leaves out an upstream that can draw but not repair the run", async () => {
    const p = provider();
    expect(await p.estimate("draw", run("2k", PICTURE), DEFAULT)).toEqual({ usd: expect.closeTo(0.11, 9), bound: "exact", upstream: "wavespeed" });
    expect(await p.estimate("draw", run("2k", undefined), DEFAULT)).toMatchObject({ upstream: "openrouter" });
    expect(await p.refusal("draw", run("2k", PICTURE), DEFAULT)).toBeNull();
    expect(await provider({ OR_KEY: "k" }).refusal("draw", run("2k", PICTURE), DEFAULT)).toEqual({ param: "resolution", value: "2k" });
    expect(await p.refusals("draw", run("2k", PICTURE), { mode: "upstream", upstream: "openrouter" })).toEqual([{ upstream: "openrouter", refusals: [{ param: "resolution", value: "2k" }] }]);
  });

  it("gives the browser the same estimates", async () => {
    const p = provider();
    const rules = parsePricingRules(JSON.parse(JSON.stringify(p.pricingRules("draw"))));
    for (const input of [run("1k", PICTURE), run("2k", PICTURE), run("2k", undefined)]) {
      expect(await estimateCost(rules, p.availability("draw"), input, DEFAULT)).toEqual(await p.estimate("draw", input, DEFAULT));
    }
  });

  it.each(["first", "second"] as const)("is an upper bound when the %s call's price is one", async (call) => {
    type Rules = { upstreams: { pricing: Record<string, unknown> }[] };
    const p = provider();
    const rules = JSON.parse(JSON.stringify(p.pricingRules("draw"))) as Rules & { followed_by: { rules: Rules } };
    for (const u of (call === "first" ? rules : rules.followed_by.rules).upstreams) u.pricing.bound = "at_most";
    expect(await estimateCost(parsePricingRules(rules), p.availability("draw"), run("1k", PICTURE), DEFAULT)).toMatchObject({ usd: 0.006, bound: "at_most" });
  });

  it("says every limit the run breaks on either call", async () => {
    const both = config();
    both.media.models.draw!.upstreams[1]!.rejects = [{ when: '$contains(prompt, "room")', reason: "no rooms" }];
    const p = createProvider({ config: both, keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
    const PINNED: Route = { mode: "upstream", upstream: "openrouter" };
    expect(await p.refusals("draw", run("2k", PICTURE), PINNED)).toEqual([{ upstream: "openrouter", refusals: [{ reason: "no rooms" }, { param: "resolution", value: "2k" }] }]);
    expect(await p.refusals("draw", run("1k", PICTURE), PINNED)).toEqual([{ upstream: "openrouter", refusals: [{ reason: "no rooms" }] }]);
  });

  it("names the run's own value when what the second call was given in its place is refused", async () => {
    const mapped = createProvider({ config: config({ ...FOLLOWED, values: { resolution: { "1k": "1k", "1.5k": "2k", "2k": "2k" } } }), keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
    expect(await mapped.refusal("draw", run("1.5k", PICTURE), { mode: "upstream", upstream: "openrouter" })).toEqual({ param: "resolution", value: "1.5k" });
  });

  it("gives a condition only the second call breaks as that call states it", async () => {
    const strict = config();
    strict.media.models.repair!.upstreams[1]!.rejects = [{ when: 'quality = "low"', reason: "no low quality" }];
    const p = createProvider({ config: strict, keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
    expect(await p.refusals("draw", run("1k", PICTURE), { mode: "upstream", upstream: "openrouter" })).toEqual([{ upstream: "openrouter", refusals: [{ reason: "no low quality" }] }]);
  });

  it("has no estimate while the second call has no price where the first has one", async () => {
    const p = provider();
    const rules = JSON.parse(JSON.stringify(p.pricingRules("draw"))) as { followed_by: { rules: { upstreams: unknown[] } } };
    rules.followed_by.rules.upstreams = [];
    expect(await estimateCost(parsePricingRules(rules), p.availability("draw"), run("1k", PICTURE), DEFAULT)).toBeNull();
  });

  it("refuses at load a follower that has no bindings, that lacks one of the model's upstreams, or that is followed itself", () => {
    expect(() => parseProviderConfig(config({ ...FOLLOWED, model: "nobody" }))).toThrow(/draw: followed_by names "nobody", which has no bindings/);
    const short = config();
    short.media.models.repair!.upstreams.pop();
    expect(() => parseProviderConfig(short)).toThrow(/draw: it is bound to "openrouter", which "repair" \(followed_by\) is not/);
    expect(() => parseProviderConfig(config({ ...FOLLOWED, model: "draw" }))).toThrow(/draw: followed_by names "draw", which another call follows/);
  });

  it("refuses a follower the catalog's params do not fit", () => {
    const params = (extra: Record<string, object> = {}): Record<string, object> => ({ resolution: { values: ["1k", "2k"] }, images: {}, ...extra });
    const catalog = (draw: Record<string, object>, repair: Record<string, object>): Parameters<typeof assertBindsCatalog>[1] => ({ models: [{ name: "draw", params: draw }, { name: "repair", params: repair }] });
    const fits = catalog(params(), params({ quality: { values: ["low"] } }));
    expect(() => assertBindsCatalog(parseProviderConfig(config()), fits)).not.toThrow();
    const problems = (followedBy: FollowedBy): string => {
      try {
        assertBindsCatalog(parseProviderConfig(config(followedBy)), fits);
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(problems({ ...FOLLOWED, param: "picture" })).toContain('draw: followed_by waits for param "picture", which the model does not have');
    expect(problems({ ...FOLLOWED, params: { quality: "max" } })).toContain('draw: followed_by gives "repair" "max" for "quality", which it does not offer');
    expect(problems({ ...FOLLOWED, params: { qualiti: "low" } })).toContain('draw: followed_by gives "repair" "low" for "qualiti", which it does not offer');
    expect(problems({ ...FOLLOWED, values: { resolution: { "1k": "1k" } } })).toContain('draw: followed_by has no value of "resolution" for "2k"');
    expect(problems({ ...FOLLOWED, values: { resolution: { "1k": "1k", "2k": "9k" } } })).toContain('draw: followed_by gives "repair" "9k" for "resolution", which it does not offer');
    expect(problems({ ...FOLLOWED, values: { size: { "1k": "1k" } } })).toContain('draw: followed_by gives "repair" "1k" for "size", which it does not offer');
  });
});
