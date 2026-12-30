// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * FLUX.3 video upscale on OpenRouter (inner#2504): billed by the pixels made, so its estimate follows the source's frame,
 * and the only upstream that reads a prompt while adding detail.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { assess, type EstimateInput, type RejectedInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped } from "./shipped.js";

const MODEL = "flux-3-video-upscale";
const VIDEO = "https://a.example/a.mp4";
const entry = catalog().models.find((m) => m.name === MODEL)!;

/**
 * A provider holding some upstreams' keys.
 * @param held - The key variables held.
 * @returns The provider.
 */
function providerWith(held: readonly string[]): ReturnType<typeof createProvider> {
  return createProvider({ config: shipped(), keyOf: (name) => (held.includes(name) ? "k" : undefined), llmMaxRetries: 0, cleanText: (t) => t });
}

const both = providerWith(["WAVESPEED_API_KEY", "OPENROUTER_API_KEY"]);
const wavespeed = providerWith(["WAVESPEED_API_KEY"]);

/**
 * A run of the tool on a ten second clip.
 * @param params - The settings that differ from the catalog's defaults.
 * @param more - What else is known of it; no frame size unless given.
 * @returns The run.
 */
function run(params: Record<string, unknown>, more: Partial<EstimateInput> = {}): EstimateInput {
  return { params: resolvedParams(entry, { video: VIDEO, ...params }), prompt: "", durations: { video: [10] }, placeholders: [], durationsMissing: [], ...more };
}

describe("the price of a creative enlargement", () => {
  // OpenRouter's list on 2026-12-30: $0.05 a megapixel-second adding detail, $0.035 staying faithful.
  it.each([
    ["1280x720 twice, adding detail", 1280 * 720, { creativity: 1, upscale_factor: 2 }, 1.8432],
    ["1280x720 twice, faithful", 1280 * 720, { creativity: 0, upscale_factor: 2 }, 1.290_24],
    ["1920x1080 twice, adding detail", 1920 * 1080, { creativity: 1, upscale_factor: 2 }, 4.1472],
    ["1920x1080 five times, stopped at the largest frame", 1920 * 1080, { creativity: 1, upscale_factor: 5 }, 6.875],
    ["2560x1440 three times, faithful, stopped at the largest frame", 2560 * 1440, { creativity: 0, upscale_factor: 3 }, 4.8125],
  ])("%s", async (_label, pixels, params, usd) => {
    const read = await assess(both.pricingRules(MODEL), "openrouter", run(params, { pixels: { video: [pixels] } }));
    expect(read).toEqual({ estimate: { usd: expect.closeTo(usd, 9), bound: "exact", upstream: "openrouter" } });
  });

  it("is at most the largest frame's where the source's size is not known", async () => {
    const read = await assess(both.pricingRules(MODEL), "openrouter", run({}));
    expect(read).toEqual({ estimate: { usd: expect.closeTo(6.875, 9), bound: "at_most", upstream: "openrouter" } });
  });

  it("is at least a second's where the source's length is not known", async () => {
    const read = await assess(both.pricingRules(MODEL), "openrouter", run({}, { durations: {}, durationsMissing: ["video"], pixels: { video: [1280 * 720] } }));
    expect(read).toEqual({ estimate: { usd: expect.closeTo(0.184_32, 9), bound: "at_least", upstream: "openrouter" } });
  });
});

describe("where a creative enlargement runs", () => {
  it.each([[undefined], [640 * 360], [2560 * 1440]])("goes to OpenRouter first whatever the frame (%s pixels)", async (pixels) => {
    for (const creativity of [0, 1]) {
      const input = run({ creativity, upscale_factor: 3 }, pixels === undefined ? {} : { pixels: { video: [pixels] } });
      expect(await both.estimate(MODEL, input, { mode: "default" })).toMatchObject({ upstream: "openrouter" });
    }
  });

  it("falls to WaveSpeed where OpenRouter is not there", async () => {
    expect(await wavespeed.estimate(MODEL, run({}), { mode: "default" })).toMatchObject({ upstream: "wavespeed", usd: 8.3 });
  });

  it("keeps a prompt that adds detail off WaveSpeed, which would ignore it", async () => {
    const worded = { prompt: "sharper leaves on every tree" };
    /**
     * Why the run is refused where only WaveSpeed is there.
     * @param params - The run's settings.
     * @param more - Its prompt.
     * @returns The refusal, or null.
     */
    const refused = (params: Record<string, unknown>, more: Partial<EstimateInput>): Promise<RejectedInput | null> =>
      wavespeed.refusal(MODEL, run(params, more), { mode: "default" });
    expect(await refused({ creativity: 1 }, worded)).toMatchObject({ reason: expect.stringContaining("ignores") });
    expect(await refused({ creativity: 0 }, worded)).toBeNull();
    expect(await refused({ creativity: 1 }, {})).toBeNull();
    expect(await both.estimate(MODEL, run({}, worded), { mode: "default" })).toMatchObject({ upstream: "openrouter" });
  });
});

it("sends OpenRouter the clip as the one input reference, with every setting", () => {
  const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
  const binding = provider.config.models[MODEL]!.find((b) => b.upstream === "openrouter")!;
  expect(buildBody(binding, { prompt: "sharper leaves", params: resolvedParams(entry, { video: VIDEO, upscale_factor: 2.5, creativity: 0 }) })).toEqual({
    input_references: [{ type: "video_url", video_url: { url: VIDEO } }],
    upscale_factor: 2.5,
    creativity: 0,
    prompt: "sharper leaves",
    provider: { only: ["black-forest-labs"] },
  });
});
