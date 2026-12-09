// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seed Audio 1.5 and Seed TTS 3.0 (inner#2082): what OpenRouter is sent for each, and which upstream takes which run.
 * The WaveSpeed bodies are in `media/wavespeed/__tests__/seed-audio-1.5.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { estimateCost, orderByPrice, rejectedInput, type EstimateInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import type { MediaBinding } from "../schema.js";
import { shipped, directKeys } from "./shipped.js";

const config = shipped();
const provider = createProvider({ config, keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });

const CLIP = "https://cdn.example/video/clip.mp4";
const VOICE = "https://cdn.example/audio/voice.mp3";
const PICTURE = "https://cdn.example/image/scene.png";

/**
 * A model's binding on an upstream.
 * @param model - The model.
 * @param upstream - The upstream.
 * @returns The binding.
 */
const bindingOf = (model: string, upstream: string): MediaBinding => provider.config.models[model]!.find((b) => b.upstream === upstream)!;

/**
 * A run as the application prepares it.
 * @param input - What differs from an empty run.
 * @returns The run.
 */
const run = (input: Partial<EstimateInput>): EstimateInput => ({ params: {}, prompt: "", durations: {}, placeholders: [], durationsMissing: [], ...input });

/**
 * The upstreams that take a run, cheapest first.
 * @param model - The model.
 * @param input - The run.
 * @returns The upstreams.
 */
const takers = async (model: string, input: Partial<EstimateInput>): Promise<string[]> =>
  (await orderByPrice(provider.pricingRules(model), provider.availability(model), run(input))).map((e) => e.upstream);

describe("Seed Audio 1.5 text to audio", () => {
  const MODEL = "seed-audio-1.5";
  const base = { voice_id: "auto", speed: 1, duration: 30 };

  it("is bound to WaveSpeed and then OpenRouter", () => {
    expect(provider.config.models[MODEL]!.map((b) => [b.upstream, b.weight, b.model_id])).toEqual([
      ["wavespeed", 1, "bytedance/seed-audio-1.5/text-to-audio"],
      ["openrouter", 2, "bytedance-seed/seed-audio-1-5"],
    ]);
  });

  it("sends OpenRouter a chosen voice, and none while the prompt describes it", () => {
    expect(buildBody(bindingOf(MODEL, "openrouter"), { prompt: "\"Hi.\"", params: { ...base, voice_id: "Jihoon" } })).toEqual({
      input: "\"Hi.\"", voice: "지훈", speed: 1, response_format: "mp3",
    });
    expect(buildBody(bindingOf(MODEL, "openrouter"), { prompt: "rain", params: base })).toEqual({ input: "rain", speed: 1, response_format: "mp3" });
  });

  it("sends OpenRouter voice samples and a picture as input references, named as OpenRouter names them", () => {
    expect(buildBody(bindingOf(MODEL, "openrouter"), { prompt: "{{ref:audios:1}} and {{ref:audios:2}} talk", params: { ...base, audios: [VOICE, VOICE] } })).toEqual({
      input: "@Audio 1 and @Audio 2 talk",
      speed: 1,
      input_references: [{ type: "input_audio", input_audio: { url: VOICE } }, { type: "input_audio", input_audio: { url: VOICE } }],
      response_format: "mp3",
    });
    expect(buildBody(bindingOf(MODEL, "openrouter"), { prompt: "{{ref:images:1}} at night", params: { ...base, images: [PICTURE] } })).toMatchObject({
      input: "@Image1 at night",
      input_references: [{ type: "image_url", image_url: { url: PICTURE } }],
    });
  });

  it("leaves a chosen voice and any reference to OpenRouter, the one upstream that takes them", async () => {
    expect(await takers(MODEL, { prompt: "rain", params: base })).toEqual(["openrouter", "wavespeed"]);
    expect(await takers(MODEL, { prompt: "rain", params: { ...base, voice_id: "Tim" } })).toEqual(["openrouter"]);
    expect(await takers(MODEL, { prompt: "rain", params: { ...base, audios: [VOICE] } })).toEqual(["openrouter"]);
    expect(await takers(MODEL, { prompt: "rain", params: { ...base, images: [PICTURE] } })).toEqual(["openrouter"]);
  });

  it("refuses a picture with voice samples, and a chosen voice with any reference, in OpenRouter's words", async () => {
    const rules = provider.pricingRules(MODEL);
    expect(await rejectedInput(rules, "openrouter", run({ prompt: "rain", params: { ...base, images: [PICTURE], audios: [VOICE] } }))).toMatchObject({ reason: expect.stringContaining("excluded") });
    expect(await rejectedInput(rules, "openrouter", run({ prompt: "rain", params: { ...base, voice_id: "Tim", audios: [VOICE] } }))).toMatchObject({ reason: expect.stringContaining("excluded") });
    expect(await rejectedInput(rules, "openrouter", run({ prompt: "rain", params: { ...base, voice_id: "Tim", images: [PICTURE] } }))).toMatchObject({ reason: expect.stringContaining("excluded") });
  });

  it("prices WaveSpeed on the length chosen, at least 10 s, and OpenRouter on the same seconds of output", async () => {
    const rules = provider.pricingRules(MODEL);
    const availability = provider.availability(MODEL);
    const priced = async (upstream: string, duration: number): Promise<number | undefined> =>
      (await estimateCost(rules, availability, run({ prompt: "rain", params: { ...base, duration } }), { mode: "upstream", upstream }))?.usd;
    expect(await priced("wavespeed", 5)).toBeCloseTo(0.06, 6);
    expect(await priced("wavespeed", 30)).toBeCloseTo(0.18, 6);
    const fee = 1 + (config.upstreams.openrouter?.top_up_fee ?? 0);
    expect(await priced("openrouter", 30)).toBeCloseTo(0.075 * fee, 6);
  });
});

describe("Seed Audio 1.5 video to audio", () => {
  const MODEL = "seed-audio-1.5-video-to-audio";

  it("sends OpenRouter the video and the voice samples as input references", () => {
    expect(buildBody(bindingOf(MODEL, "openrouter"), { prompt: "{{ref:audios:1}} narrates", params: { video: CLIP, audios: [VOICE] } })).toEqual({
      input: "@Audio 1 narrates",
      input_references: [{ type: "video_url", video_url: { url: CLIP } }, { type: "input_audio", input_audio: { url: VOICE } }],
      response_format: "mp3",
    });
  });

  it("keeps a run past three voice samples off OpenRouter and on WaveSpeed, which takes six", async () => {
    const three = { video: CLIP, audios: [VOICE, VOICE, VOICE] };
    const four = { video: CLIP, audios: [VOICE, VOICE, VOICE, VOICE] };
    const durations = (n: number): Record<string, number[]> => ({ video: [10], audios: Array<number>(n).fill(5) });
    expect(await takers(MODEL, { prompt: "a fox", params: three, durations: durations(3) })).toContain("openrouter");
    expect(await takers(MODEL, { prompt: "a fox", params: four, durations: durations(4) })).toEqual(["wavespeed"]);
  });

  it("prices WaveSpeed on the input video's seconds, capped at 360", async () => {
    const rules = provider.pricingRules(MODEL);
    const priced = async (seconds: number): Promise<number | undefined> =>
      (await estimateCost(rules, provider.availability(MODEL), run({ prompt: "a fox", params: { video: CLIP }, durations: { video: [seconds] } }), { mode: "upstream", upstream: "wavespeed" }))?.usd;
    expect(await priced(9.2)).toBeCloseTo(0.36, 6);
    expect(await priced(360)).toBeCloseTo(12.96, 6);
  });
});

describe("Seed Audio 1.5 stem separation", () => {
  const MODEL = "seed-audio-1.5-stem-separation";

  it("asks OpenRouter for speech, effects and music on separate tracks of the source", () => {
    expect(buildBody(bindingOf(MODEL, "openrouter"), { prompt: "", params: { audio: VOICE } })).toEqual({
      input: "all speech in one track, all sound effects in one track, all music in one track",
      separate_tracks: true,
      input_references: [{ type: "input_audio", input_audio: { url: VOICE } }],
      response_format: "mp3",
    });
  });
});

describe("Seed TTS 3.0", () => {
  const MODEL = "seed-tts-3.0";

  it("sends OpenRouter the text, voice, delivery instructions and speed", () => {
    expect(buildBody(bindingOf(MODEL, "openrouter"), {
      prompt: "Hello there.",
      params: { voice_id: "multi_female_sarah_v3_uranus_bigtts", instructions: "warm and slow", speed: 0.8 },
    })).toEqual({ input: "Hello there.", voice: "multi_female_sarah_v3_uranus_bigtts", instructions: "warm and slow", speed: 0.8, response_format: "mp3" });
  });

  it("prices OpenRouter's $20 a million characters", async () => {
    const estimate = await estimateCost(provider.pricingRules(MODEL), provider.availability(MODEL), run({ prompt: "x".repeat(1000), params: { voice_id: "multi_female_sarah_v3_uranus_bigtts", speed: 1 } }), { mode: "upstream", upstream: "openrouter" });
    const fee = 1 + (config.upstreams.openrouter?.top_up_fee ?? 0);
    expect(estimate?.usd).toBeCloseTo(0.02 * fee, 9);
  });
});
