// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { assertBindsCatalog, parseProviderConfig, ProviderConfigError, type CatalogShape, type MediaBinding, type ProviderConfigInput } from "../schema.js";

const pricing = { kind: "formula", base_price: 100000, formula: "", discount_rate: 100 };

const upstreams = {
  wavespeed: { kind: "wavespeed", base_url: "https://api.wavespeed.ai/api/v3", key_env: "WAVESPEED_API_KEY" },
  // A reseller of a kind that is not WaveSpeed's, standing in for any such upstream.
  reseller: { kind: "openrouter", base_url: "https://reseller.example/v1", key_env: "RESELLER_API_KEY" },
  openrouter: { kind: "openrouter", base_url: "https://openrouter.ai/api/v1", key_env: "OPENROUTER_API_KEY" },
};

/**
 * A binding of the test model; one to the reseller carries the api its kind needs.
 * @param upstream - The upstream.
 * @param weight - Its weight.
 * @param extra - Fields to add.
 * @returns The binding.
 */
function bind(upstream: string, weight: number, extra: Record<string, unknown> = {}): MediaBinding {
  return { upstream, weight, model_id: `${upstream}/m`, pricing, ...(upstream === "reseller" ? { api: "video" } : {}), ...extra };
}

/**
 * The problems loading one model's bindings reports.
 * @param bindings - The bindings.
 * @returns The problem lines; empty when it loads.
 */
function loadProblems(bindings: MediaBinding[]): readonly string[] {
  const raw: ProviderConfigInput = { upstreams, media: { models: { m: { upstreams: bindings } } } };
  try {
    parseProviderConfig(raw);
    return [];
  } catch (error) {
    if (error instanceof ProviderConfigError) return error.problems;
    throw error;
  }
}

/**
 * The problems the catalog check reports for one model.
 * @param bindings - The bindings.
 * @param params - The catalog params of the model.
 * @returns The problem lines; empty when it passes.
 */
function catalogProblems(bindings: MediaBinding[], params: CatalogShape["models"][number]["params"]): readonly string[] {
  const config = parseProviderConfig({ upstreams, media: { models: { m: { upstreams: bindings } } } });
  try {
    assertBindsCatalog(config, { models: [{ name: "m", params }] });
    return [];
  } catch (error) {
    if (error instanceof ProviderConfigError) return error.problems;
    throw error;
  }
}

describe("reseller bindings load", () => {
  it("loads reseller bindings that use fixed, drops, supported, as, item_fields and dotted fields", () => {
    expect(loadProblems([
      bind("wavespeed", 1, { params: { duration: { field: "duration" } } }),
      bind("reseller", 2, {
        fixed: { task: "extension" },
        params: {
          duration: { field: "duration", as: "string", supported: [5, 10] },
          voice: { field: "voice_setting.voice_id" },
          shots: { field: "multi_prompt", item_fields: { prompt: { field: "prompt" } } },
        },
        drops: { seed: { all_values: "the reseller derives its own seed; results differ only by sampling" }, web: [false] },
      }),
      bind("openrouter", 3, { api: "video", fixed: { "provider.only": ["vendor"] }, params: { duration: { field: "duration" } } }),
    ])).toEqual([]);
  });

  it("refuses output_field on a binding to an upstream that is not WaveSpeed", () => {
    expect(loadProblems([bind("openrouter", 4, { api: "video", output_field: "video" })])).toEqual([expect.stringMatching(/m.*openrouter.*output_field/)]);
  });

  it("loads an OpenRouter binding of each api, a music one with the prompt_field its message is written from", () => {
    expect(loadProblems([bind("openrouter", 4, { api: "video" })])).toEqual([]);
    expect(loadProblems([bind("openrouter", 4, { api: "music", prompt_field: "prompt" })])).toEqual([]);
  });

  it("refuses an OpenRouter binding without api, and a music one without prompt_field, naming model and upstream", () => {
    expect(loadProblems([bind("openrouter", 4)])).toEqual([expect.stringMatching(/m.*openrouter.*no api/)]);
    expect(loadProblems([bind("openrouter", 4, { api: "music" })])).toEqual([expect.stringMatching(/m.*openrouter.*prompt_field/)]);
  });

  it("refuses api on a binding to an upstream that is not OpenRouter", () => {
    expect(loadProblems([bind("wavespeed", 1, { api: "image" })])).toEqual([expect.stringMatching(/m.*wavespeed.*an api/)]);
  });

  it("refuses a fixed field that a param or the prompt also writes, or that is a prefix of a dotted param field", () => {
    expect(loadProblems([bind("reseller", 2, { fixed: { duration: "5" }, params: { duration: { field: "duration" } } })])).toEqual([
      expect.stringMatching(/m.*reseller.*duration/),
    ]);
    expect(loadProblems([bind("reseller", 2, { fixed: { prompt: "x" }, prompt_field: "prompt" })])).toEqual([expect.stringMatching(/m.*reseller.*prompt/)]);
    expect(loadProblems([bind("reseller", 2, { fixed: { voice_setting: { speed: 1 } }, params: { voice: { field: "voice_setting.voice_id" } } })])).toEqual([
      expect.stringMatching(/m.*reseller.*voice_setting/),
    ]);
  });

  it("loads two params that write one field", () => {
    expect(loadProblems([bind("wavespeed", 1, { params: { mode: { field: "mode" }, auto_mode: { field: "mode", values: { true: "auto" }, absent_value: false } } })])).toEqual([]);
  });

  it("refuses a pricing formula that reads a dotted field as a bare path, and loads one that names it in backquotes", () => {
    const formula = '{"total_price": base_price * voice_setting.speed}';
    expect(loadProblems([bind("reseller", 2, { params: { speed: { field: "voice_setting.speed" } }, pricing: { ...pricing, formula } })])).toEqual([
      expect.stringMatching(/m.*reseller.*voice_setting\.speed/),
    ]);
    const quoted = '{"total_price": base_price * `voice_setting.speed`}';
    expect(loadProblems([bind("reseller", 2, { params: { speed: { field: "voice_setting.speed" } }, pricing: { ...pricing, formula: quoted } })])).toEqual([]);
  });

  it("reads a dotted field by its whole name: quoted beside another's name it is no bare path, bare beside its own quoted one it is", () => {
    const params = { speed: { field: "voice_setting.speed" }, ratio: { field: "voice_setting.speed_ratio" } };
    const longer = '{"total_price": base_price * `voice_setting.speed_ratio`}';
    expect(loadProblems([bind("reseller", 2, { params, pricing: { ...pricing, formula: longer } })])).toEqual([]);
    const mixed = '{"total_price": `voice_setting.speed` * voice_setting.speed}';
    expect(loadProblems([bind("reseller", 2, { params, pricing: { ...pricing, formula: mixed } })])).toEqual([expect.stringMatching(/voice_setting\.speed/)]);
    expect(loadProblems([bind("reseller", 2, { params, rejects: [{ when: "`voice_setting.speed_ratio` > 2", reason: "r" }] })])).toEqual([]);
  });

  it("refuses an unknown as and a drops entry of the wrong shape", () => {
    expect(loadProblems([bind("reseller", 2, { params: { d: { field: "d", as: "boolean" } } })])).toHaveLength(1);
    expect(loadProblems([bind("reseller", 2, { drops: { seed: { all_values: "" } } })])).toHaveLength(1);
  });

  it("refuses a reseller drops wildcard on a param the WaveSpeed binding sends, naming model, upstream and param", () => {
    expect(loadProblems([
      bind("wavespeed", 1, { params: { seed: { field: "seed" } } }),
      bind("reseller", 2, { drops: { seed: "*" } }),
    ])).toEqual([expect.stringMatching(/m.*reseller.*seed/)]);
    expect(loadProblems([
      bind("wavespeed", 1, { drops: { seed: "*" } }),
      bind("reseller", 2, { drops: { seed: "*" } }),
    ])).toEqual([]);
  });

  it("refuses a reseller drops wildcard on a param a WaveSpeed step serves, naming model, upstream and param", () => {
    const rig = { kind: "rig", endpoint: "tripo3d/rig", at: "after", for_param: "rig_skeleton", optional: true, pricing };
    expect(loadProblems([
      bind("wavespeed", 1, { drops: { rig_skeleton: "*" }, extra_steps: [rig] }),
      bind("reseller", 2, { drops: { rig_skeleton: "*" } }),
    ])).toEqual([expect.stringMatching(/m.*reseller.*rig_skeleton/)]);
    expect(loadProblems([
      bind("wavespeed", 1, { drops: { rig_skeleton: "*" }, extra_steps: [rig] }),
      bind("reseller", 2, { drops: { rig_skeleton: [false] } }),
    ])).toEqual([]);
  });
});

describe("reseller bindings against the catalog", () => {
  const params: CatalogShape["models"][number]["params"] = {
    duration: { values: [5, 10, 15] },
    web: { values: [true, false] },
    seed: {},
    shots: { type: "items", fields: { prompt: { type: "text" }, duration: { values: [1, 2, 3] } } },
    voice_id: { remote_source: "voices" },
  };
  const everything = {
    params: { duration: { field: "duration" }, shots: { field: "multi_prompt", item_fields: { prompt: { field: "prompt" }, duration: { field: "duration" } } }, voice_id: { field: "voice" } },
    drops: { web: [false], seed: { all_values: "sampling only" } },
    voice_map: { voice_id: { Alicia: "alicia" } },
  };

  it("passes a binding that puts every catalog param in params or drops and maps voices", () => {
    expect(catalogProblems([bind("reseller", 2, everything)], params)).toEqual([]);
  });

  it("reports a catalog param a binding neither binds nor drops, and one it both binds and drops", () => {
    const missing = catalogProblems([bind("reseller", 2, { ...everything, drops: { web: [false] } })], params);
    expect(missing).toEqual([expect.stringMatching(/m.*reseller.*seed/)]);
    const both = catalogProblems([bind("reseller", 2, { ...everything, drops: { ...everything.drops, duration: [5] } })], params);
    // Every problem of the drop is named in one load: both bound and dropped, and a bare list of a real value.
    expect(both).toEqual([expect.stringMatching(/m.*reseller.*both binds and drops.*duration/), expect.stringMatching(/m.*reseller.*drops "duration".*equivalent/)]);
  });

  it("reports supported or drops values the param does not offer", () => {
    const found = catalogProblems([bind("reseller", 2, {
      ...everything,
      params: { ...everything.params, duration: { field: "duration", supported: [5, 20] } },
      drops: { web: ["maybe"], seed: { all_values: "sampling only" } },
    })], params);
    expect(found).toHaveLength(3);
    expect(found.some((p) => p.includes("duration") && p.includes("20"))).toBe(true);
    expect(found.some((p) => p.includes("web") && p.includes("maybe") && p.includes("does not offer"))).toBe(true);
    expect(found.some((p) => p.includes("web") && p.includes("equivalent"))).toBe(true);
  });

  it("reports item_fields on a param that is not a list of items, and a sub-field the catalog item does not have", () => {
    const found = catalogProblems([bind("reseller", 2, {
      ...everything,
      params: {
        ...everything.params,
        duration: { field: "duration", item_fields: { x: { field: "x" } } },
        shots: { field: "multi_prompt", item_fields: { prompt: { field: "prompt" }, camera: { field: "camera" } } },
      },
    })], params);
    expect(found).toHaveLength(2);
    expect(found.some((p) => p.includes("duration") && p.includes("item_fields"))).toBe(true);
    expect(found.some((p) => p.includes("shots") && p.includes("camera"))).toBe(true);
  });

  it("reports a reseller binding of a voices param without a voice_map, and leaves the WaveSpeed binding alone", () => {
    const found = catalogProblems([
      bind("wavespeed", 1, { ...everything, voice_map: undefined }),
      bind("reseller", 2, { ...everything, voice_map: undefined }),
    ], params);
    expect(found).toEqual([expect.stringMatching(/m.*reseller.*voice_id/)]);
  });
});

describe("extra steps against the upstream's adapter", () => {
  it("refuses an extra step kind the upstream's adapter does not speak, naming model, upstream and kind", () => {
    const step = (kind: string, at = "before"): Record<string, unknown> => ({ extra_steps: [{ kind, endpoint: "e", at, for_param: "p" }] });
    expect(loadProblems([bind("openrouter", 4, { api: "video", ...step("rig", "after") })])).toEqual([expect.stringMatching(/m.*openrouter.*rig/)]);
    expect(loadProblems([bind("openrouter", 4, { api: "video", ...step("upload_reference") })])).toEqual([expect.stringMatching(/m.*openrouter.*upload_reference/)]);
    expect(loadProblems([bind("wavespeed", 1, step("upload_reference"))])).toEqual([]);
    expect(loadProblems([bind("wavespeed", 1, { reused_by: "p", extra_steps: [{ kind: "speak", endpoint: "e", at: "after" }] })])).toEqual([]);
    expect(loadProblems([bind("wavespeed", 1, step("rig", "after"))])).toEqual([]);
  });
});
