// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  assertBindsCatalog,
  candidatesOf,
  droppedValues,
  parseProviderConfig,
  ProviderConfigError,
  type CatalogShape,
  type MediaBinding,
  type ProviderConfigInput,
} from "../schema.js";
import { createProvider } from "../../provider.js";
import { deploymentKeySet } from "../../keys.js";

const pricing = { kind: "formula", base_price: 0.1, formula: "", discount_rate: 100 };

// Three upstreams of one media kind provider speaks to, under different names.
const upstreams = {
  bytedance: { kind: "wavespeed", base_url: "https://ark.example", key_env: "BYTEPLUS_ARK_API_KEY" },
  wavespeed: { kind: "wavespeed", base_url: "https://api.wavespeed.ai/api/v3", key_env: "WAVESPEED_API_KEY" },
  reseller: { kind: "wavespeed", base_url: "https://reseller.example", key_env: "RESELLER_API_KEY" },
};

/**
 * A binding of `seedance` to one upstream.
 * @param upstream - The upstream.
 * @param weight - Its weight.
 * @param extra - Fields to override.
 * @returns The binding.
 */
function bind(upstream: string, weight: number, extra: Partial<MediaBinding> = {}): MediaBinding {
  return { upstream, weight, model_id: `${upstream}/seedance`, pricing, ...extra };
}

/**
 * A config with one model bound as given.
 * @param bindings - The model's bindings.
 * @param routing - The deployment's override file, if any.
 * @returns The raw input.
 */
function input(bindings: MediaBinding[], routing?: ProviderConfigInput["routing"]): ProviderConfigInput {
  return { upstreams, media: { models: { seedance: { upstreams: bindings } } }, ...(routing ? { routing } : {}) };
}

/**
 * The problems a config load reports.
 * @param raw - The raw input.
 * @returns The problem lines; empty when it loads.
 */
function problemsOf(raw: ProviderConfigInput): readonly string[] {
  try {
    parseProviderConfig(raw);
    return [];
  } catch (error) {
    if (error instanceof ProviderConfigError) return error.problems;
    throw error;
  }
}

describe("parseProviderConfig", () => {
  it("loads a valid configuration and keeps the default weights when no override file exists", () => {
    const config = parseProviderConfig(input([bind("bytedance", 0), bind("wavespeed", 1), bind("reseller", 2)]));
    expect(config.models.seedance?.map((b) => [b.upstream, b.weight])).toEqual([["bytedance", 0], ["wavespeed", 1], ["reseller", 2]]);
  });

  it("refuses two bindings of one model with the same weight, naming the model and the weight", () => {
    const problems = problemsOf(input([bind("wavespeed", 1), bind("reseller", 1)]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("seedance");
    expect(problems[0]).toContain("1");
  });

  it("refuses a vendor limit whose from is not an ISO 8601 UTC time, naming where", () => {
    const raw: ProviderConfigInput = { upstreams, media: { models: { seedance: { rejects: [{ when: "duration > 10", reason: "r", source: "https://vendor.example/limits", from: "December 3, 2026" }], upstreams: [bind("wavespeed", 1)] } } } };
    expect(problemsOf(raw)).toEqual([expect.stringMatching(/^media\.models\.seedance\.rejects\.0\.from: /)]);
  });

  it("refuses a binding reject that reads a dotted body field", () => {
    const problems = problemsOf(input([bind("wavespeed", 1, { params: { duration: { field: "settings.duration" } }, rejects: [{ when: "settings.duration > 10", reason: "r" }] })]));
    expect(problems).toEqual(['seedance: the binding to "wavespeed" rejects when "settings.duration > 10", which reads "settings.duration", a dotted field conditions read only in backquotes']);
  });

  it("refuses a binding to an upstream that upstreams.yaml does not declare", () => {
    const problems = problemsOf(input([bind("replicate", 1)]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("seedance");
    expect(problems[0]).toContain("replicate");
  });

  it("refuses a model bound to one upstream twice, naming the model and the upstream", () => {
    const problems = problemsOf(input([bind("wavespeed", 1), bind("wavespeed", 2)]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("seedance");
    expect(problems[0]).toContain("wavespeed");
  });

  it.each([
    ["a routing section", (): ProviderConfigInput => ({ ...input([bind("wavespeed", 1)]), routing: { model: { seedance: { weights: { wavespeed: 0 } } } } as unknown as ProviderConfigInput["routing"] }), "model"],
    ["a binding option", (): ProviderConfigInput => input([{ ...bind("wavespeed", 1), send_empty_promt: true } as unknown as MediaBinding]), "send_empty_promt"],
    ["an upstream field", (): ProviderConfigInput => ({ ...input([bind("wavespeed", 1)]), upstreams: { ...upstreams, wavespeed: { ...upstreams.wavespeed, keyenv: "X" } as unknown as typeof upstreams.wavespeed } }), "keyenv"],
  ])("refuses a misspelled key in %s, naming it", (_where, raw, key) => {
    const problems = problemsOf(raw());
    expect(problems.join("\n")).toContain(key);
  });

  it("refuses a misspelled key in a pricing rule, naming it", () => {
    const problems = problemsOf(input([bind("wavespeed", 1, { pricing: { ...pricing, discount_rat: 50 } })]));
    expect(problems.join("\n")).toContain("discount_rat");
  });

  it("refuses a step that says whether a clone lets a later run skip it, which its kind decides", () => {
    const step = { kind: "vocal", endpoint: "mureka-ai/vocal-clone", at: "before", for_param: "vocal", reused: true };
    const problems = problemsOf(input([bind("wavespeed", 1, { extra_steps: [step] as unknown as MediaBinding["extra_steps"] })]));
    expect(problems.join("\n")).toContain("reused");
  });

  it.each([
    ["no voice call of its own", {}, "after"],
    ["a speak step before its voice call", { reused_by: "audio" }, "before"],
  ])("refuses a binding that speaks with %s, naming model and upstream", (_label, extra, at) => {
    const step = { kind: "speak", endpoint: "minimax/speech", at };
    const problems = problemsOf(input([bind("wavespeed", 1, { ...extra, extra_steps: [step] as unknown as MediaBinding["extra_steps"] })]));
    expect(problems).toEqual([expect.stringMatching(/seedance.*"wavespeed".*speak/)]);
  });

  it("loads a binding that speaks after its own voice call", () => {
    const step = { kind: "speak", endpoint: "minimax/speech", at: "after" };
    expect(problemsOf(input([bind("wavespeed", 1, { reused_by: "audio", extra_steps: [step] as unknown as MediaBinding["extra_steps"] })]))).toEqual([]);
  });

  it.each(["falai", "anthropic", "toString"])("refuses a media binding on an upstream of kind %s, which no media adapter speaks to", (kind) => {
    const raw: ProviderConfigInput = {
      upstreams: { ...upstreams, typo: { kind, base_url: "https://x.example", key_env: "TYPO_KEY" } },
      media: { models: { seedance: { upstreams: [bind("typo", 1)] } } },
    };
    expect(problemsOf(raw).join("\n")).toContain("typo");
  });

  it.each(["openroutr", "wavespeed", "toString"])("refuses an LLM route on an upstream of kind %s, which no LLM adapter speaks to", (kind) => {
    const raw: ProviderConfigInput = {
      upstreams: { ...upstreams, typo: { kind, base_url: "https://x.example", key_env: "TYPO_KEY" } },
      media: { models: {} },
      llm: { routes: [{ prefix: "", upstreams: [{ upstream: "typo", weight: 0 }] }] },
    };
    const problems = problemsOf(raw);
    expect(problems.join("\n")).toContain("typo");
  });

  // inner#1692: the optional rig after a 3D generation.
  const rigStep = { kind: "rig", endpoint: "tripo3d/rig", at: "after", for_param: "rig_skeleton", optional: true, pricing };

  it("loads an optional rig step after the model's own call, keeping its optional flag", () => {
    const config = parseProviderConfig(input([bind("wavespeed", 1, { extra_steps: [rigStep] } as unknown as Partial<MediaBinding>)]));
    expect(config.models.seedance?.[0]?.extra_steps).toEqual([rigStep]);
  });

  it.each([
    ["an optional flag that is not a boolean", { ...rigStep, optional: "yes" }, "optional"],
    ["a step kind no step runs", { ...rigStep, kind: "rigging" }, "kind"],
  ])("refuses %s, naming it", (_what, step, key) => {
    const problems = problemsOf(input([bind("wavespeed", 1, { extra_steps: [step] } as unknown as Partial<MediaBinding>)]));
    expect(problems.join("\n")).toContain(key);
  });

  it("refuses a rig step before the model's own call, which has not made the model yet, naming model and upstream", () => {
    const problems = problemsOf(input([bind("wavespeed", 1, { extra_steps: [{ ...rigStep, at: "before" }] } as unknown as Partial<MediaBinding>)]));
    expect(problems).toEqual([expect.stringMatching(/seedance.*"wavespeed".*rig/)]);
  });

  it.each(["upload_reference", "upload_melody", "vocal"])("refuses a %s step after the model's own call, which its id never reaches, naming model and upstream", (kind) => {
    const step = { kind, endpoint: "x/step", at: "after", for_param: "ref" };
    const problems = problemsOf(input([bind("wavespeed", 1, { extra_steps: [step] } as unknown as Partial<MediaBinding>)]));
    expect(problems).toEqual([expect.stringMatching(new RegExp(`seedance.*"wavespeed".*${kind}.*at: after`))]);
  });

  it.each(["upload_reference", "upload_melody", "vocal"])("loads a %s step before the model's own call", (kind) => {
    const step = { kind, endpoint: "x/step", at: "before", for_param: "ref" };
    expect(problemsOf(input([bind("wavespeed", 1, { extra_steps: [step] } as unknown as Partial<MediaBinding>)]))).toEqual([]);
  });

  it("refuses a binding without pricing", () => {
    const problems = problemsOf(input([{ upstream: "wavespeed", weight: 1, model_id: "x" } as MediaBinding]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("seedance");
    expect(problems[0]).toContain("wavespeed");
  });

  it("applies the deployment override to the weights", () => {
    const config = parseProviderConfig(input(
      [bind("bytedance", 0), bind("wavespeed", 1), bind("reseller", 2)],
      { models: { seedance: { weights: { reseller: 0, wavespeed: 1, bytedance: 2 } } } },
    ));
    const weights = Object.fromEntries((config.models.seedance ?? []).map((b) => [b.upstream, b.weight]));
    expect(weights).toEqual({ reseller: 0, wavespeed: 1, bytedance: 2 });
  });

  it("refuses an override that makes two weights equal", () => {
    const problems = problemsOf(input(
      [bind("wavespeed", 1), bind("reseller", 2)],
      { models: { seedance: { weights: { reseller: 1 } } } },
    ));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("seedance");
  });

  it("refuses an override naming an upstream the model is not bound to", () => {
    const problems = problemsOf(input(
      [bind("wavespeed", 1)],
      { models: { seedance: { weights: { reseller: 0 } } } },
    ));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("reseller");
  });

  it("reports every problem at once", () => {
    const problems = problemsOf(input([bind("wavespeed", 1), bind("reseller", 1), bind("replicate", 2)]));
    expect(problems).toHaveLength(2);
  });

  it("property: a load succeeds exactly when the effective weights of each model are unique", () => {
    fc.assert(fc.property(
      fc.array(fc.nat(3), { minLength: 3, maxLength: 3 }),
      fc.option(fc.array(fc.nat(3), { minLength: 3, maxLength: 3 }), { nil: undefined }),
      (base, override) => {
        const names = ["bytedance", "wavespeed", "reseller"] as const;
        const raw = input(
          names.map((n, i) => bind(n, base[i]!)),
          override ? { models: { seedance: { weights: Object.fromEntries(names.map((n, i) => [n, override[i]!])) } } } : undefined,
        );
        const effective = override ?? base;
        const unique = new Set(effective).size === effective.length;
        expect(problemsOf(raw).length === 0).toBe(unique);
      },
    ));
  });
});

describe("candidatesOf", () => {
  it("marks each binding configured by whether its key env var has a value", () => {
    const config = parseProviderConfig(input([bind("bytedance", 0), bind("wavespeed", 1), bind("reseller", 2)]));
    const env: Record<string, string> = { WAVESPEED_API_KEY: "k", RESELLER_API_KEY: "" };
    const candidates = candidatesOf(config, "seedance", deploymentKeySet(config, (name) => env[name]));
    expect(candidates).toEqual([
      { upstream: "bytedance", weight: 0, configured: false, envVar: "BYTEPLUS_ARK_API_KEY" },
      { upstream: "wavespeed", weight: 1, configured: true, envVar: "WAVESPEED_API_KEY" },
      { upstream: "reseller", weight: 2, configured: false, envVar: "RESELLER_API_KEY" },
    ]);
  });
});

describe("assertBindsCatalog", () => {
  const catalog: CatalogShape = {
    models: [{ name: "seedance", params: { duration: { values: [5, 10] }, aspect_ratio: { values: ["16:9", "9:16"] } } }],
  };

  /**
   * The problems the catalog check reports for one model's bindings.
   * @param bindings - The bindings.
   * @param shape - The catalog.
   * @returns The problem lines; empty when it passes.
   */
  function catalogProblems(bindings: MediaBinding[], shape: CatalogShape = catalog): readonly string[] {
    const config = parseProviderConfig(input(bindings));
    try {
      assertBindsCatalog(config, shape);
      return [];
    } catch (error) {
      if (error instanceof ProviderConfigError) return error.problems;
      throw error;
    }
  }

  it("passes a binding whose params and values all exist in the catalog", () => {
    expect(catalogProblems([bind("reseller", 2, { params: { duration: { field: "duration", values: { "5": "5s", "10": "10s" } } }, drops: { aspect_ratio: "*" } })])).toEqual([]);
  });

  it("reports a bound param that the model does not have", () => {
    const problems = catalogProblems([bind("reseller", 2, { params: { resolution: { field: "resolution" } }, drops: { duration: "*", aspect_ratio: "*" } })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("resolution");
  });

  it("reports a value mapping for a value the param does not offer", () => {
    const problems = catalogProblems([bind("reseller", 2, { params: { duration: { field: "duration", values: { "7": "7s" } } }, drops: { aspect_ratio: "*" } })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("7");
  });

  describe("a value spelled by another param (inner#2467)", () => {
    const sized = (values: Record<string, Record<string, string>>, param = "duration"): MediaBinding[] =>
      [bind("reseller", 2, { params: { aspect_ratio: { field: "size", values_by: { param, values } } } })];
    const WHOLE = { "5": { "16:9": "a", "9:16": "b" }, "10": { "16:9": "c", "9:16": "d" } };

    it("passes a table holding every pair of values, and counts the param that picks it as bound", () => {
      expect(catalogProblems(sized(WHOLE))).toEqual([]);
    });

    it("reports each pair the table leaves out, which would send our own spelling", () => {
      const problems = catalogProblems(sized({ "5": WHOLE["5"], "10": { "16:9": "c" } }));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('"9:16"');
      expect(problems[0]).toContain('"10"');
    });

    it("needs no entry for the absent value, which is not sent", () => {
      const bindings = [bind("reseller", 2, { params: { aspect_ratio: { field: "size", absent_value: "9:16", values_by: { param: "duration", values: { "5": { "16:9": "a" }, "10": { "16:9": "c" } } } } } })];
      expect(catalogProblems(bindings)).toEqual([]);
    });

    it("reports a value either param does not offer, and a param the model does not have", () => {
      expect(catalogProblems(sized({ ...WHOLE, "7": WHOLE["5"] })).join()).toContain('"7"');
      expect(catalogProblems(sized({ ...WHOLE, "5": { ...WHOLE["5"], "1:1": "e" } })).join()).toContain('"1:1"');
      expect(catalogProblems(sized(WHOLE, "resolution")).join()).toContain('"resolution"');
    });
  });

  it("reports an absent_value the param does not offer", () => {
    const problems = catalogProblems([bind("reseller", 2, { params: { aspect_ratio: { field: "aspect_ratio", absent_value: "1:1" } }, drops: { duration: "*" } })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("1:1");
  });

  it("reports a value-list drop of a real value that states no reason the upstream's default gives it", () => {
    const problems = catalogProblems([bind("reseller", 2, { params: { aspect_ratio: { field: "aspect_ratio" } }, drops: { duration: [5] } })]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/reseller.*duration|duration.*reseller/);
  });

  it("passes a value-list drop that states why the upstream's default gives the value, and one of not-sent values", () => {
    expect(catalogProblems([bind("reseller", 2, { params: { aspect_ratio: { field: "aspect_ratio" } }, drops: { duration: { values: [5], equivalent: "the reseller runs 5 s when duration is left out (its schema default)" } } })])).toEqual([]);
    expect(catalogProblems([bind("reseller", 2, { params: { duration: { field: "duration" } }, drops: { aspect_ratio: [""] } })])).toEqual([]);
  });

  it("reads the values a drop serves a run at, and none for a drop of every value", () => {
    expect(droppedValues("*")).toBeUndefined();
    expect(droppedValues({ all_values: "sampling only" })).toBeUndefined();
    expect(droppedValues(undefined)).toBeUndefined();
    expect(droppedValues([false])).toEqual([false]);
    expect(droppedValues({ values: ["1k"], equivalent: "measured" })).toEqual(["1k"]);
  });

  it("reports a drop of a param the model does not have", () => {
    const problems = catalogProblems([bind("reseller", 2, { params: { duration: { field: "duration" }, aspect_ratio: { field: "aspect_ratio" } }, drops: { colour: "*" } })]);
    expect(problems).toEqual(['seedance: "reseller" drops param "colour", which the model does not have']);
  });

  it("reports a step serving a param the model does not have", () => {
    const step = { kind: "rig", endpoint: "tripo3d/rig", at: "after", for_param: "rig_skeletn", optional: true, pricing };
    const problems = catalogProblems([bind("reseller", 2, { drops: { duration: "*", aspect_ratio: "*" }, extra_steps: [step] } as unknown as Partial<MediaBinding>)]);
    expect(problems).toEqual(['seedance: "reseller" has a rig step for param "rig_skeletn", which the model does not have']);
  });

  it("reports a catalog model that has no binding at all", () => {
    const problems = catalogProblems([bind("reseller", 2, { drops: { duration: "*", aspect_ratio: "*" } })], { models: [...catalog.models, { name: "kling", params: {} }] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("kling");
  });
});

describe("provider.assertBindsCatalog", () => {
  /**
   * The problems the instance's catalog check reports.
   * @param bindings - The model's bindings.
   * @param shape - The catalog.
   * @returns The problem lines; empty when it passes.
   */
  function problems(bindings: MediaBinding[], shape: CatalogShape): readonly string[] {
    const provider = createProvider({ config: input(bindings), keyOf: () => undefined, llmMaxRetries: 0, cleanText: (t) => t });
    try {
      provider.assertBindsCatalog(shape);
      return [];
    } catch (error) {
      if (error instanceof ProviderConfigError) return error.problems;
      throw error;
    }
  }

  const joined: CatalogShape = { models: [{ name: "seedance", params: { images: {}, style: { joins: "images" } } }] };

  it("checks the configuration the instance was built from", () => {
    expect(problems([bind("reseller", 2, { params: { images: { field: "images" } }, drops: { style: "*" }, mentions: { images: "@image{n}" } })], joined)).toEqual([]);
  });

  it("reports a param other params join whose binding has no mentions template, naming model, upstream and param", () => {
    const found = problems([bind("reseller", 2, { params: { images: { field: "images" } }, drops: { style: "*" } })], joined);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("seedance");
    expect(found[0]).toContain("reseller");
    expect(found[0]).toContain("images");
  });
});

describe("deployment overrides of LLM routes", () => {
  const llm = {
    routes: [{ prefix: "google/", upstreams: [{ upstream: "google", weight: 0 }, { upstream: "openrouter", weight: 1 }] }],
    understand_routes: [{ prefix: "google/", upstreams: [{ upstream: "openrouter", weight: 0 }, { upstream: "google", weight: 1 }] }],
  };
  const llmUpstreams = {
    ...upstreams,
    google: { kind: "google", base_url: "https://g.example", key_env: "GOOGLE_API_KEY" },
    openrouter: { kind: "openrouter", base_url: "https://or.example", key_env: "OPENROUTER_API_KEY" },
  };
  const order = (list: readonly { upstreams: readonly { upstream: string }[] }[]): string[] => list[0]!.upstreams.map((u) => u.upstream);

  it("refuses an OpenRouter quantization level OpenRouter does not have, naming where", () => {
    // A misspelled level, as a hand-edited llm.yaml would carry it.
    const config: ProviderConfigInput = { upstreams: llmUpstreams, media: { models: {} }, llm: { ...llm, openrouter_quantizations: ["fp8", "fp-8"] } as unknown as ProviderConfigInput["llm"] };
    expect(() => createProvider({ config, keyOf: () => undefined, llmMaxRetries: 0, cleanText: (t) => t })).toThrow(/llm\.openrouter_quantizations\.1/);
    expect(parseProviderConfig({ ...config, llm: { ...llm, openrouter_quantizations: ["int4", "nvfp4", "unknown"] } }).llm.openrouter_quantizations).toEqual(["int4", "nvfp4", "unknown"]);
  });

  it("refuses an openrouter_ignore entry that is not a list of slugs, naming where, keeps a well-formed one and defaults to none (inner#2217)", () => {
    const config = (ignore: unknown): ProviderConfigInput => ({ upstreams: llmUpstreams, media: { models: {} }, llm: { ...llm, openrouter_ignore: ignore } as unknown as ProviderConfigInput["llm"] });
    expect(problemsOf(config({ "deepseek/deepseek-v4-pro": "open-inference" }))).toEqual([expect.stringMatching(/^llm\.openrouter_ignore\.deepseek\/deepseek-v4-pro: /)]);
    expect(problemsOf(config({ "deepseek/deepseek-v4-pro": [""] }))).toEqual([expect.stringMatching(/^llm\.openrouter_ignore\.deepseek\/deepseek-v4-pro\.0: /)]);
    expect(parseProviderConfig(config({ "deepseek/deepseek-v4-pro": ["open-inference"] })).llm.openrouter_ignore).toEqual({ "deepseek/deepseek-v4-pro": ["open-inference"] });
    expect(parseProviderConfig({ upstreams: llmUpstreams, media: { models: {} }, llm }).llm.openrouter_ignore).toEqual({});
  });

  it("refuses an openrouter_prices_at that is not an ISO 8601 UTC time, naming where, and keeps a well-formed one", () => {
    const config = (at: string): ProviderConfigInput => ({ upstreams: llmUpstreams, media: { models: {} }, llm: { ...llm, openrouter_prices_at: at } });
    expect(problemsOf(config("November 8, 2026"))).toEqual([expect.stringMatching(/^llm\.openrouter_prices_at: /)]);
    expect(parseProviderConfig(config("2026-11-08T05:12:33.456Z")).llm.openrouter_prices_at).toBe("2026-11-08T05:12:33.456Z");
  });

  it("applies an llm override to the chat routes only", () => {
    const config = parseProviderConfig({ upstreams: llmUpstreams, media: { models: {} }, llm, routing: { llm: { "google/": { weights: { google: 1, openrouter: 0 } } } } });
    expect(order(config.llm.routes)).toEqual(["openrouter", "google"]);
    expect(order(config.llm.understand_routes)).toEqual(["openrouter", "google"]);
  });

  it("applies an understand override to the understand routes only", () => {
    const config = parseProviderConfig({ upstreams: llmUpstreams, media: { models: {} }, llm, routing: { understand: { "google/": { weights: { google: 0, openrouter: 1 } } } } });
    expect(order(config.llm.understand_routes)).toEqual(["google", "openrouter"]);
    expect(order(config.llm.routes)).toEqual(["google", "openrouter"]);
    const leaked = parseProviderConfig({ upstreams: llmUpstreams, media: { models: {} }, llm, routing: { understand: { "google/": { weights: { google: 1, openrouter: 0 } } } } });
    expect(order(leaked.llm.routes)).toEqual(["google", "openrouter"]);
  });

  describe("direct prices with effective dates", () => {
    const now = { input_cache_miss_per_mtok: 0.75, output_per_mtok: 3.75 };
    const later = { input_cache_miss_per_mtok: 1.5, output_per_mtok: 7.5 };
    const load = (entries: unknown[]): ProviderConfigInput => ({ upstreams: llmUpstreams, media: { models: {} }, llm: { ...llm, prices: { "google/gemini-3.8-flash": entries } } as unknown as ProviderConfigInput["llm"] });
    const refusal = (entries: unknown[]): unknown => {
      try {
        createProvider({ config: load(entries), keyOf: () => undefined, llmMaxRetries: 0, cleanText: (t) => t });
        return undefined;
      } catch (error) {
        return error;
      }
    };

    it("loads a price that changes on a stated date", () => {
      expect(problemsOf(load([now, { ...later, from: "2027-01-01T00:00:00Z" }]))).toEqual([]);
    });

    it("refuses a first price with a date, naming where, so a listed model always has a price in effect", () => {
      const error = refusal([{ ...now, from: "2027-01-01T00:00:00Z" }]);
      expect(error).toBeInstanceOf(ProviderConfigError);
      expect((error as ProviderConfigError).problems).toEqual([expect.stringMatching(/^llm\.prices\.google\/gemini-3\.8-flash\.0: .*from/)]);
    });

    it("loads a price above an input size, on the first price and on a dated one", () => {
      const long_context = { above_input_tokens: 272_000, price: later };
      expect(problemsOf(load([{ ...now, long_context }, { ...later, from: "2027-01-01T00:00:00Z", long_context }]))).toEqual([]);
    });

    it.each([
      ["no size", { price: later }],
      ["a size of 0", { above_input_tokens: 0, price: later }],
      ["no price", { above_input_tokens: 272_000 }],
      ["a price of its own above another size", { above_input_tokens: 272_000, price: { ...later, long_context: { above_input_tokens: 500_000, price: later } } }],
    ])("refuses a price above an input size with %s, naming the model", (_name, long_context) => {
      expect((refusal([{ ...now, long_context }]) as ProviderConfigError).problems).toEqual([expect.stringMatching(/^llm\.prices\.google\/gemini-3\.8-flash\.0\.long_context/)]);
    });

    it("refuses a later price without a date, naming where", () => {
      const error = refusal([now, later]);
      expect(error).toBeInstanceOf(ProviderConfigError);
      expect((error as ProviderConfigError).problems).toEqual([expect.stringMatching(/^llm\.prices\.google\/gemini-3\.8-flash\.1\.from: /)]);
    });

    it("refuses dates that do not ascend, naming the model", () => {
      const error = refusal([now, { ...later, from: "2027-01-01T00:00:00Z" }, { ...later, from: "2027-01-01T00:00:00Z" }]);
      expect(error).toBeInstanceOf(ProviderConfigError);
      expect((error as ProviderConfigError).problems).toEqual([expect.stringMatching(/google\/gemini-3\.8-flash.*ascend/)]);
    });

    it("refuses an empty price list and a date that is not an ISO 8601 UTC time", () => {
      expect(refusal([])).toBeInstanceOf(ProviderConfigError);
      expect(refusal([now, { ...later, from: "January 1, 2027" }])).toBeInstanceOf(ProviderConfigError);
    });

    describe("an off-peak discount", () => {
      const window = { days: [1, 2, 3, 4, 5], from: "01:00", to: "04:00" };
      const offPeak = (extra: Record<string, unknown>): Record<string, unknown> => ({ factor: 0.5, peak_utc: [window], ...extra });

      it("loads one on the first price and on a dated one, holidays optional", () => {
        expect(problemsOf(load([{ ...now, off_peak: offPeak({}) }, { ...later, from: "2027-01-01T00:00:00Z", off_peak: offPeak({ holidays: ["2027-01-01"] }) }]))).toEqual([]);
      });

      it.each([
        ["a factor of 0", offPeak({ factor: 0 })],
        ["a factor above 1", offPeak({ factor: 1.5 })],
        ["a malformed time", offPeak({ peak_utc: [{ ...window, from: "1:00" }] })],
        ["a day past Saturday", offPeak({ peak_utc: [{ ...window, days: [7] }] })],
        ["a window with no days", offPeak({ peak_utc: [{ ...window, days: [] }] })],
        ["no window", offPeak({ peak_utc: [] })],
        ["a malformed holiday", offPeak({ holidays: ["2027-1-1"] })],
        ["a window whose from is its to", offPeak({ peak_utc: [{ ...window, to: "01:00" }] })],
        ["a window whose from is after its to", offPeak({ peak_utc: [{ ...window, from: "10:00", to: "06:00" }] })],
      ])("refuses %s, naming the model", (_name, off_peak) => {
        const error = refusal([{ ...now, off_peak }]);
        expect(error).toBeInstanceOf(ProviderConfigError);
        expect((error as ProviderConfigError).problems).toEqual([expect.stringContaining("google/gemini-3.8-flash")]);
      });
    });
  });

  it("refuses an understand override naming a prefix no understand route has", () => {
    const found = problemsOf({ upstreams: llmUpstreams, media: { models: {} }, llm, routing: { understand: { "deepseek/": { weights: { openrouter: 0 } } } } });
    expect(found).toEqual([expect.stringContaining("deepseek/")]);
  });
});
