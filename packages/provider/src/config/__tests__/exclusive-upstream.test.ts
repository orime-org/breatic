// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { parseProviderConfig, ProviderConfigError, type ProviderConfigInput } from "../schema.js";
import { shipped } from "./shipped.js";

const pricing = { kind: "formula", base_price: 10_000, formula: "", discount_rate: 100 };

/**
 * A configuration with an exclusive gateway, a reseller with steps, and an LLM route.
 * @param gateway - Fields of the gateway's declaration to change.
 * @returns The raw configuration.
 */
function config(gateway: Record<string, unknown> = {}): ProviderConfigInput {
  return {
    upstreams: {
      wavespeed: { kind: "wavespeed", base_url: "https://ws.test", key_env: "WS_KEY" },
      openrouter: { kind: "openrouter", base_url: "https://or.test/api/v1", key_env: "OR_KEY" },
      orime: { kind: "orime", base_url: "https://gw.test/v1", key_env: "ORIME_API_KEY", exclusive: true, price_refresh_ms: 600_000, ...gateway },
    },
    media: {
      models: {
        song: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "mureka-ai/generate-song",
            prompt_field: "prompt",
            params: { song: { field: "reference_id" }, melody: { field: "melody_id" }, vocal: { field: "vocal_id" } },
            extra_steps: [
              { kind: "upload_reference", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "song", pricing },
              { kind: "upload_melody", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "melody", pricing },
              { kind: "vocal", endpoint: "mureka-ai/vocal-clone", at: "before", for_param: "vocal", pricing },
            ],
            pricing,
          }],
        },
        clone: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "minimax/voice-clone",
            params: { audio: { field: "audio" } },
            extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after", pricing }],
            reused_by: "audio",
            pricing,
          }],
        },
        tripo: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "tripo3d/text-to-3d",
            prompt_field: "prompt",
            params: { rig_skeleton: { field: "rig" } },
            extra_steps: [{ kind: "rig", endpoint: "tripo3d/rig", at: "after", for_param: "rig_skeleton", pricing }],
            pricing,
          }],
        },
        image: {
          upstreams: [
            { upstream: "wavespeed", weight: 1, model_id: "vendor/image", prompt_field: "prompt", pricing },
            { upstream: "openrouter", weight: 2, model_id: "vendor/image", api: "image", prompt_field: "prompt", pricing },
          ],
        },
      },
    },
    llm: { routes: [{ prefix: "", upstreams: [{ upstream: "openrouter", weight: 0 }] }] },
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

describe("an exclusive upstream (inner#2339)", () => {
  it("binds every media model on the gateway by our own model id, our params passed through as they are", () => {
    const { exclusive } = parseProviderConfig(config());
    expect(exclusive?.upstream).toBe("orime");
    expect(exclusive?.priceRefreshMs).toBe(600_000);
    expect(Object.keys(exclusive?.bindings ?? {}).sort()).toEqual(["clone", "image", "song", "tripo"]);
    expect(exclusive?.bindings.image).toMatchObject({ upstream: "orime", model_id: "image", passthrough: true, prompt_field: "prompt" });
  });

  it("keeps the gateway's bindings out of the configured bindings every other reader takes the bound upstreams from", () => {
    const { models } = parseProviderConfig(config());
    expect(Object.entries(models).filter(([, bindings]) => bindings.some((b) => b.upstream === "orime")).map(([name]) => name)).toEqual([]);
  });

  it("runs each extra step on the gateway's step model of its kind, in the order and place the reseller runs it", () => {
    const { exclusive } = parseProviderConfig(config());
    const steps = (model: string): string[] => (exclusive?.bindings[model]?.extra_steps ?? []).map((s) => `${s.kind}:${s.endpoint}@${s.at}:${s.for_param ?? ""}`);
    expect(steps("song")).toEqual([
      "upload_reference:mureka-upload-reference@before:song",
      "upload_melody:mureka-upload-melody@before:melody",
      "vocal:mureka-vocal-clone@before:vocal",
    ]);
    expect(steps("clone")).toEqual(["speak:minimax-speech-2.8-hd@after:"]);
    expect(steps("tripo")).toEqual(["rig:tripo-rig@after:rig_skeleton"]);
    expect(steps("image")).toEqual([]);
  });

  it("keeps a voice clone's reuse, so a cloned voice still skips the model's own call", () => {
    const { exclusive } = parseProviderConfig(config());
    expect(exclusive?.bindings.clone?.reused_by).toBe("audio");
    expect(exclusive?.bindings.image?.reused_by).toBeUndefined();
  });

  it("is absent when no upstream is exclusive", () => {
    const input = config();
    const { orime: _orime, ...rest } = input.upstreams;
    expect(parseProviderConfig({ ...input, upstreams: rest }).exclusive).toBeUndefined();
  });

  it("refuses a second exclusive upstream", () => {
    const input = config();
    const twice = { ...input, upstreams: { ...input.upstreams, other: { kind: "orime", base_url: "https://gw2.test/v1", key_env: "OTHER_KEY", exclusive: true as const } } };
    expect(problemsOf(twice)).toContain('upstreams "orime" and "other" are both exclusive; at most one upstream is');
  });

  it("refuses an exclusive upstream whose kind cannot carry every call: media, LLM, understanding and the Messages relay", () => {
    expect(problemsOf(config({ kind: "wavespeed" }))).toEqual([
      'upstream "orime" is exclusive, so its kind must speak media, LLM, understand and Messages calls; kind "wavespeed" speaks no LLM, understand or Messages call',
    ]);
  });

  it("refuses a price refresh on an upstream that is not exclusive", () => {
    const input = config();
    const priced = { ...input, upstreams: { ...input.upstreams, wavespeed: { kind: "wavespeed", base_url: "https://ws.test", key_env: "WS_KEY", price_refresh_ms: 1000 } } };
    expect(problemsOf(priced)).toContain('upstream "wavespeed" sets price_refresh_ms, which only the exclusive upstream reads');
  });

  it("refuses binding a model on the exclusive upstream by hand, in a media file or an LLM route", () => {
    const input = config();
    const media = { ...input, media: { models: { ...input.media.models, hand: { upstreams: [{ upstream: "orime", weight: 1, model_id: "hand", pricing }] } } } };
    expect(problemsOf(media)).toContain('hand: upstream "orime" is exclusive; its bindings are generated, never written');
    const llm = { ...input, llm: { routes: [{ prefix: "", upstreams: [{ upstream: "orime", weight: 0 }] }] } };
    expect(problemsOf(llm)).toContain('LLM route "": upstream "orime" is exclusive; its calls are routed to it, never listed');
  });

  it("is declared in the shipped configuration: the official gateway, read from ORIME_API_KEY, its prices read again every ten minutes", () => {
    const { upstreams, exclusive } = parseProviderConfig(shipped());
    expect(upstreams.orime).toEqual({ kind: "orime", base_url: "https://token.orime.ai/v1", key_env: "ORIME_API_KEY", exclusive: true, price_refresh_ms: 600_000 });
    expect(exclusive?.upstream).toBe("orime");
  });

  it("binds every shipped media model on the gateway", () => {
    const { models, exclusive } = parseProviderConfig(shipped());
    expect(Object.keys(exclusive?.bindings ?? {}).sort()).toEqual(Object.keys(models).sort());
  });
});
