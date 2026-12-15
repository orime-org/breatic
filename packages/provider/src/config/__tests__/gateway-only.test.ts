// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { deploymentKeySet } from "../../keys.js";
import { vendorRefusal } from "../../pricing/estimate.js";
import { assertBindsCatalog, candidatesOf, parseProviderConfig, ProviderConfigError, type ProviderConfigInput } from "../schema.js";
import { shipped } from "./shipped.js";

const pricing = { kind: "formula", base_price: 10_000, formula: "", discount_rate: 100 };

/**
 * A configuration with the exclusive gateway, one reseller model and one model only the gateway serves (inner#2370).
 * @param stems - Fields of the gateway-only model to change.
 * @param gateway - Whether the gateway is declared.
 * @returns The raw configuration.
 */
function config(stems: Record<string, unknown> = {}, gateway = true): ProviderConfigInput {
  return {
    upstreams: {
      wavespeed: { kind: "wavespeed", base_url: "https://ws.test", key_env: "WS_KEY" },
      ...(gateway ? { orime: { kind: "orime", base_url: "https://gw.test/v1", key_env: "ORIME_API_KEY", exclusive: true as const } } : {}),
    },
    media: {
      models: {
        image: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/image", prompt_field: "prompt", pricing }] },
        stems: { gateway_only: true, upstreams: [], extra_steps: [{ kind: "suno_task", at: "before", for_param: "audio" }], ...stems },
      },
    },
  };
}

/**
 * The problems a configuration is refused with.
 * @param input - The raw configuration.
 * @returns Its problem lines, or none when it loads.
 */
function problemsOf(input: ProviderConfigInput): readonly string[] {
  try {
    parseProviderConfig(input);
    return [];
  } catch (error) {
    if (error instanceof ProviderConfigError) return error.problems;
    throw error;
  }
}

describe("a model only the gateway serves (inner#2370)", () => {
  it("is bound on the gateway alone, its own steps run on the gateway's step models", () => {
    const { models, exclusive } = parseProviderConfig(config());
    expect(models.stems).toEqual([]);
    expect(exclusive?.bindings.stems).toMatchObject({ upstream: "orime", model_id: "stems", passthrough: true });
    expect((exclusive?.bindings.stems?.extra_steps ?? []).map((s) => `${s.kind}:${s.endpoint}@${s.at}:${s.for_param ?? ""}`)).toEqual(["suno_task:suno-upload-task@before:audio"]);
  });

  it("has the gateway as its one candidate, unconfigured without the gateway's key, so the error names ORIME_API_KEY", () => {
    const parsed = parseProviderConfig(config());
    const without = candidatesOf(parsed, "stems", deploymentKeySet(parsed, () => undefined));
    expect(without).toEqual([{ upstream: "orime", weight: 0, configured: false, envVar: "ORIME_API_KEY" }]);
    const withKey = candidatesOf(parsed, "stems", deploymentKeySet(parsed, (name) => (name === "ORIME_API_KEY" ? "k" : undefined)));
    expect(withKey).toEqual([{ upstream: "orime", weight: 0, configured: true, envVar: "ORIME_API_KEY" }]);
  });

  it("is refused with a written binding, without a declared gateway, or with model-level steps on a model a reseller serves", () => {
    expect(problemsOf(config({ upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "x", pricing }] }))).toContain("stems: a gateway_only model is bound on the gateway alone; it writes no binding");
    expect(problemsOf(config({}, false))).toContain("stems: a gateway_only model needs an exclusive upstream, and none is declared");
    expect(problemsOf(config({ gateway_only: undefined }))).toContain("stems: extra_steps on the model are for a gateway_only model; a reseller's steps go on its binding");
  });

  it("passes the catalog check with no binding of its own", () => {
    const parsed = parseProviderConfig(config());
    expect(() => assertBindsCatalog(parsed, { models: [{ name: "stems", params: { audio: {} } }, { name: "image", params: {} }] })).not.toThrow();
  });
});

describe("Suno's limits, which the gateway alone reads (inner#2370)", () => {
  const { rejects } = parseProviderConfig(shipped());
  const refusal = (model: string, params: Record<string, unknown>, durations: Record<string, number[]> = {}): Promise<unknown> =>
    vendorRefusal(rejects[model] ?? [], { params, prompt: "", durations, placeholders: [], durationsMissing: [] });

  it.each(["suno-generate-song", "suno-cover"])("%s takes 5000 characters of lyrics and 1000 of style, one more of either refused", async (model) => {
    expect(await refusal(model, { lyrics: "a".repeat(5000), style: "b".repeat(1000) })).toBeUndefined();
    expect(await refusal(model, { lyrics: "a".repeat(5001) })).toMatchObject({ limit: { field: "lyrics", max: 5000 } });
    expect(await refusal(model, { style: "b".repeat(1001) })).toMatchObject({ limit: { field: "style", max: 1000 } });
  });

  it("covers a song of at most 8 minutes", async () => {
    expect(await refusal("suno-cover", { audio: "https://a.test/song.mp3" }, { audio: [480] })).toBeUndefined();
    expect(await refusal("suno-cover", { audio: "https://a.test/song.mp3" }, { audio: [481] })).toMatchObject({ limit: { field: "audio", max: 480 } });
  });
});
