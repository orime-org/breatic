// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every OpenRouter media binding's formula reproduces the price OpenRouter states for it, as `pnpm provider:prices`
 * stored it under `test/fixtures/upstream-prices/openrouter/` (inner#2160): an image endpoint's `pricing` lines, a
 * video model's `pricing_skus`, a speech model's price per character, a music model's price per request. A
 * token-priced image is counted at the tokens Google states an image consumes, and a video binding is held to the
 * endpoint whose price the formula is written from. The formula is OpenRouter's own price: the top-up fee is added
 * where a charge is rated, never in it.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { estimateCost, orderByPrice, rejectedInput, type EstimateInput } from "../../pricing/estimate.js";
import { priceUsd } from "../../pricing/evaluate.js";
import { createProvider } from "../../provider.js";
import type { MediaBinding } from "../schema.js";
import { ROOT, shipped, directKeys } from "./shipped.js";

/** What `pnpm provider:prices` stores for one OpenRouter model. */
interface PriceFact {
  provider_slug: string;
  pricing?: { billable: string; unit: string; cost_usd: number; variant?: string }[] | Record<string, string>;
  pricing_skus?: Record<string, string>;
}

/** One run of a formula: the fields it reads and what OpenRouter's stated price makes of them. */
interface PriceCase {
  readonly input: Readonly<Record<string, unknown>>;
  /** Clip lengths in seconds by upstream field, for a formula priced on its sources. */
  readonly durations?: Readonly<Record<string, readonly number[]>>;
  /** Frame sizes in pixels by upstream field, for a formula priced on them. */
  readonly pixels?: Readonly<Record<string, readonly number[]>>;
  /** The OpenRouter model whose stated price the run is held to, when a switch sends it to another than the binding's. */
  readonly fact?: string;
  readonly usd: (fact: PriceFact) => number;
}

/**
 * The output tokens Google states one image of Gemini 3.1 Flash Image consumes, by our resolution
 * (https://ai.google.dev/gemini-api/docs/pricing).
 */
const FLASH_IMAGE_TOKENS: Readonly<Record<string, number>> = { "0.5k": 747, "1k": 1120, "2k": 1680, "4k": 2520 };
/** The output tokens Google states one image of Gemini Nano Banana 3 consumes, by our resolution (same page). */
const NANO_BANANA_3_TOKENS: Readonly<Record<string, number>> = { "1k": 1120, "2k": 1680, "4k": 3780, "8k": 11340 };
/** The tokens Google states for Gemini 3 Pro Image: a 4K output image, and each input image (same page). */
const PRO_IMAGE_TOKENS = { output4k: 2000, input: 560 };

/**
 * A pricing line of an image endpoint.
 * @param billable - What it bills.
 * @param variant - Its variant; none for the plain line.
 * @returns What it costs, read from the fact.
 */
const line = (billable: string, variant?: string) => (fact: PriceFact): number => {
  const found = (fact.pricing as { billable: string; cost_usd: number; variant?: string }[]).find((l) => l.billable === billable && l.variant === variant);
  expect(found, `${billable} ${variant ?? ""}`).toBeDefined();
  return found!.cost_usd;
};
/**
 * A price per second among a video model's skus.
 * @param sku - The sku.
 * @returns Its price.
 */
const sku = (sku: string) => (fact: PriceFact): number => Number(fact.pricing_skus![sku]);

/**
 * HappyWan runs with Prime off and on (inner#2350), each held to the skus of the model it is sent to: the seconds it
 * makes and, with reference clips, the seconds of those clips.
 * @param clips - Whether the runs carry a reference clip.
 * @returns The cases.
 */
const happyWan = (clips: boolean): PriceCase[] => (["480p", "720p", "1080p"] as const).flatMap((resolution) => [false, true].map((prime): PriceCase => ({
  input: { resolution, duration: 5, prime, ...(clips ? { input_references: ["https://cdn.example/clip.mp4"] } : {}) },
  ...(clips ? { durations: { videos: [7] } } : {}),
  ...(prime ? { fact: "alibaba/happywan-prime" } : {}),
  usd: (f) => 5 * sku(`duration_seconds_${resolution}`)(f) + (clips ? 7 * sku(`input_video_seconds_${resolution}`)(f) : 0),
}))).concat(["", "_hdr"].map((hdr): PriceCase => ({
  // 4K, and HDR with it, run on Prime alone (inner#2496); a clip's seconds cost the same in both.
  input: { resolution: "4k", duration: 5, prime: true, ...(hdr === "" ? {} : { "provider.options.alibaba.dynamic_range": "hdr" }), ...(clips ? { input_references: ["https://cdn.example/clip.mp4"] } : {}) },
  ...(clips ? { durations: { videos: [7] } } : {}),
  fact: "alibaba/happywan-prime",
  usd: (f) => 5 * sku(`duration_seconds_4k${hdr}`)(f) + (clips ? 7 * sku("input_video_seconds_4k")(f) : 0),
})));

/**
 * A GPT Image 2.6 run on OpenRouter: OpenAI's own price for the image (as WaveSpeed lists it before its discount, since
 * OpenAI states its tokens per image only in a calculator), held to OpenRouter's output-image token price against
 * OpenAI's $30 a million, so a change of OpenRouter's rate fails here.
 * @param usd - OpenAI's price of the run at $30 a million output tokens.
 * @returns The run's price under OpenRouter's stated rate.
 */
const gptImage = (usd: number) => (fact: PriceFact): number => (usd * line("output_image")(fact)) / 0.00003;

const urls = (n: number): string[] => Array.from({ length: n }, (_, i) => `u${i}`);

const nanoBanana2: readonly PriceCase[] = Object.entries(FLASH_IMAGE_TOKENS).map(([resolution, tokens]) => ({ input: { resolution }, usd: (f) => tokens * line("output_image")(f) }));
/** Audio tokens a second of Gemini 3.8 Flash TTS output, as Google states (https://ai.google.dev/gemini-api/docs/pricing). */
const TTS_TOKENS_PER_SECOND = 25;
/** Output video tokens a second: width * height * 24 / 1024, as OpenRouter states for Seedance 2.0. */
const seedanceTokens = (width: number, height: number): number => (width * height * 24) / 1024;
/**
 * A case for every ratio at every resolution of a Seedance model on OpenRouter, each priced at the output size given.
 * @param sizes - Width and height of the output, by resolution and ratio.
 * @param seconds - The run's length.
 * @returns The cases.
 */
const seedanceGrid = (sizes: Readonly<Record<string, Readonly<Record<string, readonly [number, number]>>>>, seconds: number): PriceCase[] =>
  Object.entries(sizes).flatMap(([resolution, byRatio]) => Object.entries(byRatio).map(([ratio, [width, height]]) => ({
    input: { resolution, aspect_ratio: ratio, duration: seconds },
    usd: (f: PriceFact) => seconds * seedanceTokens(width, height) * sku("video_tokens")(f),
  })));
/** Seedance 2.0 Fast's output size by resolution and ratio, ByteDance's own: a real 480p 1:1 run came out and was billed at 640x640, where OpenRouter lists 480x480. */
const FAST_SIZES = {
  "480p": { "16:9": [864, 496], "4:3": [752, 560], "1:1": [640, 640], "3:4": [560, 752], "9:16": [496, 864], "21:9": [992, 432] },
  "720p": { "16:9": [1280, 720], "4:3": [1112, 834], "1:1": [960, 960], "3:4": [834, 1112], "9:16": [720, 1280], "21:9": [1470, 630] },
} as const;
const nanoBanana3: readonly PriceCase[] = Object.entries(NANO_BANANA_3_TOKENS).map(([resolution, tokens]) => ({ input: { resolution }, usd: (f) => tokens * line("output_image")(f) }));
const seedream = (images: number): readonly PriceCase[] => [
  { input: { resolution: "1k", input_references: urls(images) }, usd: (f) => line("output_image")(f) + images * line("input_image")(f) },
  { input: { resolution: "1.5k", input_references: urls(images) }, usd: (f) => line("output_image")(f) + images * line("input_image")(f) },
  { input: { resolution: "2k", input_references: urls(images) }, usd: (f) => line("output_image", "high_resolution")(f) + images * line("input_image")(f) },
];

/** The cases of each model's OpenRouter binding. */
const CASES: Readonly<Record<string, readonly PriceCase[]>> = {
  "grok-imagine-image-v2.0-text-to-image": [
    { input: { resolution: "1k" }, usd: line("output_image", "medium_1k") },
    { input: { resolution: "2k" }, usd: line("output_image", "medium_2k") },
  ],
  "nano-banana-2": nanoBanana2,
  "nano-banana-2-relight": nanoBanana2,
  "nano-banana-2-quick-edit": nanoBanana2,
  "nano-banana-3-text-to-image": nanoBanana3,
  "nano-banana-3-edit": nanoBanana3,
  "riverflow-2.0-pro-text-to-image": [
    { input: { resolution: "1k" }, usd: line("output_image") },
    { input: { resolution: "2k" }, usd: line("output_image", "2k") },
    { input: { resolution: "4k" }, usd: line("output_image", "4k") },
  ],
  "krea-v2-large-text-to-image": [{ input: {}, usd: line("output_image") }],
  "muse-image-2-text-to-image": [{ input: {}, usd: line("output_image") }],
  "muse-image-2-edit": [{ input: { input_references: [{ type: "image_url", image_url: { url: "https://cdn.example/a.png" } }] }, usd: line("output_image") }],
  "recraft-v4-style-text-to-image": [{ input: { input_references: urls(3) }, usd: (f) => line("output_image")(f) + line("input_reference")(f) }],
  "seedream-v4.5-edit": [{ input: { input_references: urls(1) }, usd: (f) => line("output_image")(f) + line("input_image")(f) }],
  "nano-banana-pro-edit-ultra": [
    { input: { resolution: "4k", input_references: urls(1) }, usd: (f) => PRO_IMAGE_TOKENS.output4k * line("output_image")(f) + PRO_IMAGE_TOKENS.input * line("input_image")(f) },
    { input: { resolution: "4k", input_references: urls(14) }, usd: (f) => PRO_IMAGE_TOKENS.output4k * line("output_image")(f) + 14 * PRO_IMAGE_TOKENS.input * line("input_image")(f) },
  ],
  // inner#2438: Muse Video 2 bills each second of 720p output; reference images and audio add nothing.
  "muse-video-2-text-to-video": [{ input: { duration: 5 }, usd: (f) => 5 * sku("video_output_seconds_720p")(f) }],
  "muse-video-2-reference-to-video": [
    { input: { duration: 12, input_references: ["https://cdn.example/a.png"] }, usd: (f) => 12 * sku("video_output_seconds_720p")(f) },
    // A reference clip's seconds are billed at the input-video rate (inner#2425).
    {
      input: { duration: 8, input_references: ["https://cdn.example/clip.mp4"] },
      durations: { videos: [7] },
      usd: (f) => 8 * sku("video_output_seconds_720p")(f) + 7 * sku("video_input_seconds")(f),
    },
  ],
  "happyhorse-1.1-reference-to-video": [
    // Measured through OpenRouter (inner#2160): a 3 s or 4 s run is billed as 5 s at 720p and 1080p; 6 s as 6 s.
    { input: { resolution: "1080p", duration: 3 }, usd: (f) => 5 * sku("duration_seconds_1080p")(f) },
    { input: { resolution: "720p", duration: 3 }, usd: (f) => 5 * sku("duration_seconds_720p")(f) },
    { input: { resolution: "720p", duration: 4 }, usd: (f) => 5 * sku("duration_seconds_720p")(f) },
    { input: { resolution: "720p", duration: 5 }, usd: (f) => 5 * sku("duration_seconds_720p")(f) },
    { input: { resolution: "720p", duration: 6 }, usd: (f) => 6 * sku("duration_seconds_720p")(f) },
    { input: { resolution: "1080p", duration: 15 }, usd: (f) => 15 * sku("duration_seconds_1080p")(f) },
  ],
  "flux-3-start-end-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: (f) => (5 * sku("cents_per_second_output_720p")(f)) / 100 },
    { input: { resolution: "1080p", duration: 20 }, usd: (f) => (20 * sku("cents_per_second_output_1080p")(f)) / 100 },
  ],
  // Seed Audio 1.5 is priced per second of output audio (its endpoint's completion price), estimated on the length
  // chosen, or on the sources' seconds where there is none; Seed TTS 3.0 per input character (its prompt price).
  "seed-audio-1.5": [{ input: { duration: 30 }, usd: (f) => 30 * Number((f.pricing as Record<string, string>).completion) }],
  // The listed `completion` excludes video: a request with a video reference is billed at the endpoint's video rate, which
  // only the TTS guide states (https://openrouter.ai/docs/guides/overview/multimodal/tts).
  "seed-audio-1.5-video-to-audio": [{ input: { input_references: ["v", "a"] }, durations: { input_references: [10, 5], video: [10] }, usd: () => 10 * 0.015 }],
  "seed-audio-1.5-stem-separation": [{ input: { input_references: ["a"] }, durations: { input_references: [60] }, usd: (f) => 60 * Number((f.pricing as Record<string, string>).completion) }],
  "seed-tts-3.0": [{ input: { input: "x".repeat(1000) }, usd: (f) => 1000 * Number((f.pricing as Record<string, string>).prompt) }],
  "elevenlabs-v3": [{ input: { input: "x".repeat(1000) }, usd: (f) => 1000 * Number((f.pricing as Record<string, string>).prompt) }],
  "gpt-image-2.6-sunburst-text-to-image": [
    { input: { quality: "medium", resolution: "1k" }, usd: gptImage(0.05) },
    { input: { quality: "max", resolution: "1k" }, usd: gptImage(0.25) },
  ],
  "gpt-image-2.6-sunburst-edit": [
    { input: { quality: "medium", resolution: "1k", input_references: ["a"] }, usd: gptImage(0.065) },
    { input: { quality: "high", resolution: "1k", input_references: ["a", "b", "c"] }, usd: gptImage(0.105) },
  ],
  "gpt-image-2.6-flare-text-to-image": [
    { input: { quality: "medium", resolution: "1k" }, usd: gptImage(0.05) },
    { input: { quality: "max", resolution: "1k" }, usd: gptImage(0.25) },
  ],
  "gpt-image-2.6-flare-edit": [
    { input: { quality: "medium", resolution: "1k", input_references: ["a"] }, usd: gptImage(0.065) },
    { input: { quality: "high", resolution: "1k", input_references: ["a", "b", "c"] }, usd: gptImage(0.105) },
  ],
  "seedream-v5.5-text-to-image": seedream(0),
  "seedream-v5.5-edit": seedream(2),
  "gpt-image-2.6-sunburst-panorama": [
    { input: { quality: "medium", resolution: "1k" }, usd: gptImage(0.05) },
    { input: { quality: "max", resolution: "1k" }, usd: gptImage(0.25) },
  ],
  "gpt-image-2.6-flare-panorama": [
    { input: { quality: "medium", resolution: "1k" }, usd: gptImage(0.05) },
    { input: { quality: "max", resolution: "1k" }, usd: gptImage(0.25) },
  ],
  "gpt-image-2.6-sunburst-seam-repair": [{ input: { quality: "low", resolution: "1k", input_references: ["a"] }, usd: gptImage(0.045) }],
  // Its own call alone, with and without a reference; the repair a reference adds is priced by its own entry.
  "seedream-v5.5-panorama": [...seedream(0), ...seedream(1)],
  "seedance-2.5-text-to-video": [
    { input: { resolution: "480p", aspect_ratio: "16:9", duration: 4 }, usd: (f) => 4 * seedanceTokens(854, 480) * sku("video_tokens")(f) },
    { input: { resolution: "720p", aspect_ratio: "21:9", duration: 5 }, usd: (f) => 5 * seedanceTokens(1470, 630) * sku("video_tokens")(f) },
    { input: { resolution: "1080p", aspect_ratio: "1:1", duration: 10 }, usd: (f) => 10 * seedanceTokens(1440, 1440) * sku("video_tokens_1080p")(f) },
    { input: { resolution: "1080p", aspect_ratio: "4:3", duration: 5 }, usd: (f) => 5 * seedanceTokens(1664, 1248) * sku("video_tokens_1080p")(f) },
    { input: { resolution: "1080p", aspect_ratio: "21:9", duration: 5 }, usd: (f) => 5 * seedanceTokens(2206, 946) * sku("video_tokens_1080p")(f) },
    { input: { resolution: "1080p", aspect_ratio: "9:16", duration: 30 }, usd: (f) => 30 * seedanceTokens(1080, 1920) * sku("video_tokens_1080p")(f) },
  ],
  "seedance-2.5-image-to-video": [
    // The image decides the shape; the estimate takes the largest size the resolution comes out at, an upper bound.
    { input: { resolution: "480p", duration: 4 }, usd: (f) => 4 * (428544 * 24 / 1024) * sku("video_tokens")(f) },
    { input: { resolution: "720p", duration: 5 }, usd: (f) => 5 * (927408 * 24 / 1024) * sku("video_tokens")(f) },
    { input: { resolution: "1080p", duration: 12 }, usd: (f) => 12 * seedanceTokens(2206, 946) * sku("video_tokens_1080p")(f) },
  ],
  // inner#2428: Seedance 2.6 at the sizes ByteDance makes.
  "seedance-2.6-text-to-video": [
    { input: { resolution: "720p", aspect_ratio: "16:9", duration: 4 }, usd: (f) => 4 * seedanceTokens(1280, 720) * sku("video_tokens")(f) },
    { input: { resolution: "720p", aspect_ratio: "21:9", duration: 5 }, usd: (f) => 5 * seedanceTokens(1470, 630) * sku("video_tokens")(f) },
    { input: { resolution: "1080p", aspect_ratio: "1:1", duration: 10 }, usd: (f) => 10 * seedanceTokens(1440, 1440) * sku("video_tokens_1080p")(f) },
    { input: { resolution: "1080p", aspect_ratio: "9:16", duration: 30 }, usd: (f) => 30 * seedanceTokens(1080, 1920) * sku("video_tokens_1080p")(f) },
    { input: { resolution: "4k", aspect_ratio: "16:9", duration: 5 }, usd: (f) => 5 * seedanceTokens(3840, 2160) * sku("video_tokens_4k")(f) },
    { input: { resolution: "4k", aspect_ratio: "1:1", duration: 4 }, usd: (f) => 4 * seedanceTokens(2880, 2880) * sku("video_tokens_4k")(f) },
    { input: { resolution: "4k", aspect_ratio: "3:4", duration: 4 }, usd: (f) => 4 * seedanceTokens(2494, 3326) * sku("video_tokens_4k")(f) },
    { input: { resolution: "4k", aspect_ratio: "21:9", duration: 4 }, usd: (f) => 4 * seedanceTokens(4398, 1886) * sku("video_tokens_4k")(f) },
  ],
  "seedance-2.6-image-to-video": [
    // The image decides the shape; the estimate takes the largest size the resolution comes out at, an upper bound.
    { input: { resolution: "720p", duration: 5 }, usd: (f) => 5 * (927408 * 24 / 1024) * sku("video_tokens")(f) },
    { input: { resolution: "1080p", duration: 12 }, usd: (f) => 12 * seedanceTokens(2206, 946) * sku("video_tokens_1080p")(f) },
    { input: { resolution: "4k", duration: 5 }, usd: (f) => 5 * seedanceTokens(3326, 2494) * sku("video_tokens_4k")(f) },
  ],
  // Seedance 2.5 Flash and 2.0 Fast at the size each resolution and ratio comes out at, inner#2037.
  "seedance-2.5-flash-text-to-video": seedanceGrid({
    "480p": { "16:9": [854, 480], "4:3": [752, 560], "1:1": [640, 640], "3:4": [560, 752], "9:16": [480, 854], "21:9": [992, 432] },
    "720p": { "16:9": [1280, 720], "4:3": [1112, 834], "1:1": [960, 960], "3:4": [834, 1112], "9:16": [720, 1280], "21:9": [1470, 630] },
  }, 5),
  "seedance-2.5-flash-image-to-video": [
    // The image decides the shape; the estimate takes the largest size the resolution comes out at, an upper bound.
    { input: { resolution: "480p", duration: 5 }, usd: (f) => 5 * seedanceTokens(992, 432) * sku("video_tokens")(f) },
    { input: { resolution: "720p", duration: 12 }, usd: (f) => 12 * seedanceTokens(1112, 834) * sku("video_tokens")(f) },
  ],
  "seedance-2.0-fast-text-to-video": seedanceGrid(FAST_SIZES, 4),
  "seedance-2.0-fast-image-to-video": [
    // A ratio the user picks is priced at its size; one that follows the image at the largest size of the resolution.
    ...seedanceGrid(FAST_SIZES, 6),
    { input: { resolution: "480p", duration: 5 }, usd: (f) => 5 * seedanceTokens(992, 432) * sku("video_tokens")(f) },
    { input: { resolution: "720p", duration: 10 }, usd: (f) => 10 * seedanceTokens(1112, 834) * sku("video_tokens")(f) },
  ],
  "gemini-3.8-flash-text-to-speech": [
    // 126 ASCII characters read as 10 seconds of audio (a real run read 48 in 3.8 s) and 31.5 input tokens (four characters a token)...
    { input: { input: "x".repeat(126) }, usd: (f) => 10 * TTS_TOKENS_PER_SECOND * Number((f.pricing as Record<string, string>).completion) + 31.5 * Number((f.pricing as Record<string, string>).prompt) },
    // ...Han read at 4.3 characters a second, Kana at 6.7 and Hangul at 5.9 (real runs: 48 Han in 11.11 s, 59 Kana in
    // 8.8 s, 46 Hangul with 19 spaces and stops in 9.34 s), each an input token...
    { input: { input: "狐".repeat(43) }, usd: (f) => 10 * TTS_TOKENS_PER_SECOND * Number((f.pricing as Record<string, string>).completion) + 43 * Number((f.pricing as Record<string, string>).prompt) },
    { input: { input: "きつね".repeat(67) }, usd: (f) => 30 * TTS_TOKENS_PER_SECOND * Number((f.pricing as Record<string, string>).completion) + 201 * Number((f.pricing as Record<string, string>).prompt) },
    { input: { input: "여우".repeat(59) }, usd: (f) => 20 * TTS_TOKENS_PER_SECOND * Number((f.pricing as Record<string, string>).completion) + 118 * Number((f.pricing as Record<string, string>).prompt) },
    // ...the iteration and closing marks and compatibility ideographs read as Han, Katakana's small and halfwidth forms
    // as Kana, Hangul's compatibility jamo as Hangul...
    { input: { input: "々〆〇豈".repeat(43) + "ㇰｷﾟ".repeat(67) + "ㄱ".repeat(59) }, usd: (f) => 80 * TTS_TOKENS_PER_SECOND * Number((f.pricing as Record<string, string>).completion) + 432 * Number((f.pricing as Record<string, string>).prompt) },
    // ...and every other script read as Latin text is: 126 Cyrillic characters as 10 seconds, each an input token.
    { input: { input: "ж".repeat(126) }, usd: (f) => 10 * TTS_TOKENS_PER_SECOND * Number((f.pricing as Record<string, string>).completion) + 126 * Number((f.pricing as Record<string, string>).prompt) },
  ],
  "happywan-text-to-video": happyWan(false),
  "happywan-image-to-video": happyWan(false),
  "happywan-reference-to-video": happyWan(true),
  // Billed by the megapixels made, a second at a time (inner#2504).
  "flux-3-video-upscale": [[1, "creative"], [0, "precise"]].map(([creativity, mode]): PriceCase => ({
    input: { creativity, upscale_factor: 2 }, durations: { video: [7.5] }, pixels: { video: [1280 * 720] },
    usd: (f) => 7.5 * 3.6864 * sku(`cents_per_megapixel_second_${mode}`)(f) / 100,
  })),
  "lyria-3-pro-music": [{ input: {}, usd: (f) => Number((f.pricing as Record<string, string>).request) }],
};

const config = shipped();
const provider = createProvider({ config, keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const bindings = Object.entries(config.media.models).flatMap(([model, { upstreams }]) => upstreams.filter((b) => b.upstream === "openrouter").map((binding) => ({ model, binding })));

/**
 * The price fact stored for an OpenRouter model.
 * @param binding - Its binding.
 * @returns The fact.
 */
function factOf(binding: Pick<MediaBinding, "model_id">): PriceFact {
  const path = resolve(ROOT, "packages/provider/test/fixtures/upstream-prices/openrouter", `${binding.model_id}.json`);
  return (JSON.parse(readFileSync(path, "utf8")) as { price: PriceFact }).price;
}

describe("OpenRouter's prices in the shipped configuration", () => {
  it("cover exactly the models bound to OpenRouter", () => {
    expect(bindings.map((b) => b.model).sort()).toEqual(Object.keys(CASES).sort());
  });

  describe.each(bindings)("$model", ({ model, binding }) => {
    it("prices every case as OpenRouter's stated price does", async () => {
      const fact = factOf(binding);
      const { base_price, formula, discount_rate } = binding.pricing as { base_price: number; formula: string; discount_rate: number };
      for (const c of CASES[model] ?? []) {
        const usd = await priceUsd({ basePrice: base_price, formula, discountRate: discount_rate }, c.input, c.durations ?? {}, c.pixels);
        expect(usd, JSON.stringify(c.input)).toBeCloseTo(c.usd(c.fact === undefined ? fact : factOf({ model_id: c.fact })), 9);
      }
    });

    it("holds a video run to the endpoint its price is written from", () => {
      if (binding.api !== "video") return;
      expect(binding.fixed?.["provider.only"]).toEqual([factOf(binding).provider_slug]);
    });
  });
});

describe("a Seedance 2.5 image-to-video run on OpenRouter, whose shape the input image decides (inner#2160)", () => {
  it("is quoted as an upper bound", async () => {
    const run: EstimateInput = { params: { resolution: "1080p", duration: 5, image: "https://a/x.png" }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] };
    const estimate = await estimateCost(provider.pricingRules("seedance-2.5-image-to-video"), provider.availability("seedance-2.5-image-to-video"), run, { mode: "upstream", upstream: "openrouter" });
    expect(estimate).toMatchObject({ upstream: "openrouter", bound: "at_most" });
  });
});

describe("a run with a value OpenRouter cannot take", () => {
  const run = (input: Partial<EstimateInput>): EstimateInput => ({ params: {}, prompt: "", durations: {}, placeholders: [], durationsMissing: [], ...input });
  const line1000 = "x".repeat(1000);

  it("goes to OpenRouter while it is the cheapest, and past it for a voice OpenRouter does not have", async () => {
    const rules = provider.pricingRules("elevenlabs-v3");
    const availability = provider.availability("elevenlabs-v3");
    const adam = run({ prompt: line1000, params: { voice_id: "Adam" } });
    expect((await estimateCost(rules, availability, adam, { mode: "default" }))?.upstream).toBe("openrouter");
    const aria = run({ prompt: line1000, params: { voice_id: "Aria" } });
    expect(await rejectedInput(rules, "openrouter", aria)).toBeDefined();
    expect((await orderByPrice(rules, availability, aria)).map((e) => e.upstream)).not.toContain("openrouter");
    expect((await estimateCost(rules, availability, aria, { mode: "default" }))?.upstream).toBe("wavespeed");
  });
});

describe("the default route of a Seedance run, now that OpenRouter serves Seedance 2.5 Flash and 2.0 Fast (inner#2037)", () => {
  const run = (params: Record<string, unknown>): EstimateInput => ({ params, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
  /**
   * Each upstream's estimate of a run, cheapest first, OpenRouter's top-up fee in its own.
   * @param model - The model.
   * @param params - The run's params.
   * @returns Upstream and price.
   */
  const order = async (model: string, params: Record<string, unknown>): Promise<[string, number][]> =>
    (await orderByPrice(provider.pricingRules(model), provider.availability(model), run(params))).map((e) => [e.upstream, e.usd]);
  const fee = 1 + (config.upstreams.openrouter?.top_up_fee ?? 0);

  it("opens a 5 s 480p 16:9 Seedance 2.5 Flash text run on OpenRouter, below WaveSpeed's $0.54", async () => {
    const params = { aspect_ratio: "16:9", duration: 5, generate_audio: true, resolution: "480p" };
    const priced = await order("seedance-2.5-flash-text-to-video", params);
    expect(priced.map(([u]) => u)).toEqual(["openrouter", "wavespeed"]);
    expect(priced[0]![1]).toBeCloseTo(0.33626 * fee, 4);
    expect(priced[1]![1]).toBeCloseTo(0.54, 6);
    expect((await estimateCost(provider.pricingRules("seedance-2.5-flash-text-to-video"), provider.availability("seedance-2.5-flash-text-to-video"), run(params), { mode: "default" }))?.upstream).toBe("openrouter");
  });

  it("opens a 1080p Seedance 2.5 Flash text run on WaveSpeed, the one upstream that renders it", async () => {
    const params = { aspect_ratio: "16:9", duration: 5, generate_audio: true, resolution: "1080p" };
    expect(await order("seedance-2.5-flash-text-to-video", params)).toEqual([["wavespeed", expect.closeTo(2.7, 6)]]);
    expect((await estimateCost(provider.pricingRules("seedance-2.5-flash-text-to-video"), provider.availability("seedance-2.5-flash-text-to-video"), run(params), { mode: "default" }))?.upstream).toBe("wavespeed");
  });

  it("opens a 1080p 21:9 Seedance 2.6 text run on OpenRouter, billed at 2206x946 like ByteDance's own (inner#2512)", async () => {
    expect((await order("seedance-2.6-text-to-video", { aspect_ratio: "21:9", duration: 5, resolution: "1080p" })).map(([u]) => u)).toEqual(["openrouter", "wavespeed"]);
  });

  it("prices a 4 s 480p 16:9 Seedance 2.0 Fast text run on OpenRouter at $0.225 before the fee, below WaveSpeed's $0.32", async () => {
    const params = { aspect_ratio: "16:9", duration: 4, generate_audio: true, resolution: "480p" };
    const priced = await order("seedance-2.0-fast-text-to-video", params);
    expect(priced.map(([u]) => u)).toEqual(["openrouter", "wavespeed"]);
    expect(priced[0]![1] / fee).toBeCloseTo(0.22499, 4);
    expect(priced[1]![1]).toBeCloseTo(0.32, 6);
  });
});
