// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBody } from "../../media/body.js";
import { estimateCost, rejectedInput, type EstimateInput, type RejectedInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { droppedValues, type MediaBinding } from "../schema.js";
import { catalog, disjuncts, resolvedParams, shipped, directKeys } from "./shipped.js";

/**
 * The reseller each catalog model is bound to besides WaveSpeed and its id there: on OpenRouter
 * when its public lists serve it and its price can be written from what they state
 * (2026-11-27, inner#2160).
 */
const RESELLERS: Readonly<Record<string, { openrouter?: string }>> = {
  "mureka-v9.5-generate-song": {},
  "mureka-v9.5-generate-bgm": {},
  "lyria-3-pro-music": { openrouter: "google/lyria-3-pro-preview" },
  "minimax-music-cover": {},
  "sonilo-video-to-music": {},
  "sfx-1.6-text-to-audio": {},
  "sonilo-sfx-v1": {},
  "hunyuan-video-foley": {},
  "vocal-remover": {},
  // Seed Audio 1.5 (inner#2082): stem separation only on OpenRouter, dubbing only on WaveSpeed.
  "seed-audio-1.5-video-to-audio": { openrouter: "bytedance-seed/seed-audio-1-5" },
  "seed-audio-1.5-stem-separation": { openrouter: "bytedance-seed/seed-audio-1-5" },
  "gpt-image-2.6-sunburst-text-to-image": { openrouter: "openai/gpt-image-2.6-sunburst" },
  "gpt-image-2.6-flare-text-to-image": { openrouter: "openai/gpt-image-2.6-flare" },
  "grok-imagine-image-v2.0-text-to-image": { openrouter: "x-ai/grok-imagine-image-2.0" },
  "nano-banana-2": { openrouter: "google/gemini-3.1-flash-image" },
  "nano-banana-3-text-to-image": { openrouter: "google/gemini-nano-banana-3" },
  "nano-banana-3-edit": { openrouter: "google/gemini-nano-banana-3" },
  "nano-banana-2-relight": { openrouter: "google/gemini-3.1-flash-image" },
  "nano-banana-2-quick-edit": { openrouter: "google/gemini-3.1-flash-image" },
  "riverflow-2.0-pro-text-to-image": { openrouter: "sourceful/riverflow-v2-pro" },
  "krea-v2-large-text-to-image": { openrouter: "krea/krea-2-large" },
  "ideogram-v3-quality": {},
  "seedream-v5.5-text-to-image": { openrouter: "bytedance-seed/seedream-5-5" },
  "recraft-v4-style-text-to-image": { openrouter: "recraft/recraft-v4-styles" },
  "gpt-image-2.6-sunburst-edit": { openrouter: "openai/gpt-image-2.6-sunburst" },
  "gpt-image-2.6-flare-edit": { openrouter: "openai/gpt-image-2.6-flare" },
  "muse-image-2-text-to-image": { openrouter: "meta/muse-image-2" },
  "muse-image-2-edit": { openrouter: "meta/muse-image-2" },
  "nano-banana-pro-edit-ultra": { openrouter: "google/gemini-3-pro-image" },
  "seedream-v5.5-edit": { openrouter: "bytedance-seed/seedream-5-5" },
  "qwen-image-edit-multiple-angles": {},
  "pro-upscaler": {},
  "bria-remove-background": {},
  "bria-genfill": {},
  "bria-eraser": {},
  "bria-extract-object": {},
  "clarity-flux-upscaler": {},
  "bria-increase-resolution": {},
  "seedream-v5.5-layer-decomposition": {},
  "seedream-v5.5-panorama": { openrouter: "bytedance-seed/seedream-5-5" },
  "gpt-image-2.6-sunburst-panorama": { openrouter: "openai/gpt-image-2.6-sunburst" },
  "gpt-image-2.6-flare-panorama": { openrouter: "openai/gpt-image-2.6-flare" },
  "gpt-image-2.6-sunburst-seam-repair": { openrouter: "openai/gpt-image-2.6-sunburst" },
  "seedream-v5.0-lite-edit-sequential": {},
  "seedream-v4.5-edit": { openrouter: "bytedance-seed/seedream-4.5" },
  "tripo-h3.1-t23d": {},
  "tripo-h3.1-i23d": {},
  "tripo-h3.1-multiview": {},
  "realtime-tts-2": {},
  "gemini-3.8-flash-text-to-speech": { openrouter: "google/gemini-3.8-flash-tts" },
  "minimax-speech-2.8-hd": {},
  "elevenlabs-v3": { openrouter: "elevenlabs/eleven-v3" },
  "qwen3-tts-voice-design": {},
  "seed-audio-1.5": { openrouter: "bytedance-seed/seed-audio-1-5" },
  "seed-tts-3.0": { openrouter: "bytedance-seed/seed-tts-3-0" },
  "minimax-voice-clone": {},
  // WaveSpeed alone serves Chatterbox (inner#2478).
  "chatterbox-speech-to-speech": {},
  // OpenRouter has no prompt-expansion field and Alibaba rewrites by default (prompt_extend true); WaveSpeed does not (inner#1859, inner#2160).
  "wan-3.0-text-to-video": {},
  "seedance-2.5-text-to-video": { openrouter: "bytedance/seedance-2.5" },
  "minimax-h3-text-to-video": {},
  // WaveSpeed only: Kling 4.0 is added on WaveSpeed alone (inner#2037).
  "kling-v4.0-text-to-video": {},
  // WaveSpeed only: Kling 4.0 Flash and MAGI-2 are added on WaveSpeed alone (inner#2082), and MAGI-2.5 (inner#2512).
  "kling-v4.0-flash-text-to-video": {},
  "magi-2-text-to-video": {},
  "magi-2.5-text-to-video": {},
  // Seedance 2.0 Fast and Seedance 2.5 Flash on OpenRouter as well (inner#2037).
  "seedance-2.0-fast-text-to-video": { openrouter: "bytedance/seedance-2.0-fast" },
  "seedance-2.5-flash-text-to-video": { openrouter: "bytedance/seedance-2.5-flash" },
  "minimax-h3-image-to-video": {},
  "wan-3.0-image-to-video": {},
  "seedance-2.5-image-to-video": { openrouter: "bytedance/seedance-2.5" },
  "seedance-2.0-fast-image-to-video": { openrouter: "bytedance/seedance-2.0-fast" },
  "seedance-2.5-flash-image-to-video": { openrouter: "bytedance/seedance-2.5-flash" },
  // Seedance 2.6 on OpenRouter as well; 2.6 Flash on WaveSpeed alone, OpenRouter has none (inner#2428).
  "seedance-2.6-text-to-video": { openrouter: "bytedance/seedance-2.6" },
  "seedance-2.6-image-to-video": { openrouter: "bytedance/seedance-2.6" },
  "seedance-2.6-flash-text-to-video": {},
  "seedance-2.6-flash-image-to-video": {},
  "kling-v4.0-image-to-video": {},
  "kling-v4.0-flash-image-to-video": {},
  "magi-2-image-to-video": {},
  "magi-2.5-image-to-video": {},
  "wan-2.2-animate-2": {},
  "dreamactor-v2": {},
  "minimax-h3-reference-to-video": {},
  "wan-3.0-reference-to-video": {},
  "happyhorse-1.1-reference-to-video": { openrouter: "alibaba/happyhorse-1.1" },
  "kling-v4.0-reference-to-video": {},
  "kling-v4.0-flash-reference-to-video": {},
  "magi-2-reference-to-video": {},
  "magi-2.5-reference-to-video": {},
  "flux-3-start-end-to-video": { openrouter: "black-forest-labs/flux-3-video" },
  "seedance-2.5-video-extend": {},
  "wan-3.0-video-edit": {},
  "seedance-2.5-flash-motion-control": {},
  "omnihuman-1.5": {},
  "seedance-2.5-talking-avatar": {},
  "happywan-text-to-video": { openrouter: "alibaba/happywan" },
  "happywan-image-to-video": { openrouter: "alibaba/happywan" },
  "happywan-reference-to-video": { openrouter: "alibaba/happywan" },
  "happywan-motion-control": {},
  // Kling 4.5 Preview on WaveSpeed alone (inner#2425); Muse Video 2 on WaveSpeed and OpenRouter, image-to-video on WaveSpeed alone (inner#2438).
  "kling-v4.5-preview-text-to-video": {},
  "kling-v4.5-preview-image-to-video": {},
  "muse-video-2-text-to-video": { openrouter: "meta/muse-video-2" },
  "muse-video-2-image-to-video": {},
  "muse-video-2-reference-to-video": { openrouter: "meta/muse-video-2" },
  // PixVerse V7 on WaveSpeed alone (inner#2425).
  "pixverse-v7-text-to-video": {},
  "pixverse-v7-image-to-video": {},
  "pixverse-v7-reference-to-video": {},
  "happywan-talking-avatar": {},
  "sync-lipsync-3": {},
  // inner#1306 batch 6 video tools (inner#2048): WaveSpeed only.
  "sam3-video-rle": {},
  "bria-fibo-video-background-remover": {},
  "bria-video-eraser-mask": {},
  "wan-2.1-14b-vace": {},
  "infinitetalk-video-to-video": {},
  "infinitetalk-multi": {},
  "sync-react-1": {},
  "ltx-2.3-lipsync": {},
  // Both resellers default noise_scale to 0.1, and WaveSpeed states no noise level (inner#1859).
  "seedvr2-video": {},
  "rife-interpolation": {},
  "video-restorer": {},
  "flashvsr": {},
  "flux-3-video-upscale": { openrouter: "black-forest-labs/flux-video-upscale" },
  "p-video-replace": {},
  "seed-audio-1.5-video-dubbing": {},
};

const config = shipped();
const catalogModels = new Map(catalog().models.map((m) => [m.name, m]));
// A model only our gateway serves has no reseller (inner#2370): its vendor limits are read on the gateway alone.
const models = Object.fromEntries(Object.entries(config.media.models).filter(([, model]) => model.gateway_only !== true));

/** What a condition names besides params: JSONata's operators and literals, `get_duration` and its keyword args. */
const CONDITION_WORDS = new Set(["and", "or", "not", "in", "true", "false", "null", "get_duration", "min", "max", "total"]);

/** A sample source url. */
const URL_A = "https://a/x.mp4";

/** Every `from` a model's vendor limits carry, in epoch ms. */
const FROMS = Object.values(models).flatMap(({ rejects }) => (rejects ?? []).flatMap(({ from }) => (from === undefined ? [] : [Date.parse(from)])));
/** The moment every row is judged at: after every dated vendor limit took effect, so each is in force. */
const JUDGED_AT = Math.max(Date.now(), ...FROMS.map((from) => from + 86_400_000));

/**
 * One model's binding on one upstream.
 * @param model - Our model.
 * @param upstream - The upstream.
 * @returns The binding, if any.
 */
const bindingOf = (model: string, upstream: string): MediaBinding | undefined =>
  models[model]?.upstreams.find((b) => b.upstream === upstream);

describe("a run as the application resolves it", () => {
  const tripo = catalogModels.get("tripo-h3.1-t23d")!;

  it("fills the defaults and leaves out a blank param and one whose condition does not hold", () => {
    const params = resolvedParams(tripo, { face_limit: "" });
    expect(params).toMatchObject({ texture: true, pbr: true, texture_quality: "standard", texture_version: "v3.0", export_uv: true });
    expect(params).not.toHaveProperty("face_limit");
    expect(params).not.toHaveProperty("delight");
  });

  it("applies forced values until nothing changes, then drops what they switch off", () => {
    const parts = resolvedParams(tripo, { generate_parts: true, auto_size: true });
    expect(parts).toMatchObject({ generate_parts: true, texture: false, pbr: false });
    for (const name of ["texture_quality", "texture_version", "delight", "auto_size"]) expect(parts).not.toHaveProperty(name);
    expect(resolvedParams(tripo, { texture: false })).toMatchObject({ texture: true, pbr: true });
    expect(resolvedParams(tripo, { texture_quality: "fast" })).toMatchObject({ texture_version: "v3.5", delight: true });
  });
});

describe("the reseller upstreams", () => {
  it("lists every catalog model", () => {
    // A gateway_only model (a Seedance 2.5 final, inner#2410) is served by no reseller.
    expect(Object.keys(RESELLERS).sort()).toEqual(Object.keys(models).filter((m) => models[m]!.gateway_only !== true).sort());
  });

  it.each(Object.entries(RESELLERS))("binds %s on exactly the resellers that serve it, OpenRouter after every other upstream", (model, expected) => {
    const openrouter = bindingOf(model, "openrouter");
    expect(openrouter?.model_id).toBe(expected.openrouter);
    const others = models[model]!.upstreams.filter((b) => b.upstream !== "openrouter").map((b) => b.weight);
    if (openrouter !== undefined) expect(openrouter.weight).toBeGreaterThan(Math.max(...others));
  });
});

describe("the reseller bindings that serve only part of a model, or always send a field", () => {
  it.each(["wavespeed", "openrouter"])("names HappyHorse 1.1 reference images on %s as [Image n]", (upstream) => {
    expect(bindingOf("happyhorse-1.1-reference-to-video", upstream)?.mentions).toEqual({ images: "[Image {n}]" });
  });

  it.each([["wavespeed", "images"]])("sends Tripo H3.1's views on %s in its own list, front, left, back, right", (upstream, field) => {
    const views = ["https://a/front.png", "https://a/left.png", "https://a/back.png", "https://a/right.png"];
    expect(buildBody(bindingOf("tripo-h3.1-multiview", upstream)!, { prompt: "", params: { images: views } })[field]).toEqual(views);
  });
});

describe("the limits a reseller states beyond its schema", () => {
  const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: JUDGED_AT });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A run as the application prepares it.
   * @param input - What differs from an empty run.
   * @returns The run.
   */
  const run = (input: Partial<EstimateInput>): EstimateInput => ({ params: {}, prompt: "", durations: {}, placeholders: [], durationsMissing: [], ...input });

  /**
   * What an upstream refuses of a run of a model.
   * @param model - The model.
   * @param upstream - The upstream.
   * @param input - The run.
   * @returns What it refuses, if anything.
   */
  const refused = (model: string, upstream: string, input: Partial<EstimateInput>): ReturnType<typeof rejectedInput> => rejectedInput(provider.pricingRules(model), upstream, run(input));

  it.each(["openrouter"])("counts a HappyHorse prompt on %s as it is sent, each reference written the upstream's way", async (upstream) => {
    const reference = { images: ["https://a/1.png"] };
    // "[Image 1]" is 9 characters: 4991 of them make the vendor's 5000 exactly, where the raw 16-character placeholder would make 5007.
    expect(await refused("happyhorse-1.1-reference-to-video", upstream, { prompt: `${"x".repeat(4991)}{{ref:images:1}}`, params: reference })).toBeUndefined();
    expect(await refused("happyhorse-1.1-reference-to-video", upstream, { prompt: `${"x".repeat(4992)}{{ref:images:1}}`, params: reference })).toMatchObject({ limit: { field: "prompt", max: 5000 } });
  });

  it("says how long a refused prompt is as the limit counted it, each reference written the upstream's way (inner#2160)", async () => {
    // WaveSpeed writes {{ref:images:1}} as "[Image 1]": 4995 + 9 characters break the vendor's 5000.
    expect(await refused("happyhorse-1.1-reference-to-video", "wavespeed", { prompt: `${"x".repeat(4995)}{{ref:images:1}}`, params: { images: ["https://a/1.png"] } }))
      .toMatchObject({ limit: { field: "prompt", measure: "characters", max: 5000 }, size: 5004 });
    // Its Chinese characters are counted as its limit counts them: the Han ideographs alone.
    expect(await refused("happyhorse-1.1-reference-to-video", "wavespeed", { prompt: `${"狐".repeat(2501)} fox`, params: { images: ["https://a/1.png"] } }))
      .toMatchObject({ limit: { field: "prompt", measure: "chinese_characters", max: 2500 }, size: 2501 });
    // A count of another field is not the prompt's length.
    const lyrics = await refused("mureka-v9.5-generate-song", "wavespeed", { prompt: "a song", params: { lyrics: "x".repeat(5001) } });
    expect(lyrics).toMatchObject({ limit: { field: "lyrics" } });
    expect(lyrics).not.toHaveProperty("size");
  });

  it("limits each param a binding drops at listed values to those values", () => {
    const wrong: string[] = [];
    for (const [model, { upstreams }] of Object.entries(models)) {
      const rules = provider.pricingRules(model).upstreams as { upstream: string; limits?: Record<string, unknown[]> }[];
      for (const binding of upstreams) {
        for (const [param, drop] of Object.entries(binding.drops ?? {})) {
          const values = droppedValues(drop);
          if (values === undefined) continue;
          const limit = rules.find((r) => r.upstream === binding.upstream)?.limits?.[param];
          if (JSON.stringify(limit) !== JSON.stringify(values)) wrong.push(`${model} on ${binding.upstream}: ${param} limited to ${JSON.stringify(limit)}, drop lists ${JSON.stringify(values)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  /** Rows' runs resolved without the catalog's forces: runs the application never sends, which provider, standing alone, can still be given. */
  const UNFORCED = new WeakSet<Partial<EstimateInput>>();

  /**
   * Mark a row's run to be resolved without the catalog's forces, so a vendor limit the forces keep away is still reached.
   * @param input - The row's run.
   * @returns The same run, marked.
   */
  const unforced = (input: Partial<EstimateInput>): Partial<EstimateInput> => {
    UNFORCED.add(input);
    return input;
  };

  /**
   * A row's run: the row's params resolved over the catalog's defaults and forces (`resolvedParams`), or over the
   * defaults alone for a run marked `unforced`.
   * @param model - The model.
   * @param input - The row's run.
   * @returns The run.
   */
  const withDefaults = (model: string, input: Partial<EstimateInput>): Partial<EstimateInput> => {
    const entry = catalogModels.get(model)!;
    return { ...input, params: resolvedParams(UNFORCED.has(input) ? { params: entry.params } : entry, input.params ?? {}) };
  };

  // Each row: model, upstream, a run the upstream's own words refuse beyond the model vendor's, the nearest run it takes
  // (each sent with the catalog's defaults), and words of the reason; every binding reject has one.
  const STATED: [string, string, Partial<EstimateInput>, Partial<EstimateInput>, string][] = [
    ["krea-v2-large-text-to-image", "wavespeed", { prompt: "x".repeat(5001) }, { prompt: "x".repeat(5000) }, "5000"],
    ["flux-3-video-upscale", "wavespeed", { params: { video: URL_A, upscale_factor: 1.4 }, durations: { video: [5] } }, { params: { video: URL_A, upscale_factor: 1.5 }, durations: { video: [5] } }, "1.5x to 5x"],
    ["flux-3-video-upscale", "wavespeed", { prompt: "x".repeat(12001), params: { video: URL_A, creativity: 0 } }, { prompt: "x".repeat(12000), params: { video: URL_A, creativity: 0 } }, "12000"],
    // inner#2504: a prompt adds detail only where the upstream reads it.
    ["flux-3-video-upscale", "wavespeed", { prompt: "sharper leaves", params: { video: URL_A, creativity: 1 } }, { prompt: "sharper leaves", params: { video: URL_A, creativity: 0 } }, "ignores"],
    ["lyria-3-pro-music", "wavespeed", { prompt: "x".repeat(20001) }, { prompt: "x".repeat(20000) }, "20000"],
    ["magi-2-text-to-video", "wavespeed", { prompt: "x".repeat(15001) }, { prompt: "x".repeat(15000) }, "15000"],
    // Muse Image 2 on OpenRouter (inner#2438): no size field, so only an edit of one image keeps its shape.
    ["muse-image-2-edit", "openrouter", { prompt: "a fox", params: { images: [URL_A, URL_A], aspect_ratio: "auto", resolution: "2k" } }, { prompt: "a fox", params: { images: [URL_A], aspect_ratio: "auto", resolution: "2k" } }, "several input images"],
    // Muse Video 2 on WaveSpeed (inner#2438): its pages cap the prompt at 10,000 characters, image to video at 9,900.
    ["muse-video-2-text-to-video", "wavespeed", { prompt: "x".repeat(10001) }, { prompt: "x".repeat(10000) }, "10000"],
    ["muse-video-2-image-to-video", "wavespeed", { prompt: "x".repeat(9901), params: { image: URL_A } }, { prompt: "x".repeat(9900), params: { image: URL_A } }, "9900"],
    ["muse-video-2-reference-to-video", "wavespeed", { prompt: "x".repeat(10001), params: { images: [URL_A] } }, { prompt: "x".repeat(10000), params: { images: [URL_A] } }, "10000"],
    // WaveSpeed takes reference audio only beside 1 to 20 reference pictures (inner#2425).
    ["muse-video-2-reference-to-video", "wavespeed", { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [5] } }, { prompt: "a fox", params: { audios: [URL_A], images: [URL_A] }, durations: { audios: [5] } }, "beside reference audio"],
    // PixVerse V7 on WaveSpeed (inner#2425): its pages cap the prompt at 20,000 characters.
    ["pixverse-v7-text-to-video", "wavespeed", { prompt: "x".repeat(20001) }, { prompt: "x".repeat(20000) }, "20000"],
    ["pixverse-v7-image-to-video", "wavespeed", { prompt: "x".repeat(20001), params: { image: URL_A } }, { prompt: "x".repeat(20000), params: { image: URL_A } }, "20000"],
    ["pixverse-v7-reference-to-video", "wavespeed", { prompt: "x".repeat(20001), params: { images: [URL_A] } }, { prompt: "x".repeat(20000), params: { images: [URL_A] } }, "20000"],
    ["pixverse-v7-reference-to-video", "wavespeed", { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [5] } }, { prompt: "a fox", params: { audios: [URL_A], videos: [URL_A] }, durations: { audios: [5], videos: [5] } }, "at least one image or video"],
    ["magi-2-image-to-video", "wavespeed", { prompt: "x".repeat(15001), params: { image: URL_A } }, { prompt: "x".repeat(15000), params: { image: URL_A } }, "15000"],
    ["magi-2-reference-to-video", "wavespeed", { prompt: "x".repeat(15001), params: { images: [URL_A] } }, { prompt: "x".repeat(15000), params: { images: [URL_A] } }, "15000"],
    ["minimax-h3-reference-to-video", "wavespeed", { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [5] } }, { prompt: "a fox", params: { duration: 5, audios: [URL_A], images: [URL_A] }, durations: { audios: [5] } }, "alone"],
    ["infinitetalk-video-to-video", "wavespeed", { prompt: "talk", params: { audio: URL_A, video: URL_A }, durations: { audio: [601] } }, { prompt: "talk", params: { audio: URL_A, video: URL_A }, durations: { audio: [600] } }, "10 minutes"],
    ["seedvr2-video", "wavespeed", { params: { video: URL_A }, durations: { video: [601] } }, { params: { video: URL_A }, durations: { video: [600] } }, "10 minutes"],
    ["rife-interpolation", "wavespeed", { params: { video: URL_A }, durations: { video: [601] } }, { params: { video: URL_A }, durations: { video: [600] } }, "10 minutes"],
    ["ltx-2.3-lipsync", "wavespeed", { params: { audio: URL_A, image: URL_A }, durations: { audio: [21] } }, { params: { audio: URL_A, image: URL_A }, durations: { audio: [20] } }, "5-20 seconds"],
    ["ltx-2.3-lipsync", "wavespeed", { params: { audio: URL_A, image: URL_A }, durations: { audio: [4] } }, { params: { audio: URL_A, image: URL_A }, durations: { audio: [5] } }, "5-20 seconds"],
    ["wan-3.0-video-edit", "wavespeed", { prompt: "edit", params: { video: URL_A, duration: 16 }, durations: { video: [5] } }, { prompt: "edit", params: { video: URL_A, duration: 15 }, durations: { video: [5] } }, "2-15"],
    ["wan-3.0-video-edit", "wavespeed", { prompt: "edit", params: { video: URL_A, duration: 1 }, durations: { video: [5] } }, { prompt: "edit", params: { video: URL_A, duration: 2 }, durations: { video: [5] } }, "2-15"],
    ["sfx-1.6-text-to-audio", "wavespeed", { prompt: "x".repeat(3) }, { prompt: "x".repeat(4) }, "minLength 4"],
    ["seed-audio-1.5-video-to-audio", "openrouter", { prompt: "a fox", params: { video: URL_A, audios: [URL_A, URL_A, URL_A, URL_A] }, durations: { video: [10], audios: [5, 5, 5, 5] } }, { prompt: "a fox", params: { video: URL_A, audios: [URL_A, URL_A, URL_A] }, durations: { video: [10], audios: [5, 5, 5] } }, "at most 3"],
    ["gemini-3.8-flash-text-to-speech", "wavespeed", { prompt: "x".repeat(8001) }, { prompt: "x".repeat(8000) }, "text maxLength 8000"],
    ["gemini-3.8-flash-text-to-speech", "wavespeed", { prompt: `Ava: ${"x".repeat(8001)}`, params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] } }, { prompt: `Ava: ${"x".repeat(8000)}`, params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] } }, "turns[].text maxLength 8000"],
    ["gemini-3.8-flash-text-to-speech", "wavespeed", { prompt: Array.from({ length: 101 }, (_, i) => `${i % 2 === 0 ? "Ava" : "Leo"}: line ${i}.`).join("\n"), params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] } }, { prompt: Array.from({ length: 100 }, (_, i) => `${i % 2 === 0 ? "Ava" : "Leo"}: line ${i}.`).join("\n"), params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] } }, "maxItems 100"],
    ["tripo-h3.1-t23d", "wavespeed", { prompt: "a fox", params: { face_limit: 47 } }, { prompt: "a fox", params: { face_limit: 48 } }, "minimum 48"],
    ["tripo-h3.1-i23d", "wavespeed", { params: { image: URL_A, face_limit: 47 } }, { params: { image: URL_A, face_limit: 48 } }, "minimum 48"],
    ["tripo-h3.1-multiview", "wavespeed", { params: { images: [URL_A, URL_A], face_limit: 47 } }, { params: { images: [URL_A, URL_A], face_limit: 48 } }, "minimum 48"],
  ];

  it.each(STATED)("keeps a %s run off %s where its own words refuse it, and takes the nearest run it allows", async (model, upstream, refusedRun, takenRun, words) => {
    // Without the model vendor's limits, so the refusal can only be the binding's own.
    const own = { ...provider.pricingRules(model), rejects: [] };
    expect(await rejectedInput(own, upstream, run(withDefaults(model, refusedRun)))).toMatchObject({ reason: expect.stringContaining(words) });
    expect(await rejectedInput(own, upstream, run(withDefaults(model, takenRun)))).toBeUndefined();
  });

  // Each row: model, a run its vendor's own words refuse, the nearest run the vendor takes, and words of the reason.
  const VENDOR: [string, Partial<EstimateInput>, Partial<EstimateInput>, string][] = [
    ["mureka-v9.5-generate-song", { prompt: "a song", params: { lyrics: "x".repeat(5001) } }, { prompt: "a song", params: { lyrics: "x".repeat(5000) } }, "5000"],
    ["mureka-v9.5-generate-song", { prompt: "a song", params: { lyrics: "la", song: URL_A }, durations: { song: [29.9] } }, { prompt: "a song", params: { lyrics: "la", song: URL_A }, durations: { song: [30] } }, "[30,30]"],
    ["mureka-v9.5-generate-song", { prompt: "a song", params: { lyrics: "la", vocal: URL_A }, durations: { vocal: [14] } }, { prompt: "a song", params: { lyrics: "la", vocal: URL_A }, durations: { vocal: [15] } }, "[15,30]"],
    // Measured on WaveSpeed (2026-11-07): lyrics, prompt and melody failed; lyrics and melody completed.
    ["mureka-v9.5-generate-song", { prompt: "a song", params: { compose_from: "melody", lyrics: "la", melody: URL_A }, durations: { melody: [10] } }, { params: { compose_from: "melody", lyrics: "la", melody: URL_A }, durations: { melody: [10] } }, "combination"],
    ["mureka-v9.5-generate-bgm", { prompt: "x".repeat(1025) }, { prompt: "x".repeat(1024) }, "1024"],
    ["muse-image-2-edit", { prompt: "a fox", params: { aspect_ratio: "1:1", images: Array.from({ length: 11 }, () => URL_A) } }, { prompt: "a fox", params: { aspect_ratio: "1:1", images: Array.from({ length: 10 }, () => URL_A) } }, "at most 10 input images"],
    ["chatterbox-speech-to-speech", { params: { source_audio: URL_A, audio: URL_A }, durations: { source_audio: [41], audio: [60] } }, { params: { source_audio: URL_A, audio: URL_A }, durations: { source_audio: [40], audio: [60] } }, "40 seconds"],
    ["dreamactor-v2", { params: { image: URL_A, video: URL_A }, durations: { video: [31] } }, { params: { image: URL_A, video: URL_A }, durations: { video: [30] } }, "30 seconds"],
    ["minimax-voice-clone", { prompt: "hi", params: { audio: URL_A }, durations: { audio: [9] } }, { prompt: "hi", params: { audio: URL_A }, durations: { audio: [10] } }, "10 seconds"],
    ["minimax-voice-clone", { prompt: "hi", params: { audio: URL_A }, durations: { audio: [301] } }, { prompt: "hi", params: { audio: URL_A }, durations: { audio: [300] } }, "5 minutes"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 5, audios: [URL_A, URL_A] }, durations: { audios: [16, 15] } }, { prompt: "a fox", params: { duration: 5, audios: [URL_A, URL_A] }, durations: { audios: [15, 15] } }, "30 seconds"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 5, audios: [URL_A, URL_A] }, durations: { audios: [16, 15] } }, { prompt: "a fox", params: { duration: 5, audios: [URL_A, URL_A] }, durations: { audios: [15, 15] } }, "exceed 30 s"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [16, 15] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [15, 15] } }, "30 seconds"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [16, 15] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [15, 15] } }, "exceed 30 s"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "[4, 30]"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "[4, 30]"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { duration: 19, videos: [URL_A] }, durations: { videos: [12] } }, { prompt: "a fox", params: { duration: 18, videos: [URL_A] }, durations: { videos: [12] } }, "30 seconds"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [8, 8] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [8, 7] } }, "15 seconds"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [0.5] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [1] } }, "[1, 15]"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { duration: 5, images: [URL_A], audios: [URL_A] }, durations: { audios: [16] } }, { prompt: "a fox", params: { duration: 5, images: [URL_A], audios: [URL_A] }, durations: { audios: [15] } }, "15 seconds"],
    ["happywan-reference-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [23, 23] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [23, 22] } }, "45 seconds"],
    ["happywan-reference-to-video", { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [23, 23] } }, { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [23, 22] } }, "45 seconds"],
    // inner#2496: 4K and HDR are HappyWan Prime's; the catalog's forces turn it on, so the refused runs skip them.
    ["happywan-text-to-video", unforced({ prompt: "a fox", params: { resolution: "4k" } }), { prompt: "a fox", params: { resolution: "4k" } }, "only HappyWan Prime outputs 4K"],
    ["happywan-text-to-video", unforced({ prompt: "a fox", params: { resolution: "1080p", prime: true, dynamic_range: "hdr" } }), { prompt: "a fox", params: { dynamic_range: "hdr" } }, "needs resolution 4k"],
    ["happywan-image-to-video", unforced({ prompt: "a fox", params: { image: URL_A, resolution: "4k" } }), { prompt: "a fox", params: { image: URL_A, resolution: "4k" } }, "only HappyWan Prime outputs 4K"],
    ["happywan-image-to-video", unforced({ prompt: "a fox", params: { image: URL_A, resolution: "1080p", prime: true, dynamic_range: "hdr" } }), { prompt: "a fox", params: { image: URL_A, dynamic_range: "hdr" } }, "needs resolution 4k"],
    ["happywan-reference-to-video", unforced({ prompt: "a fox", params: { images: [URL_A], resolution: "4k" } }), { prompt: "a fox", params: { images: [URL_A], resolution: "4k" } }, "only HappyWan Prime outputs 4K"],
    ["happywan-reference-to-video", unforced({ prompt: "a fox", params: { images: [URL_A], resolution: "1080p", prime: true, dynamic_range: "hdr" } }), { prompt: "a fox", params: { images: [URL_A], dynamic_range: "hdr" } }, "needs resolution 4k"],
    ["happywan-motion-control", unforced({ prompt: "a fox", params: { video: URL_A, images: [URL_A], resolution: "4k" }, durations: { video: [5] } }), { prompt: "a fox", params: { video: URL_A, images: [URL_A], resolution: "4k" }, durations: { video: [5] } }, "only HappyWan Prime outputs 4K"],
    ["happywan-talking-avatar", unforced({ prompt: "a fox", params: { image: URL_A, audio: URL_A, resolution: "4k" }, durations: { audio: [5] } }), { prompt: "a fox", params: { image: URL_A, audio: URL_A, resolution: "4k" }, durations: { audio: [5] } }, "only HappyWan Prime outputs 4K"],
    ["happywan-motion-control", { prompt: "x".repeat(5001), params: { video: URL_A } }, { prompt: "x".repeat(5000), params: { video: URL_A } }, "5,000"],
    ["happywan-talking-avatar", { prompt: "x".repeat(5001), params: { image: URL_A, audio: URL_A } }, { prompt: "x".repeat(5000), params: { image: URL_A, audio: URL_A } }, "5,000"],
    ["sync-react-1", { params: { audio: URL_A, video: URL_A }, durations: { audio: [16], video: [5] } }, { params: { audio: URL_A, video: URL_A }, durations: { audio: [15], video: [5] } }, "15 seconds"],
    ["sync-react-1", { params: { audio: URL_A, video: URL_A }, durations: { audio: [5], video: [16] } }, { params: { audio: URL_A, video: URL_A }, durations: { audio: [5], video: [15] } }, "15 seconds"],
    ["sync-lipsync-3", { params: { audio: URL_A, video: URL_A }, durations: { audio: [5], video: [301] } }, { params: { audio: URL_A, video: URL_A }, durations: { audio: [5], video: [300] } }, "5 minutes"],
    ["gpt-image-2.6-sunburst-text-to-image", { prompt: "x".repeat(32001) }, { prompt: "x".repeat(32000) }, "32000"],
    ["gpt-image-2.6-flare-text-to-image", { prompt: "x".repeat(32001) }, { prompt: "x".repeat(32000) }, "32000"],
    ["sam3-video-rle", { params: { video: URL_A }, durations: { video: [601] } }, { params: { video: URL_A }, durations: { video: [600] } }, "10 minutes"],
    ["bria-fibo-video-background-remover", { params: { video: URL_A }, durations: { video: [61] } }, { params: { video: URL_A }, durations: { video: [60] } }, "60 seconds"],
    ["bria-video-eraser-mask", { params: { video: URL_A, mask_video: URL_A }, durations: { video: [5.5] } }, { params: { video: URL_A, mask_video: URL_A }, durations: { video: [5] } }, "5 seconds"],
    ["bria-video-eraser-mask", { params: { video: URL_A, mask_video: URL_A }, durations: { video: [0.5] } }, { params: { video: URL_A, mask_video: URL_A }, durations: { video: [1] } }, "1 second"],
    ["gpt-image-2.6-sunburst-edit", { prompt: "x".repeat(32001), params: { images: [URL_A], aspect_ratio: "1:1" } }, { prompt: "x".repeat(32000), params: { images: [URL_A], aspect_ratio: "1:1" } }, "32000"],
    ["gpt-image-2.6-sunburst-seam-repair", { prompt: "x".repeat(32001), params: { images: [URL_A], aspect_ratio: "2:1" } }, { prompt: "x".repeat(32000), params: { images: [URL_A], aspect_ratio: "2:1" } }, "32000"],
    ["gpt-image-2.6-sunburst-panorama", { prompt: "x".repeat(32001) }, { prompt: "x".repeat(32000) }, "32000"],
    ["gpt-image-2.6-flare-panorama", { prompt: "x".repeat(32001) }, { prompt: "x".repeat(32000) }, "32000"],
    ["gpt-image-2.6-flare-edit", { prompt: "x".repeat(32001), params: { images: [URL_A], aspect_ratio: "1:1" } }, { prompt: "x".repeat(32000), params: { images: [URL_A], aspect_ratio: "1:1" } }, "32000"],
    ["minimax-h3-reference-to-video", { prompt: "a fox", params: { duration: 5, images: [URL_A], audios: [URL_A] }, durations: { audios: [1.5] } }, { prompt: "a fox", params: { duration: 5, images: [URL_A], audios: [URL_A] }, durations: { audios: [2] } }, "[2, 15]"],
    ["minimax-h3-reference-to-video", { prompt: "a fox", params: { duration: 5, images: [URL_A], audios: [URL_A, URL_A] }, durations: { audios: [8, 8] } }, { prompt: "a fox", params: { duration: 5, images: [URL_A], audios: [URL_A, URL_A] }, durations: { audios: [8, 7] } }, "15 s"],
    ["minimax-h3-reference-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [8, 8] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A, URL_A] }, durations: { videos: [8, 7] } }, "15 s"],
    ["minimax-speech-2.8-hd", { prompt: "x".repeat(10001), params: { voice_id: "Wise_Woman" } }, { prompt: "x".repeat(10000), params: { voice_id: "Wise_Woman" } }, "10,000"],
    ["mureka-v9.5-generate-song", { prompt: "x".repeat(1025), params: { lyrics: "la" } }, { prompt: "x".repeat(1024), params: { lyrics: "la" } }, "maximum 1024"],
    ["mureka-v9.5-generate-song", { prompt: "x".repeat(2001) }, { prompt: "x".repeat(2000) }, "maximum 2000"],
    ["mureka-v9.5-generate-song", { params: { compose_from: "melody", lyrics: "la", melody: URL_A }, durations: { melody: [4] } }, { params: { compose_from: "melody", lyrics: "la", melody: URL_A }, durations: { melody: [5] } }, "[5,60]"],
    ["minimax-music-cover", { prompt: "x".repeat(9), params: { audio: URL_A }, durations: { audio: [30] } }, { prompt: "x".repeat(10), params: { audio: URL_A }, durations: { audio: [30] } }, "10-300 characters"],
    ["minimax-music-cover", { prompt: "x".repeat(301), params: { audio: URL_A }, durations: { audio: [30] } }, { prompt: "x".repeat(300), params: { audio: URL_A }, durations: { audio: [30] } }, "10-300 characters"],
    ["minimax-music-cover", { prompt: "a jazz cover", params: { audio: URL_A }, durations: { audio: [5.9] } }, { prompt: "a jazz cover", params: { audio: URL_A }, durations: { audio: [6] } }, "6 seconds to 6 minutes"],
    ["minimax-music-cover", { prompt: "a jazz cover", params: { audio: URL_A }, durations: { audio: [361] } }, { prompt: "a jazz cover", params: { audio: URL_A }, durations: { audio: [360] } }, "6 seconds to 6 minutes"],
    ["sonilo-video-to-music", { params: { video: URL_A }, durations: { video: [361] } }, { params: { video: URL_A }, durations: { video: [360] } }, "6 minutes"],
    ["sonilo-video-to-music", { prompt: "x".repeat(2001), params: { video: URL_A }, durations: { video: [10] } }, { prompt: "x".repeat(2000), params: { video: URL_A }, durations: { video: [10] } }, "maxLength 2000"],
    ["sfx-1.6-text-to-audio", { prompt: "rain", params: { duration: 0.09 } }, { prompt: "rain", params: { duration: 0.1 } }, "100-60000"],
    ["sfx-1.6-text-to-audio", { prompt: "rain", params: { duration: 61 } }, { prompt: "rain", params: { duration: 60 } }, "100-60000"],
    ["sfx-1.6-text-to-audio", { prompt: "x".repeat(5001) }, { prompt: "x".repeat(5000) }, "5000"],
    ["sonilo-sfx-v1", { prompt: "x".repeat(2001) }, { prompt: "x".repeat(2000) }, "maxLength 2000"],
    ["recraft-v4-style-text-to-image", { prompt: "x".repeat(10001) }, { prompt: "x".repeat(10000) }, "10,000"],
    ["pro-upscaler", { params: { image: URL_A, creativity: 11 } }, { params: { image: URL_A, creativity: 10 } }, "between -10 and 10"],
    ["pro-upscaler", { params: { image: URL_A, creativity: -11 } }, { params: { image: URL_A, creativity: -10 } }, "between -10 and 10"],
    ["pro-upscaler", { params: { image: URL_A, target_megapixels: 65 } }, { params: { image: URL_A, target_megapixels: 64 } }, "64 MP"],
    ["clarity-flux-upscaler", { params: { image: URL_A, creativity: 11 } }, { params: { image: URL_A, creativity: 10 } }, "-10 to 10"],
    ["clarity-flux-upscaler", { params: { image: URL_A, creativity: -11 } }, { params: { image: URL_A, creativity: -10 } }, "-10 to 10"],
    ["clarity-flux-upscaler", { params: { image: URL_A, target_megapixels: 65 } }, { params: { image: URL_A, target_megapixels: 64 } }, "1 to 64"],
    // inner#2467: the source and the references count with the pictures asked for.
    ["seedream-v5.0-lite-edit-sequential", { prompt: "p", params: { images: [URL_A], max_images: 15 } }, { prompt: "p", params: { images: [URL_A], max_images: 14 } }, "≤ 15"],
    ["seedream-v5.0-lite-edit-sequential", { prompt: "p", params: { images: Array<string>(10).fill(URL_A), max_images: 6 } }, { prompt: "p", params: { images: Array<string>(10).fill(URL_A), max_images: 5 } }, "≤ 15"],
    ["flashvsr", { params: { video: URL_A }, durations: { video: [601] } }, { params: { video: URL_A }, durations: { video: [600] } }, "10 minutes"],
    ["video-restorer", { params: { video: URL_A }, durations: { video: [121] } }, { params: { video: URL_A }, durations: { video: [120] } }, "up to 2 minutes"],
    ["flux-3-video-upscale", { params: { video: URL_A }, durations: { video: [61] } }, { params: { video: URL_A }, durations: { video: [60] } }, "60 seconds"],
    ["flux-3-video-upscale", { params: { video: URL_A, upscale_factor: 5.1 }, durations: { video: [5] } }, { params: { video: URL_A, upscale_factor: 5 }, durations: { video: [5] } }, "1 to 5"],
    // inner#2496: the faithful way stops at three times.
    ["flux-3-video-upscale", { params: { video: URL_A, creativity: 0, upscale_factor: 3.5 }, durations: { video: [5] } }, { params: { video: URL_A, creativity: 0, upscale_factor: 3 }, durations: { video: [5] } }, "1 to 3 in precise"],
    ["realtime-tts-2", { prompt: "x".repeat(2001) }, { prompt: "x".repeat(2000) }, "2,000"],
    ["realtime-tts-2", { prompt: "hi", params: { speed: 1.55 } }, { prompt: "hi", params: { speed: 1.5 } }, "[0.5, 1.5]"],
    ["realtime-tts-2", { prompt: "hi", params: { speed: 0.45 } }, { prompt: "hi", params: { speed: 0.5 } }, "[0.5, 1.5]"],
    ["minimax-speech-2.8-hd", { prompt: "hi", params: { voice_id: "Wise_Woman", speed: 2.05 } }, { prompt: "hi", params: { voice_id: "Wise_Woman", speed: 2 } }, "[0.5, 2]"],
    ["minimax-speech-2.8-hd", { prompt: "hi", params: { voice_id: "Wise_Woman", speed: 0.45 } }, { prompt: "hi", params: { voice_id: "Wise_Woman", speed: 0.5 } }, "[0.5, 2]"],
    ["minimax-speech-2.8-hd", { prompt: "hi", params: { voice_id: "Wise_Woman", volume: 10.1 } }, { prompt: "hi", params: { voice_id: "Wise_Woman", volume: 10 } }, "(0, 10]"],
    ["minimax-speech-2.8-hd", { prompt: "hi", params: { voice_id: "Wise_Woman", volume: 0 } }, { prompt: "hi", params: { voice_id: "Wise_Woman", volume: 0.1 } }, "(0, 10]"],
    ["elevenlabs-v3", { prompt: "x".repeat(5001), params: { voice_id: "Adam" } }, { prompt: "x".repeat(5000), params: { voice_id: "Adam" } }, "5,000"],
    ["wan-3.0-text-to-video", { prompt: "x".repeat(20001) }, { prompt: "x".repeat(20000) }, "20,000"],
    ["wan-3.0-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "[2, 30]"],
    ["wan-3.0-text-to-video", { prompt: "a fox", params: { duration: 1 } }, { prompt: "a fox", params: { duration: 2 } }, "[2, 30]"],
    ["wan-3.0-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "an integer"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [1.9] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [2] } }, "2-30 seconds"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [1.9] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [2] } }, "[2, 30] s"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [1.9] } }, { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [2] } }, "2-30 seconds"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [1.9] } }, { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [2] } }, "[2, 30] s"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "[4, 30]"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "[4, 30]"],
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "[4, 30]"],
    ["seedance-2.6-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "[4, 30]"],
    ["minimax-h3-text-to-video", { prompt: "x".repeat(7001) }, { prompt: "x".repeat(7000) }, "7000"],
    ["minimax-h3-image-to-video", { prompt: "x".repeat(7001), params: { image: URL_A } }, { prompt: "x".repeat(7000), params: { image: URL_A } }, "7000"],
    ["wan-3.0-image-to-video", { prompt: "x".repeat(20001), params: { image: URL_A } }, { prompt: "x".repeat(20000), params: { image: URL_A } }, "20,000"],
    ["wan-3.0-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "[2, 30]"],
    ["wan-3.0-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 1 } }, { prompt: "a fox", params: { image: URL_A, duration: 2 } }, "[2, 30]"],
    ["wan-3.0-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "an integer"],
    ["seedance-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "[4, 30]"],
    ["seedance-2.6-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "[4, 30]"],
    ["seedance-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "[4, 30]"],
    ["seedance-2.6-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "[4, 30]"],
    ["seedance-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "integer"],
    ["seedance-2.6-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "integer"],
    ["minimax-h3-reference-to-video", { prompt: "x".repeat(7001), params: { images: [URL_A] } }, { prompt: "x".repeat(7000), params: { images: [URL_A] } }, "7000"],
    ["minimax-h3-reference-to-video", { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [1.9] } }, { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [2] } }, "[2, 15] s"],
    ["wan-3.0-reference-to-video", { prompt: "x".repeat(20001), params: { images: [URL_A] } }, { prompt: "x".repeat(20000), params: { images: [URL_A] } }, "20,000"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 5.5 } }, { prompt: "a fox", params: { images: [URL_A], duration: 5 } }, "an integer"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 1 } }, { prompt: "a fox", params: { images: [URL_A], duration: 2 } }, "[2, 30]"],
    ["wan-3.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], audios: [URL_A] }, durations: { audios: [0.9] } }, { prompt: "a fox", params: { images: [URL_A], audios: [URL_A] }, durations: { audios: [1] } }, "[1, 15]"],
    ["gemini-3.8-flash-text-to-speech", { prompt: "x".repeat(4001) }, { prompt: "x".repeat(4000) }, "4,000 bytes"],
    // 1,333 Han characters are 3,999 bytes; one more byte of Latin reaches the bound, two pass it.
    ["gemini-3.8-flash-text-to-speech", { prompt: `${"狐".repeat(1333)}xx` }, { prompt: `${"狐".repeat(1333)}x` }, "4,000 bytes"],
    ["happyhorse-1.1-reference-to-video", { prompt: "x".repeat(5001), params: { images: [URL_A] } }, { prompt: "x".repeat(5000), params: { images: [URL_A] } }, "5,000"],
    ["happyhorse-1.1-reference-to-video", { prompt: "狐".repeat(2501), params: { images: [URL_A] } }, { prompt: "狐".repeat(2500), params: { images: [URL_A] } }, "2,500"],
    ["happyhorse-1.1-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 16 } }, { prompt: "a fox", params: { images: [URL_A], duration: 15 } }, "3 to 15"],
    ["happyhorse-1.1-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 2 } }, { prompt: "a fox", params: { images: [URL_A], duration: 3 } }, "3 to 15"],
    ["happyhorse-1.1-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 5.5 } }, { prompt: "a fox", params: { images: [URL_A], duration: 5 } }, "an integer"],
    ["flux-3-start-end-to-video", { prompt: "a fox", params: { image: URL_A, duration: 21 } }, { prompt: "a fox", params: { image: URL_A, duration: 20 } }, "5 to 20"],
    ["flux-3-start-end-to-video", { prompt: "a fox", params: { image: URL_A, duration: 4 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "5 to 20"],
    ["flux-3-start-end-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "whole second"],
    ["seedance-2.5-video-extend", { prompt: "go on", params: { video: URL_A }, durations: { video: [1.9] } }, { prompt: "go on", params: { video: URL_A }, durations: { video: [2] } }, "2-30 seconds"],
    ["seedance-2.5-video-extend", { prompt: "go on", params: { video: URL_A, duration: 31 }, durations: { video: [5] } }, { prompt: "go on", params: { video: URL_A, duration: 30 }, durations: { video: [5] } }, "[4, 30]"],
    ["seedance-2.5-video-extend", { prompt: "go on", params: { video: URL_A, duration: 3 }, durations: { video: [5] } }, { prompt: "go on", params: { video: URL_A, duration: 4 }, durations: { video: [5] } }, "[4, 30]"],
    ["seedance-2.5-video-extend", { prompt: "go on", params: { video: URL_A, duration: 5.5 }, durations: { video: [5] } }, { prompt: "go on", params: { video: URL_A, duration: 5 }, durations: { video: [5] } }, "integer"],
    ["wan-3.0-video-edit", { prompt: "edit", params: { video: URL_A }, durations: { video: [15.5] } }, { prompt: "edit", params: { video: URL_A }, durations: { video: [15] } }, "total no more than 15 seconds"],
    ["wan-3.0-video-edit", { prompt: "edit", params: { video: URL_A }, durations: { video: [0.9] } }, { prompt: "edit", params: { video: URL_A }, durations: { video: [1] } }, "[1, 15] seconds per clip"],
    ["wan-3.0-video-edit", { prompt: "edit", params: { video: URL_A, duration: 5.5 }, durations: { video: [5] } }, { prompt: "edit", params: { video: URL_A, duration: 5 }, durations: { video: [5] } }, "an integer"],
    ["wan-3.0-video-edit", { prompt: "edit", params: { video: URL_A, duration: 16 }, durations: { video: [15] } }, { prompt: "edit", params: { video: URL_A, duration: 15 }, durations: { video: [15] } }, "must not exceed 30 seconds"],
    ["wan-3.0-video-edit", { prompt: "edit", params: { video: URL_A, reference_audios: [URL_A] }, durations: { video: [5], reference_audios: [15.5] } }, { prompt: "edit", params: { video: URL_A, reference_audios: [URL_A] }, durations: { video: [5], reference_audios: [15] } }, "no more than 15 seconds"],
    ["wan-3.0-video-edit", { prompt: "edit", params: { video: URL_A, reference_audios: [URL_A] }, durations: { video: [5], reference_audios: [0.9] } }, { prompt: "edit", params: { video: URL_A, reference_audios: [URL_A] }, durations: { video: [5], reference_audios: [1] } }, "[1, 15] seconds per clip"],
    ["omnihuman-1.5", { params: { image: URL_A, audio: URL_A }, durations: { audio: [60] } }, { params: { image: URL_A, audio: URL_A }, durations: { audio: [59.9] } }, "less than 60 seconds"],
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { generate_parts: true, smart_low_poly: true } }), { prompt: "a fox", params: { generate_parts: true } }, "Not compatible with smart_low_poly"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, generate_parts: true, smart_low_poly: true } }), { params: { image: URL_A, generate_parts: true } }, "Not compatible with smart_low_poly"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], generate_parts: true, smart_low_poly: true } }), { params: { images: [URL_A, URL_A], generate_parts: true } }, "Not compatible with smart_low_poly"],
    ["tripo-h3.1-t23d", { prompt: "x".repeat(1025) }, { prompt: "x".repeat(1024) }, "up to 1024 characters"],
    ["tripo-h3.1-t23d", { prompt: "a fox", params: { negative_prompt: "x".repeat(256) } }, { prompt: "a fox", params: { negative_prompt: "x".repeat(255) } }, "up to 255 characters"],
    ["tripo-h3.1-t23d", { prompt: "a fox", params: { smart_low_poly: true, face_limit: 499 } }, { prompt: "a fox", params: { smart_low_poly: true, face_limit: 500 } }, "500 – 20,000"],
    ["tripo-h3.1-t23d", { prompt: "a fox", params: { smart_low_poly: true, face_limit: 20001 } }, { prompt: "a fox", params: { smart_low_poly: true, face_limit: 20000 } }, "500 – 20,000"],
    ["tripo-h3.1-t23d", { prompt: "a fox", params: { face_limit: 1500001 } }, { prompt: "a fox", params: { face_limit: 1500000 } }, "1,500,000"],
    ["tripo-h3.1-i23d", { params: { image: URL_A, smart_low_poly: true, face_limit: 499 } }, { params: { image: URL_A, smart_low_poly: true, face_limit: 500 } }, "500 – 20,000"],
    ["tripo-h3.1-i23d", { params: { image: URL_A, smart_low_poly: true, face_limit: 20001 } }, { params: { image: URL_A, smart_low_poly: true, face_limit: 20000 } }, "500 – 20,000"],
    ["tripo-h3.1-i23d", { params: { image: URL_A, face_limit: 1500001 } }, { params: { image: URL_A, face_limit: 1500000 } }, "1,500,000"],
    ["tripo-h3.1-multiview", { params: { images: [URL_A, URL_A], smart_low_poly: true, face_limit: 499 } }, { params: { images: [URL_A, URL_A], smart_low_poly: true, face_limit: 500 } }, "500 – 20,000"],
    ["tripo-h3.1-multiview", { params: { images: [URL_A, URL_A], smart_low_poly: true, face_limit: 20001 } }, { params: { images: [URL_A, URL_A], smart_low_poly: true, face_limit: 20000 } }, "500 – 20,000"],
    ["tripo-h3.1-multiview", { params: { images: [URL_A, URL_A], face_limit: 1500001 } }, { params: { images: [URL_A, URL_A], face_limit: 1500000 } }, "1,500,000"],
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { texture_quality: "fast", texture_version: "v3.0" } }), { prompt: "a fox", params: { texture_quality: "fast", texture_version: "v3.5" } }, "only available on texture"],
    // Tripo derives texture v3.0 when texture_version is left out, and its pbr defaults to true when left out.
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { texture_quality: "fast", texture_version: null } }), { prompt: "a fox", params: { texture_quality: "fast", texture_version: "v3.5" } }, "only available on texture"],
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { generate_parts: true, texture: false, pbr: null } }), { prompt: "a fox", params: { generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { generate_parts: true } }), { prompt: "a fox", params: { generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { generate_parts: true, texture: false } }), { prompt: "a fox", params: { generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-t23d", unforced({ prompt: "a fox", params: { generate_parts: true, texture: null, pbr: false } }), { prompt: "a fox", params: { generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-t23d", { prompt: "a fox", params: { geometry_quality: "detailed", face_limit: 2000001 } }, { prompt: "a fox", params: { geometry_quality: "detailed", face_limit: 2000000 } }, "Ultra mode ceiling"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, texture_quality: "fast", texture_version: "v3.0" } }), { params: { image: URL_A, texture_quality: "fast", texture_version: "v3.5" } }, "only available on texture"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, generate_parts: true } }), { params: { image: URL_A, generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, generate_parts: true, texture: false } }), { params: { image: URL_A, generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, texture_quality: "fast", texture_version: null } }), { params: { image: URL_A, texture_quality: "fast", texture_version: "v3.5" } }, "only available on texture"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, generate_parts: true, texture: false, pbr: null } }), { params: { image: URL_A, generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-i23d", unforced({ params: { image: URL_A, generate_parts: true, texture: null, pbr: false } }), { params: { image: URL_A, generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-i23d", { params: { image: URL_A, geometry_quality: "detailed", face_limit: 2000001 } }, { params: { image: URL_A, geometry_quality: "detailed", face_limit: 2000000 } }, "Ultra mode ceiling"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], texture_quality: "fast", texture_version: "v3.0" } }), { params: { images: [URL_A, URL_A], texture_quality: "fast", texture_version: "v3.5" } }, "only available on texture"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], generate_parts: true } }), { params: { images: [URL_A, URL_A], generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], generate_parts: true, texture: false } }), { params: { images: [URL_A, URL_A], generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], texture_quality: "fast", texture_version: null } }), { params: { images: [URL_A, URL_A], texture_quality: "fast", texture_version: "v3.5" } }, "only available on texture"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], generate_parts: true, texture: false, pbr: null } }), { params: { images: [URL_A, URL_A], generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-multiview", unforced({ params: { images: [URL_A, URL_A], generate_parts: true, texture: null, pbr: false } }), { params: { images: [URL_A, URL_A], generate_parts: true, texture: false, pbr: false } }, "error code `1004`"],
    ["tripo-h3.1-multiview", { params: { images: [URL_A, URL_A], geometry_quality: "detailed", face_limit: 2000001 } }, { params: { images: [URL_A, URL_A], geometry_quality: "detailed", face_limit: 2000000 } }, "Ultra mode ceiling"],
    ["tripo-h3.1-multiview", { params: { images: [URL_A, URL_A, URL_A, URL_A, URL_A] } }, { params: { images: [URL_A, URL_A, URL_A, URL_A] } }, "Exactly 4 strings"],
    // Kling 4.5 Preview and Muse Video 2, in the words of their vendors' pages (inner#2425, inner#2438).
    ["kling-v4.5-preview-text-to-video", { prompt: "a fox", params: { duration: 46 } }, { prompt: "a fox", params: { duration: 45 } }, "3 to 45"],
    ["kling-v4.5-preview-text-to-video", { prompt: "a fox", params: { duration: 2 } }, { prompt: "a fox", params: { duration: 3 } }, "3 to 45"],
    ["kling-v4.5-preview-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "3 to 45"],
    ["kling-v4.5-preview-image-to-video", { prompt: "a fox", params: { duration: 46, image: URL_A } }, { prompt: "a fox", params: { duration: 45, image: URL_A } }, "3 to 45"],
    ["kling-v4.5-preview-image-to-video", { prompt: "a fox", params: { duration: 2, image: URL_A } }, { prompt: "a fox", params: { duration: 3, image: URL_A } }, "3 to 45"],
    ["kling-v4.5-preview-image-to-video", { prompt: "a fox", params: { duration: 5.5, image: URL_A } }, { prompt: "a fox", params: { duration: 5, image: URL_A } }, "3 to 45"],
    ["muse-video-2-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "4 to 30"],
    ["muse-video-2-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "4 to 30"],
    ["muse-video-2-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "4 to 30"],
    ["muse-video-2-image-to-video", { prompt: "a fox", params: { duration: 31, image: URL_A } }, { prompt: "a fox", params: { duration: 30, image: URL_A } }, "4 to 30"],
    ["muse-video-2-image-to-video", { prompt: "a fox", params: { duration: 3, image: URL_A } }, { prompt: "a fox", params: { duration: 4, image: URL_A } }, "4 to 30"],
    ["muse-video-2-image-to-video", { prompt: "a fox", params: { duration: 5.5, image: URL_A } }, { prompt: "a fox", params: { duration: 5, image: URL_A } }, "4 to 30"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { duration: 31, images: [URL_A] } }, { prompt: "a fox", params: { duration: 30, images: [URL_A] } }, "4 to 30"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { duration: 3, images: [URL_A] } }, { prompt: "a fox", params: { duration: 4, images: [URL_A] } }, "4 to 30"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { duration: 5.5, images: [URL_A] } }, { prompt: "a fox", params: { duration: 5, images: [URL_A] } }, "4 to 30"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { images: Array(21).fill(URL_A) } }, { prompt: "a fox", params: { images: Array(20).fill(URL_A) } }, "up to 20"],
    // Muse Video 2 reference videos (inner#2425): up to 5, each at least 4 seconds, 30 seconds in all.
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { videos: Array(6).fill(URL_A) }, durations: { videos: Array(6).fill(4) } }, { prompt: "a fox", params: { videos: Array(5).fill(URL_A) }, durations: { videos: Array(5).fill(4) } }, "up to 5 videos"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [16, 15] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [15, 15] } }, "30 seconds in total"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [3.9] } }, { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [4] } }, "at least 4 seconds"],
    // PixVerse V7 (inner#2425): 3 to 60 whole seconds; references up to 30 pictures, 5 clips and 5 voices, video clips
    // 3-30 seconds each and 30 seconds in all, voices 30 seconds in all.
    ...(["pixverse-v7-text-to-video", "pixverse-v7-image-to-video", "pixverse-v7-reference-to-video"] as const).flatMap((model): [string, Partial<EstimateInput>, Partial<EstimateInput>, string][] => {
      const sources = model === "pixverse-v7-image-to-video" ? { image: URL_A } : model === "pixverse-v7-reference-to-video" ? { images: [URL_A] } : {};
      return [
        [model, { prompt: "a fox", params: { ...sources, duration: 61 } }, { prompt: "a fox", params: { ...sources, duration: 60 } }, "from 3 to 60"],
        [model, { prompt: "a fox", params: { ...sources, duration: 2 } }, { prompt: "a fox", params: { ...sources, duration: 3 } }, "from 3 to 60"],
        [model, { prompt: "a fox", params: { ...sources, duration: 5.5 } }, { prompt: "a fox", params: { ...sources, duration: 5 } }, "from 3 to 60"],
      ];
    }),
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { images: Array(31).fill(URL_A) } }, { prompt: "a fox", params: { images: Array(30).fill(URL_A) } }, "up to 30 images"],
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { videos: Array(6).fill(URL_A) }, durations: { videos: Array(6).fill(3) } }, { prompt: "a fox", params: { videos: Array(5).fill(URL_A) }, durations: { videos: Array(5).fill(3) } }, "up to 5 clips"],
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { images: [URL_A], audios: Array(6).fill(URL_A) }, durations: { audios: Array(6).fill(3) } }, { prompt: "a fox", params: { images: [URL_A], audios: Array(5).fill(URL_A) }, durations: { audios: Array(5).fill(3) } }, "up to 5 clips"],
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [16, 15] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [15, 15] } }, "30 seconds in total"],
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [2.9] } }, { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [3] } }, "each clip 3-30"],
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { images: [URL_A], audios: [URL_A, URL_A] }, durations: { audios: [16, 15] } }, { prompt: "a fox", params: { images: [URL_A], audios: [URL_A, URL_A] }, durations: { audios: [15, 15] } }, "30 seconds in total"],
    ["pixverse-v7-reference-to-video", { prompt: "a fox", params: { images: [URL_A], audios: [URL_A] }, durations: { audios: [2.9] } }, { prompt: "a fox", params: { images: [URL_A], audios: [URL_A] }, durations: { audios: [3] } }, "each clip 3-30"],
    ["muse-video-2-reference-to-video", { prompt: "a fox", params: { images: [URL_A], audios: Array(6).fill(URL_A) } }, { prompt: "a fox", params: { images: [URL_A], audios: Array(5).fill(URL_A) } }, "up to 5"],
    // Kling 4.0 and Seedance 2.0 Fast, in the words of their WaveSpeed pages (inner#2037).
    ["kling-v4.0-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "(3-30)"],
    ["kling-v4.0-text-to-video", { prompt: "a fox", params: { duration: 2 } }, { prompt: "a fox", params: { duration: 3 } }, "(3-30)"],
    ["kling-v4.0-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "(3-30)"],
    ["kling-v4.0-text-to-video", { prompt: "a fox", params: { resolution: "720p", dynamic_range: "hdr" } }, { prompt: "a fox", params: { resolution: "1080p", dynamic_range: "hdr" } }, "needs resolution 1080p or 4k"],
    ["kling-v4.0-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "(3-30)"],
    ["kling-v4.0-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 2 } }, { prompt: "a fox", params: { image: URL_A, duration: 3 } }, "(3-30)"],
    ["kling-v4.0-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "(3-30)"],
    ["kling-v4.0-image-to-video", { prompt: "a fox", params: { image: URL_A, resolution: "720p", dynamic_range: "hdr" } }, { prompt: "a fox", params: { image: URL_A, resolution: "1080p", dynamic_range: "hdr" } }, "needs resolution 1080p or 4k"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 31 } }, { prompt: "a fox", params: { images: [URL_A], duration: 30 } }, "(3-30)"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 2 } }, { prompt: "a fox", params: { images: [URL_A], duration: 3 } }, "(3-30)"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 5.5 } }, { prompt: "a fox", params: { images: [URL_A], duration: 5 } }, "(3-30)"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], resolution: "720p", dynamic_range: "hdr" } }, { prompt: "a fox", params: { images: [URL_A], resolution: "1080p", dynamic_range: "hdr" } }, "needs resolution 1080p or 4k"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [4.9] } }, { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [5] } }, "5-30 seconds each"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [30.1] } }, { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [30] } }, "5-30 seconds each"],
    ["kling-v4.0-reference-to-video", { prompt: "a fox", params: { images: [URL_A], keep_original_sound: true } }, { prompt: "a fox", params: { videos: [URL_A], keep_original_sound: true }, durations: { videos: [5] } }, "Requires videos"],
    [
      "kling-v4.0-reference-to-video",
      { prompt: "a fox", params: { images: Array(10).fill(URL_A), videos: Array(5).fill(URL_A), audios: [URL_A] }, durations: { videos: [5, 5, 5, 5, 5], audios: [5] } },
      { prompt: "a fox", params: { images: Array(10).fill(URL_A), videos: Array(5).fill(URL_A) }, durations: { videos: [5, 5, 5, 5, 5] } },
      "15 files at most",
    ],
    // Kling 4.0 Flash and MAGI-2, in the words of their WaveSpeed pages (inner#2082).
    ["kling-v4.0-flash-text-to-video", { prompt: "a fox", params: { duration: 21 } }, { prompt: "a fox", params: { duration: 20 } }, "(3-20)"],
    ["kling-v4.0-flash-text-to-video", { prompt: "a fox", params: { duration: 2 } }, { prompt: "a fox", params: { duration: 3 } }, "(3-20)"],
    ["kling-v4.0-flash-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "(3-20)"],
    ["kling-v4.0-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 21 } }, { prompt: "a fox", params: { image: URL_A, duration: 20 } }, "(3-20)"],
    ["kling-v4.0-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 2 } }, { prompt: "a fox", params: { image: URL_A, duration: 3 } }, "(3-20)"],
    ["kling-v4.0-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "(3-20)"],
    ["kling-v4.0-flash-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 21 } }, { prompt: "a fox", params: { images: [URL_A], duration: 20 } }, "(3-20)"],
    ["kling-v4.0-flash-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 2 } }, { prompt: "a fox", params: { images: [URL_A], duration: 3 } }, "(3-20)"],
    ["kling-v4.0-flash-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 5.5 } }, { prompt: "a fox", params: { images: [URL_A], duration: 5 } }, "(3-20)"],
    ["kling-v4.0-flash-reference-to-video", { prompt: "a fox", params: { images: [URL_A], keep_original_sound: true } }, { prompt: "a fox", params: { videos: [URL_A], keep_original_sound: true }, durations: { videos: [5] } }, "Requires videos"],
    ["magi-2-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "from 4 to 30"],
    ["magi-2-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "from 4 to 30"],
    ["magi-2-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "from 4 to 30"],
    ["magi-2-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "from 4 to 30"],
    ["magi-2-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "from 4 to 30"],
    ["magi-2-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "from 4 to 30"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 31 } }, { prompt: "a fox", params: { images: [URL_A], duration: 30 } }, "from 4 to 30"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 3 } }, { prompt: "a fox", params: { images: [URL_A], duration: 4 } }, "from 4 to 30"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 5.5 } }, { prompt: "a fox", params: { images: [URL_A], duration: 5 } }, "from 4 to 30"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [1.9] } }, { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [2] } }, "2-30 seconds each"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [15, 15.1] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [15, 15] } }, "30 seconds together"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [1.9] } }, { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [2] } }, "2-30 seconds each"],
    ["magi-2-reference-to-video", { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [15, 15.1] } }, { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [15, 15] } }, "30 seconds together"],
    ["magi-2.5-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "from 4 to 30"],
    ["magi-2.5-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "from 4 to 30"],
    ["magi-2.5-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "from 4 to 30"],
    ["magi-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "from 4 to 30"],
    ["magi-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "from 4 to 30"],
    ["magi-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "from 4 to 30"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 31 } }, { prompt: "a fox", params: { images: [URL_A], duration: 30 } }, "from 4 to 30"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 3 } }, { prompt: "a fox", params: { images: [URL_A], duration: 4 } }, "from 4 to 30"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { images: [URL_A], duration: 5.5 } }, { prompt: "a fox", params: { images: [URL_A], duration: 5 } }, "from 4 to 30"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [1.9] } }, { prompt: "a fox", params: { videos: [URL_A] }, durations: { videos: [2] } }, "2-30 seconds each"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [15, 15.1] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [15, 15] } }, "30 seconds together"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [1.9] } }, { prompt: "a fox", params: { audios: [URL_A] }, durations: { audios: [2] } }, "2-30 seconds each"],
    ["magi-2.5-reference-to-video", { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [15, 15.1] } }, { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [15, 15] } }, "30 seconds together"],
    ["magi-2.5-text-to-video", { prompt: "x".repeat(15001) }, { prompt: "x".repeat(15000) }, "1-15000 characters"],
    ["magi-2.5-image-to-video", { prompt: "x".repeat(15001), params: { image: URL_A } }, { prompt: "x".repeat(15000), params: { image: URL_A } }, "1-15000 characters"],
    ["magi-2.5-reference-to-video", { prompt: "x".repeat(15001), params: { images: [URL_A] } }, { prompt: "x".repeat(15000), params: { images: [URL_A] } }, "1-15000 characters"],
    ["seedance-2.0-fast-text-to-video", { prompt: "a fox", params: { duration: 16 } }, { prompt: "a fox", params: { duration: 15 } }, "(4-15s)"],
    ["seedance-2.0-fast-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "(4-15s)"],
    ["seedance-2.0-fast-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "(4-15s)"],
    ["seedance-2.0-fast-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 16 } }, { prompt: "a fox", params: { image: URL_A, duration: 15 } }, "(4-15s)"],
    ["seedance-2.0-fast-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "(4-15s)"],
    ["seedance-2.0-fast-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "(4-15s)"],
    ["seedance-2.0-fast-text-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [8, 7.1] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [8, 7] } }, "must not exceed 15 seconds"],
    ["seedance-2.0-fast-text-to-video", { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [8, 7.1] } }, { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [8, 7] } }, "must not exceed 15 seconds"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "(4-30s)"],
    ["seedance-2.6-flash-text-to-video", { prompt: "a fox", params: { duration: 31 } }, { prompt: "a fox", params: { duration: 30 } }, "(4-30s)"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "(4-30s)"],
    ["seedance-2.6-flash-text-to-video", { prompt: "a fox", params: { duration: 3 } }, { prompt: "a fox", params: { duration: 4 } }, "(4-30s)"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "(4-30s)"],
    ["seedance-2.6-flash-text-to-video", { prompt: "a fox", params: { duration: 5.5 } }, { prompt: "a fox", params: { duration: 5 } }, "(4-30s)"],
    ["seedance-2.5-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "(4-30s)"],
    ["seedance-2.6-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 31 } }, { prompt: "a fox", params: { image: URL_A, duration: 30 } }, "(4-30s)"],
    ["seedance-2.5-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "(4-30s)"],
    ["seedance-2.6-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 3 } }, { prompt: "a fox", params: { image: URL_A, duration: 4 } }, "(4-30s)"],
    ["seedance-2.5-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "(4-30s)"],
    ["seedance-2.6-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, duration: 5.5 } }, { prompt: "a fox", params: { image: URL_A, duration: 5 } }, "(4-30s)"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [16, 14.1] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [16, 14] } }, "must not exceed 30 seconds"],
    ["seedance-2.6-flash-text-to-video", { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [16, 14.1] } }, { prompt: "a fox", params: { videos: [URL_A, URL_A] }, durations: { videos: [16, 14] } }, "must not exceed 30 seconds"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [16, 14.1] } }, { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [16, 14] } }, "must not exceed 30 seconds"],
    ["seedance-2.6-flash-text-to-video", { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [16, 14.1] } }, { prompt: "a fox", params: { audios: [URL_A, URL_A] }, durations: { audios: [16, 14] } }, "must not exceed 30 seconds"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [1.7] } }, { prompt: "a fox", params: { duration: 5, videos: [URL_A] }, durations: { videos: [1.8] } }, "1.8 to 30.2 seconds"],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [1.7] } }, { prompt: "a fox", params: { duration: 5, audios: [URL_A] }, durations: { audios: [1.8] } }, "1.8 to 30.2 seconds"],
    // Seed Audio 1.5 (inner#2082): OpenRouter's model page on what may go together, WaveSpeed's on the lengths.
    ["seed-audio-1.5", { prompt: "rain", params: { images: [URL_A], audios: [URL_A] } }, { prompt: "rain", params: { audios: [URL_A] } }, "excluded"],
    ["seed-audio-1.5", { prompt: "rain", params: { voice_id: "Tim", audios: [URL_A] } }, { prompt: "rain", params: { voice_id: "auto", audios: [URL_A] } }, "excluded"],
    ["seed-audio-1.5-video-to-audio", { prompt: "a fox", params: { video: URL_A }, durations: { video: [3.9] } }, { prompt: "a fox", params: { video: URL_A }, durations: { video: [4] } }, "4-360 seconds"],
    ["seed-audio-1.5-video-to-audio", { prompt: "a fox", params: { video: URL_A }, durations: { video: [361] } }, { prompt: "a fox", params: { video: URL_A }, durations: { video: [360] } }, "4-360 seconds"],
    ["seed-audio-1.5-video-to-audio", { prompt: "a fox", params: { video: URL_A, audios: [URL_A] }, durations: { video: [10], audios: [1.9] } }, { prompt: "a fox", params: { video: URL_A, audios: [URL_A] }, durations: { video: [10], audios: [2] } }, "2-30 seconds"],
    ["seed-audio-1.5-video-to-audio", { prompt: "a fox", params: { video: URL_A, audios: [URL_A] }, durations: { video: [10], audios: [30.5] } }, { prompt: "a fox", params: { video: URL_A, audios: [URL_A] }, durations: { video: [10], audios: [30] } }, "2-30 seconds"],
    ["seed-audio-1.5-video-dubbing", { params: { video: URL_A }, durations: { video: [3.9] } }, { params: { video: URL_A }, durations: { video: [4] } }, "4-360 seconds"],
    ["seed-audio-1.5-video-dubbing", { params: { video: URL_A }, durations: { video: [361] } }, { params: { video: URL_A }, durations: { video: [360] } }, "4-360 seconds"],
  ];

  // Each entry: a model on an upstream that cannot take a row's param, or the row's value of it, so it refuses the row's
  // runs before any limit is read, keyed "<model> on <upstream>: <param>", with why.
  const SKIPS: Readonly<Record<string, string>> = {
    "seedance-2.5-text-to-video on openrouter: videos": "OpenRouter bills a reference video at its own token price on its seconds as well, which the estimate does not count yet, so it serves only runs without reference videos",
    "seedance-2.5-flash-text-to-video on openrouter: videos": "OpenRouter bills a reference video at its own token price on its seconds as well, which the estimate does not count yet, so it serves only runs without reference videos",
    "seedance-2.6-text-to-video on openrouter: videos": "OpenRouter bills a reference video at its own token price on its seconds as well, which the estimate does not count yet, so it serves only runs without reference videos",
    "seedance-2.0-fast-text-to-video on openrouter: videos": "OpenRouter bills a reference video at its own token price on its seconds as well, which the estimate does not count yet, so it serves only runs without reference videos",
    "seed-audio-1.5 on wavespeed: images": "WaveSpeed's text to audio takes no reference picture",
    "seed-audio-1.5 on wavespeed: audios": "WaveSpeed's text to audio takes no voice sample",
    "muse-video-2-reference-to-video on wavespeed: videos": "WaveSpeed's reference to video takes no reference video",
  };

  // Each entry: a model on an upstream whose own reject, stricter than the vendor's limit on the same field, refuses the
  // nearest run the vendor takes, keyed "<model> on <upstream>", with that reject's exact reason.
  const STRICTER: Readonly<Record<string, string>> = {};

  /**
   * How every upstream of a VENDOR row's model answers the row: the refused run refused with the vendor's words (or a
   * value the upstream cannot take, listed in SKIPS), the nearest run the vendor takes taken (or refused by a value
   * listed in SKIPS, or by the reseller's stricter reject listed in STRICTER).
   * @param row - The VENDOR row.
   * @returns What is wrong with the row, and the SKIPS and STRICTER keys it used.
   */
  const vendorVerdict = async ([model, refusedRow, takenRow, words]: (typeof VENDOR)[number]): Promise<{ wrong: string[]; used: string[] }> => {
    const wrong: string[] = [];
    const used: string[] = [];
    /**
     * Whether a value refusal is one SKIPS lists, noting its use.
     * @param upstream - The upstream.
     * @param param - The param it cannot take.
     * @returns True when listed.
     */
    const skipped = (upstream: string, param: string): boolean => {
      const key = `${model} on ${upstream}: ${param}`;
      if (SKIPS[key] === undefined) return false;
      used.push(key);
      return true;
    };
    const upstreams = (models[model]?.upstreams ?? []).map((b) => b.upstream);
    if (upstreams.length === 0) wrong.push("no upstream");
    for (const upstream of upstreams) {
      const refusal = await refused(model, upstream, withDefaults(model, refusedRow));
      if (refusal === undefined) {
        wrong.push(`${upstream} takes the refused run`);
        continue;
      }
      if ("param" in refusal) {
        if (!skipped(upstream, refusal.param)) wrong.push(`${upstream} refuses ${refusal.param}, which SKIPS does not list`);
        continue;
      }
      if (refusal.evaluationError !== undefined || !refusal.reason.includes(words)) wrong.push(`${upstream} refuses the refused run for ${JSON.stringify(refusal)}`);
      const taken = await refused(model, upstream, withDefaults(model, takenRow));
      if (taken === undefined) continue;
      if ("param" in taken) {
        if (!skipped(upstream, taken.param)) wrong.push(`${upstream} refuses the taken run's ${taken.param}, which SKIPS does not list`);
        continue;
      }
      const key = `${model} on ${upstream}`;
      const own = (bindingOf(model, upstream)?.rejects ?? []).map((r) => r.reason);
      if (taken.evaluationError === undefined && STRICTER[key] === taken.reason && own.includes(taken.reason)) used.push(key);
      else wrong.push(`${upstream} refuses the taken run for ${JSON.stringify(taken)}, which STRICTER does not list`);
    }
    return { wrong, used };
  };

  // ByteDance states 1080p as Seedance 2.5's ceiling, yet WaveSpeed lists 4k and a 4k run returned 3840x2160 (2026-11-09, breatic#1393): 4k is WaveSpeed's alone, not a vendor limit.
  it.each([
    ["seedance-2.5-text-to-video", { prompt: "a fox", params: { resolution: "4k" } }, ["openrouter"]],
    ["seedance-2.5-image-to-video", { prompt: "a fox", params: { image: URL_A, resolution: "4k" } }, ["openrouter"]],
    ["seedance-2.5-video-extend", { prompt: "go on", params: { video: URL_A, resolution: "4k" }, durations: { video: [5] } }, []],
    ["seedance-2.5-flash-text-to-video", { prompt: "a fox", params: { resolution: "4k" } }, ["openrouter"]],
    ["seedance-2.5-flash-image-to-video", { prompt: "a fox", params: { image: URL_A, resolution: "4k" } }, ["openrouter"]],
  ] as [string, Partial<EstimateInput>, string[]][])("serves a %s run at 4k on WaveSpeed only", async (model, fourK, without) => {
    const rules = provider.pricingRules(model);
    expect(await rejectedInput(rules, "wavespeed", run(withDefaults(model, fourK)))).toBeUndefined();
    for (const upstream of without) {
      expect(await rejectedInput(rules, upstream, run(withDefaults(model, fourK)))).toEqual({ param: "resolution", value: "4k" });
    }
  });

  it.each(VENDOR)("keeps a %s run its vendor's words refuse off every upstream, and lets the nearest run the vendor takes through", async (...row) => {
    const { wrong } = await vendorVerdict(row);
    expect(wrong, wrong.join("\n")).toEqual([]);
  });

  it("holds each dated vendor limit only from its from: a VENDOR row's run it refuses after then is taken on every upstream just before", async () => {
    const unproven: string[] = [];
    for (const [model, { rejects }] of Object.entries(models)) {
      for (const reject of (rejects ?? []).filter((r) => r.from !== undefined)) {
        const runs = VENDOR.filter(([m]) => m === model).map(([, refusedRow]) => run(withDefaults(model, refusedRow)));
        const upstreams = (models[model]?.upstreams ?? []).map((b) => b.upstream);
        let proven = false;
        for (const input of runs) {
          const after = await Promise.all(upstreams.map((u) => rejectedInput(provider.pricingRules(model), u, input)));
          if (!after.every((r) => JSON.stringify(r) === JSON.stringify({ reason: reject.reason }))) continue;
          vi.setSystemTime(Date.parse(reject.from!) - 1);
          const before = await Promise.all(upstreams.map((u) => rejectedInput(provider.pricingRules(model), u, input)));
          vi.setSystemTime(JUDGED_AT);
          if (before.every((r) => r === undefined)) proven = true;
        }
        if (!proven) unproven.push(`${model}: ${reject.when} from ${reject.from}`);
      }
    }
    expect(unproven, unproven.join("\n")).toEqual([]);
  });

  it("lists in SKIPS and STRICTER only what some VENDOR row uses", async () => {
    const used = new Set((await Promise.all(VENDOR.map(vendorVerdict))).flatMap((v) => v.used));
    expect([...Object.keys(SKIPS), ...Object.keys(STRICTER)].filter((key) => !used.has(key))).toEqual([]);
  });

  it("reads in every vendor limit only the model's own params, their item fields and the prompt", () => {
    const strangers: string[] = [];
    for (const [model, { rejects }] of Object.entries(models)) {
      const params = (catalogModels.get(model)?.params ?? {}) as Record<string, { fields?: Record<string, unknown> }>;
      const ours = new Set(["prompt", ...Object.keys(params), ...Object.values(params).flatMap((p) => Object.keys(p.fields ?? {}))]);
      for (const { when } of rejects ?? []) {
        const names = when.replace(/"[^"]*"|\/(?:[^/\\]|\\.)*\//g, "").match(/(?<![$\w.])[A-Za-z_]\w*/g) ?? [];
        strangers.push(...names.filter((name) => !CONDITION_WORDS.has(name) && !ours.has(name)).map((name) => `${model}: "${name}" in ${when}`));
      }
    }
    expect(strangers, strangers.join("\n")).toEqual([]);
  });

  /**
   * A refusal's reason and limit, without the prompt's size it is told with.
   * @param refusal - The refusal.
   * @returns It, less `size`.
   */
  const reasonOf = (refusal: RejectedInput | undefined): RejectedInput | undefined => {
    if (refusal === undefined || !("size" in refusal)) return refusal;
    const { size: _size, ...said } = refusal;
    return said;
  };

  /**
   * A limit of a run no reseller takes at all: one with relaxed moderation on, held in relaxed-moderation.test.ts, or
   * MAGI-2 below 1080p, held in magi-2-tiers.test.ts.
   */
  const ofTheGateway = (when: string): boolean => when.startsWith("relaxed_moderation = true and ") || when.startsWith('resolution in ["540p", "720p"] and ');

  it("exercises every part of every vendor limit: for each top-level `or` operand, a VENDOR row's run is refused on the model's first upstream that takes its values with exactly its reason, and by that operand alone", async () => {
    const untested: string[] = [];
    for (const [model, { rejects, upstreams }] of Object.entries(models)) {
      const order = [...upstreams].sort((a, b) => a.weight - b.weight).map((b) => b.upstream);
      const rules = provider.pricingRules(model);
      const rows = VENDOR.filter(([m]) => m === model).map(([, refusedRow]) => run(withDefaults(model, refusedRow)));
      for (const reject of rejects ?? []) {
        if (ofTheGateway(reject.when)) continue;
        for (const part of disjuncts(reject.when)) {
          // The operand alone, on a binding stripped of its own checks, tells which operand, and which of two limits sharing a reason, holds.
          const said = reject.limit === undefined ? { reason: reject.reason } : { reason: reject.reason, limit: reject.limit };
          const alone = { ...rules, rejects: [{ when: part, ...said }], upstreams: (rules.upstreams as Record<string, unknown>[]).map((u) => ({ ...u, rejects: [], limits: {}, voices: {} })) };
          let hit = false;
          for (const input of rows) {
            // The first upstream that takes the row's values (SKIPS lists those that do not).
            let [upstream, ...rest] = order;
            let whole = await rejectedInput(rules, upstream!, input);
            while (whole !== undefined && "param" in whole && rest.length > 0) {
              [upstream, ...rest] = rest;
              whole = await rejectedInput(rules, upstream!, input);
            }
            if (JSON.stringify(reasonOf(whole)) === JSON.stringify(said) && JSON.stringify(reasonOf(await rejectedInput(alone, upstream!, input))) === JSON.stringify(said)) hit = true;
          }
          if (!hit) untested.push(`${model}: ${part}`);
        }
      }
    }
    expect(untested, untested.join("\n")).toEqual([]);
  });

  // Each entry: a vendor limit moved by one where no run the catalog allows can tell the two apart, keyed
  // "<model>: <the moved condition>", with why.
  const EQUIVALENT: Readonly<Record<string, string>> = {
    "wan-3.0-reference-to-video: (duration ? duration : 6) + get_duration(videos) > 30": "the application always sends duration (the catalog default is 5), so the fallback is never read",
    "wan-3.0-reference-to-video: (duration ? duration : 4) + get_duration(videos) > 30": "the application always sends duration (the catalog default is 5), so the fallback is never read",
    "wan-3.0-video-edit: (duration ? duration : 6) + get_duration(video) > 30": "the application always sends duration (the catalog default is 5), so the fallback is never read",
    "wan-3.0-video-edit: (duration ? duration : 4) + get_duration(video) > 30": "the application always sends duration (the catalog default is 5), so the fallback is never read",
    "wan-3.0-video-edit: (duration ? duration : 5) + get_duration(video) > 31": "the catalog's duration is at most 15 and the vendor's source video at most 15 s, so no run passes 30",
  };

  /**
   * A condition with one of its numbers moved by one, each way, for every number it holds outside strings and regular
   * expressions; a `get_duration` keyword's `min=0` and 1000000, which stand for no bound there, are left alone.
   * @param when - The condition.
   * @returns Each moved condition.
   */
  const movedByOne = (when: string): string[] => {
    const masked = when.replace(/"[^"]*"|\/(?:[^/\\]|\\.)*\//g, (m) => " ".repeat(m.length));
    return [...masked.matchAll(/(?<![\w.$])\d+(?:\.\d+)?(?![\w.])/g)].flatMap((m) => {
      const n = Number(m[0]);
      const before = when.slice(0, m.index);
      if ((n === 1_000_000 && /(?:max|total)=\s*$/.test(before)) || (n === 0 && /min=\s*$/.test(before))) return [];
      const at = (v: number): string => `${when.slice(0, m.index)}${String(Math.round(v * 1000) / 1000)}${when.slice(m.index + m[0].length)}`;
      return [at(n + 1), at(n - 1)];
    });
  };

  it("holds each vendor limit at its bound: moving a number in it by one changes some VENDOR row's verdict on some upstream", async () => {
    const loose: string[] = [];
    const used = new Set<string>();
    for (const [model, definition] of Object.entries(models)) {
      const rejects = definition.rejects ?? [];
      if (rejects.length === 0) continue;
      const upstreams = definition.upstreams.map((b) => b.upstream);
      const runs = VENDOR.filter(([m]) => m === model).flatMap(([, refusedRow, takenRow]) => [run(withDefaults(model, refusedRow)), run(withDefaults(model, takenRow))]);
      /**
       * Whether each upstream takes each run, under some rules.
       * @param rules - The model's pricing rules.
       * @returns One verdict per run and upstream.
       */
      const verdicts = async (rules: ReturnType<typeof provider.pricingRules>): Promise<boolean[]> =>
        Promise.all(runs.flatMap((input) => upstreams.map(async (upstream) => (await rejectedInput(rules, upstream, input)) === undefined)));
      const before = await verdicts(provider.pricingRules(model));
      for (const [i, reject] of rejects.entries()) {
        if (ofTheGateway(reject.when)) continue;
        for (const when of movedByOne(reject.when)) {
          const key = `${model}: ${when}`;
          const moved = { ...definition, rejects: rejects.map((r, j) => (j === i ? { ...r, when } : r)) };
          const mutant = createProvider({ config: { ...config, media: { models: { [model]: moved } } }, keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
          const told = (await verdicts(mutant.pricingRules(model))).some((v, k) => v !== before[k]);
          if (EQUIVALENT[key] === undefined) {
            if (!told) loose.push(key);
          } else {
            used.add(key);
            if (told) loose.push(`${key}: listed in EQUIVALENT, but a VENDOR row tells it apart`);
          }
        }
      }
    }
    expect(loose, loose.join("\n")).toEqual([]);
    expect(Object.keys(EQUIVALENT).filter((key) => !used.has(key))).toEqual([]);
  });

  it("exercises every binding reject: a STATED row's run on that upstream is refused with exactly its reason, by that reject alone", async () => {
    const untested: string[] = [];
    for (const [model, { upstreams }] of Object.entries(models)) {
      const own = { ...provider.pricingRules(model), rejects: [] };
      for (const binding of upstreams) {
        const rows = STATED.filter(([m, u]) => m === model && u === binding.upstream).map(([, , refusedRow]) => run(withDefaults(model, refusedRow)));
        for (const reject of binding.rejects ?? []) {
          const said = reject.limit === undefined ? { reason: reject.reason } : { reason: reject.reason, limit: reject.limit };
          const expected = JSON.stringify(said);
          const alone = { ...own, upstreams: (own.upstreams as Record<string, unknown>[]).map((u) => (u.upstream === binding.upstream ? { ...u, rejects: [{ when: reject.when, ...said }] } : u)) };
          let hit = false;
          for (const input of rows) {
            if (JSON.stringify(reasonOf(await rejectedInput(own, binding.upstream, input))) === expected && JSON.stringify(reasonOf(await rejectedInput(alone, binding.upstream, input))) === expected) hit = true;
          }
          if (!hit) untested.push(`${model} on ${binding.upstream}: ${reject.when}`);
        }
      }
    }
    expect(untested, untested.join("\n")).toEqual([]);
  });

  it("cites for every vendor limit a page of the vendor's, not a script, a stylesheet or a built asset", () => {
    const built: string[] = [];
    for (const [model, { rejects }] of Object.entries(models)) {
      for (const { source } of rejects ?? []) {
        const path = new URL(source).pathname;
        if (/\.(js|css)$/.test(path) || /\/assets\//.test(path)) built.push(`${model}: ${source}`);
      }
    }
    expect(built, built.join("\n")).toEqual([]);
  });

  // Mirelo's /v3/models states max_prompt_chars 5000, and WaveSpeed refused 5001 characters (probed 2026-11-06).
  it("caps a sfx-1.6-text-to-audio prompt at Mirelo's 5000 characters on every upstream", () => {
    expect(catalogModels.get("sfx-1.6-text-to-audio")?.max_input_chars).toBe(5000);
  });

  it("prices a Krea run without style images at WaveSpeed's flat price and keeps the tie on WaveSpeed", async () => {
    const rules = provider.pricingRules("krea-v2-large-text-to-image");
    const input = run({ prompt: "a fox", params: { style_images: null } });
    expect(await estimateCost(rules, provider.availability("krea-v2-large-text-to-image"), input, { mode: "default" })).toMatchObject({ upstream: "wavespeed", usd: expect.closeTo(0.06, 6) });
    expect((await estimateCost(rules, provider.availability("krea-v2-large-text-to-image"), input, { mode: "cheapest" }))?.upstream).toBe("wavespeed");
  });
});
