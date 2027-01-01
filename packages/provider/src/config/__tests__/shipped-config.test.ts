// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OFF_WAVESPEED } from "../../media/wavespeed/__tests__/departures.js";
import { createProvider } from "../../provider.js";
import { assess, type UpstreamPricing } from "../../pricing/estimate.js";
import { assertBindsCatalog, parseProviderConfig } from "../schema.js";
import { catalog, ROOT, shipped, yaml, directKeys } from "./shipped.js";

describe("the shipped provider configuration", () => {
  it.each([
    ["deepseek/deepseek-v4.1-flash-1214", "deepseek"],
    ["minimax/minimax-m4", "minimax"],
  ])("holds the open-weight model %s to its maker's own OpenRouter backend, never another's quantized one (inner#2345)", (model, maker) => {
    expect(parseProviderConfig(shipped()).llm.openrouter_backends[model]).toEqual({ only: [maker], allow_fallbacks: false });
  });

  it("loads, and binds every catalog model and param", () => {
    const config = parseProviderConfig(shipped());
    expect(() => assertBindsCatalog(config, catalog())).not.toThrow();
  });

  it.each(["fal", "sandbase"])("declares no %s upstream and binds no model on one (inner#2312)", (gone) => {
    const { upstreams, models } = parseProviderConfig(shipped());
    expect(Object.entries(upstreams).filter(([name, decl]) => name === gone || decl.kind === gone).map(([name]) => name)).toEqual([]);
    expect(Object.entries(models).filter(([, bindings]) => bindings.some((b) => b.upstream === gone)).map(([name]) => name)).toEqual([]);
  });

  it("offers only values some bound upstream takes: each value of a param that lists its values passes some binding's limits (inner#2312)", () => {
    const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
    const unserved = catalog().models.flatMap((model) => {
      const upstreams = provider.pricingRules(model.name).upstreams;
      if (upstreams.length === 0) return [];
      // Only our gateway runs with looser moderation (inner#2376) or makes a Seedance 2.5 draft (inner#2410); the panel
      // shows each switch only where the gateway serves the model, so a draft (true) needs no direct upstream, while an
      // ordinary run (false) still does. Only our gateway makes MAGI-2 below 1080p (inner#2512): elsewhere the run is
      // refused before it starts.
      return Object.entries(model.params as Record<string, { values?: unknown[] }>).filter(([param]) => param !== "relaxed_moderation").flatMap(([param, spec]) =>
        (spec.values ?? []).filter((value) => !(param === "draft" && value === true) && !(model.name.startsWith("magi-2-") && ["540p", "720p"].includes(String(value)))).filter((value) => !(upstreams as UpstreamPricing[]).some((u) => {
          const limit = u.limits?.[param];
          const voices = u.voices?.[param];
          return (limit === undefined || (limit as unknown[]).includes(value)) && (voices === undefined || voices.includes(String(value)));
        })).map((value) => `${model.name} ${param}=${String(value)}`));
    });
    expect(unserved).toEqual([]);
  });

  it("puts every catalog model WaveSpeed still serves on WaveSpeed at weight 1", () => {
    const { models, gatewayOnly } = parseProviderConfig(shipped());
    // A gateway_only model (a Seedance 2.5 final, inner#2410) is bound to no upstream of ours.
    const off = Object.entries(models).filter(([name, bindings]) => !OFF_WAVESPEED.has(name) && !Object.hasOwn(gatewayOnly, name) && bindings.find((b) => b.upstream === "wavespeed")?.weight !== 1);
    expect(off.map(([name]) => name)).toEqual([]);
  });

  it("runs Voice Cloning's speech and a Tripo rig after the model's own call on WaveSpeed, and every other extra call first", () => {
    const { models } = parseProviderConfig(shipped());
    const at = (name: string): string[] =>
      (models[name]?.find((b) => b.upstream === "wavespeed")?.extra_steps ?? []).map((step) => `${step.endpoint}@${step.at}`);
    expect(at("minimax-voice-clone")).toEqual(["minimax/speech-2.8-hd@after"]);
    for (const tripo of ["tripo-h3.1-t23d", "tripo-h3.1-i23d", "tripo-h3.1-multiview"]) expect(at(tripo), tripo).toEqual(["tripo3d/rig@after"]);
    expect(at("mureka-v9.5-generate-song")).toEqual([
      "mureka-ai/create-upload-id@before",
      "mureka-ai/create-upload-id@before",
      "mureka-ai/vocal-clone@before",
    ]);
  });

  it("reaches each vendor at the address its SDK answers on", () => {
    const { upstreams } = shipped();
    expect(upstreams.deepseek?.base_url).toBe("https://api.deepseek.com");
    expect(upstreams.openrouter?.base_url).toBe("https://openrouter.ai/api/v1");
    expect(upstreams.wavespeed?.base_url).toBe("https://api.wavespeed.ai/api/v3");
  });

  // The direct routes calls took before provider (domain/src/agent/llm.ts at ce553bb38): prefix, vendor and the key
  // each authenticated with.
  it.each([
    ["anthropic/", "anthropic", "ANTHROPIC_API_KEY"],
    ["google/", "google", "GOOGLE_API_KEY"],
    ["openai/", "openai", "OPENAI_API_KEY"],
    ["deepseek/", "deepseek", "DEEPSEEK_API_KEY"],
  ])("sends %s models straight to %s when %s is set, as the direct routes before provider did (acceptance 6)", (prefix, kind, key) => {
    const provider = createProvider({ config: shipped(), keyOf: (name) => (name === key ? "k" : undefined), llmMaxRetries: 0, cleanText: (t) => t });
    const [first] = provider.llm.availability(`${prefix}some-model`, "call").upstreams;
    expect(first).toMatchObject({ configured: true, envVar: key });
    expect(parseProviderConfig(shipped()).upstreams[first!.upstream]?.kind).toBe(kind);
    // The upstream name is what the call is charged under (agent_usage_records.provider), as the route's name was.
    expect(first!.upstream).toBe(kind);
  });

  it("sends any other model to OpenRouter on OPENROUTER_API_KEY, as the fallback route before provider did (acceptance 6)", () => {
    const provider = createProvider({ config: shipped(), keyOf: (name) => (name === "OPENROUTER_API_KEY" ? "k" : undefined), llmMaxRetries: 0, cleanText: (t) => t });
    const upstreams = provider.llm.availability("meta/llama-x", "call").upstreams;
    expect(upstreams).toEqual([expect.objectContaining({ configured: true, envVar: "OPENROUTER_API_KEY" })]);
    expect(parseProviderConfig(shipped()).upstreams[upstreams[0]!.upstream]?.kind).toBe("openrouter");
    expect(upstreams[0]!.upstream).toBe("openrouter");
  });

  it("asks DeepSeek for Flash 1214 as deepseek-flash, as the vendorId before provider did (acceptance 6)", () => {
    expect(shipped().llm?.vendor_ids?.["deepseek/deepseek-v4.1-flash-1214"]).toEqual({ deepseek: "deepseek-flash" });
  });

  it("routes each direct vendor first and OpenRouter after it, and reads understanding through Google first, OpenRouter after it", () => {
    const { llm } = shipped();
    for (const prefix of ["anthropic/", "deepseek/", "google/", "openai/"]) {
      const route = llm?.routes.find((r) => r.prefix === prefix);
      expect(route?.upstreams.find((u) => u.upstream === "openrouter")?.weight).toBe(1);
      expect(route?.upstreams.find((u) => u.upstream !== "openrouter")?.weight).toBe(0);
    }
    expect(llm?.routes.at(-1)).toEqual({ prefix: "", upstreams: [{ upstream: "openrouter", weight: 0 }] });
    expect(llm?.understand_routes?.find((r) => r.prefix === "google/")?.upstreams).toEqual([{ upstream: "google", weight: 0 }, { upstream: "openrouter", weight: 1 }]);
  });

  it("prices every model a full deployment reaches directly: the agent's", () => {
    const keys = Object.fromEntries(Object.values(shipped().upstreams).map((u) => [u.key_env, "k"]));
    const provider = createProvider({ config: shipped(), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
    const agent = yaml<{ chat_models: { id: string }[]; consolidation_model: string }>("agent.yaml");
    expect(() => provider.llm.assertModelsPriced([...agent.chat_models.map((m) => m.id), agent.consolidation_model])).not.toThrow();
  });

  it("states OpenRouter's unit price beside each direct price, for cheapest calls to rank both", () => {
    const llm = shipped().llm!;
    const missing = Object.keys(llm.prices ?? {}).filter((model) => llm.openrouter_prices?.[model] === undefined);
    expect(missing).toEqual([]);
  });

  describe("the optional rig after a Tripo H3.1 generation (inner#1692)", () => {
    const TRIPO = ["tripo-h3.1-t23d", "tripo-h3.1-i23d", "tripo-h3.1-multiview"];

    it.each(TRIPO)("%s rigs on rig_skeleton as an optional step priced per run", (model) => {
      const binding = parseProviderConfig(shipped()).models[model]?.find((b) => b.upstream === "wavespeed");
      expect(binding?.extra_steps).toEqual([{
        kind: "rig",
        endpoint: "tripo3d/rig",
        at: "after",
        for_param: "rig_skeleton",
        optional: true,
        pricing: { kind: "formula", base_price: 250000, formula: "", discount_rate: 100 },
      }]);
    });

    it.each(TRIPO)("%s never sends rig_skeleton to the generation: no field binds it", (model) => {
      const binding = parseProviderConfig(shipped()).models[model]?.find((b) => b.upstream === "wavespeed");
      expect(binding?.params).toBeDefined();
      expect(Object.keys(binding?.params ?? {})).not.toContain("rig_skeleton");
    });

    it("binds no field to a param that switches on a step after the model's own call, on any model", () => {
      const leaked = Object.entries(parseProviderConfig(shipped()).models).flatMap(([model, bindings]) =>
        bindings.flatMap((b) => (b.extra_steps ?? [])
          .filter((s) => s.at === "after" && s.for_param !== undefined && b.params?.[s.for_param] !== undefined)
          .map((s) => `${model}.${s.for_param!}`)));
      expect(leaked).toEqual([]);
    });

    it.each(TRIPO)("%s takes a run asking for a skeleton on WaveSpeed, its one upstream", async (model) => {
      const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
      const rules = provider.pricingRules(model);
      const run = (rig: boolean) => ({ params: { rig_skeleton: rig }, prompt: "a knight", durations: {}, placeholders: [], durationsMissing: [] });
      expect((rules.upstreams as UpstreamPricing[]).map((u) => u.upstream)).toEqual(["wavespeed"]);
      expect(await assess(rules, "wavespeed", run(true))).toHaveProperty("estimate");
      expect(await assess(rules, "wavespeed", run(false))).toHaveProperty("estimate");
    });

    it.each(TRIPO)("%s estimates the rig only when rig_skeleton is on", async (model) => {
      const provider = createProvider({ config: shipped(), keyOf: (name) => (name === "WAVESPEED_API_KEY" ? "k" : undefined), llmMaxRetries: 0, cleanText: (t) => t });
      const at = (params: Record<string, unknown>): Promise<number | undefined> =>
        provider.estimate(model, { params, prompt: "a knight", durations: {}, placeholders: [], durationsMissing: [] }, { mode: "default" }).then((e) => e?.usd);
      const absent = await at({});
      const off = await at({ rig_skeleton: false });
      const on = await at({ rig_skeleton: true });
      expect(absent).toBeDefined();
      expect(off).toBeCloseTo(absent!, 9);
      expect(on! - absent!).toBeCloseTo(0.25, 9);
    });
  });

  it("ships the deployment override only as a template", () => {
    expect(existsSync(resolve(ROOT, "config/provider/routing.yaml.template"))).toBe(true);
    expect(() => parseProviderConfig({ ...shipped(), routing: yaml("provider/routing.yaml.template") ?? undefined })).not.toThrow();
  });
});
