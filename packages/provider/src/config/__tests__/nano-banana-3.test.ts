// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Nano Banana 3 (inner#2352): text to image and image editing up to 8K with a transparent background, on WaveSpeed and
 * OpenRouter and, through the gateway, under the same names.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { createProvider } from "../../provider.js";
import { rejectedInput } from "../../pricing/estimate.js";
import { catalog, directKeys, resolvedParams, shipped } from "./shipped.js";

const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;
const RATIOS = ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1"];
const CAMERA = ["enable_camera", "camera", "lens", "focal_length", "aperture"];
const SHARED = ["aspect_ratio", "resolution", "transparency", "enable_web_search", "enable_image_search"];

const MODELS = [
  { name: "nano-banana-3-text-to-image", mode: "t2i", params: [...SHARED, ...CAMERA], ratios: RATIOS, wavespeed: "google/nano-banana-3/text-to-image", images: undefined },
  { name: "nano-banana-3-edit", mode: "i2i", params: [...SHARED, "images", "style_images"], ratios: ["auto", ...RATIOS], wavespeed: "google/nano-banana-3/edit", images: ["https://example.com/a.png", "https://example.com/b.png"] },
] as const;

describe.each(MODELS)("$name", ({ name, mode, params, ratios, wavespeed, images }) => {
  const entry = models.find((m) => m.name === name)!;
  const given = { ...(images !== undefined && { images: [...images] }) };
  /** The request of one binding for a run, its prompt naming the second image when the model takes any. */
  const bodyOn = (upstream: string, run: Record<string, unknown>): Record<string, unknown> => {
    const binding = provider.config.models[name]!.find((b) => b.upstream === upstream)!;
    const sent = Object.fromEntries(Object.entries(resolvedParams(entry, { ...given, ...run })).filter(([param]) => !CAMERA.includes(param)));
    return buildBody(binding, { prompt: images === undefined ? "a banana" : "{{ref:images:2}} on a table", params: sent });
  };
  const prompt = images === undefined ? "a banana" : "image 2 on a table";

  it("is in the catalog as Nano Banana 3, with its params, sizes and ratios", () => {
    expect(entry).toMatchObject({ display_name: "Nano Banana 3", mode });
    expect(Object.keys(entry.params).sort()).toEqual([...params].sort());
    expect(entry.params.resolution).toMatchObject({ values: ["1k", "2k", "4k", "8k"], default: "1k" });
    expect(entry.params.aspect_ratio).toMatchObject({ values: ratios, default: ratios[0] });
    expect(entry.params.transparency).toMatchObject({ values: [true, false], default: false });
  });

  it("asks WaveSpeed for the size, the ratio, the background and the search", () => {
    expect(provider.config.models[name]!.find((b) => b.upstream === "wavespeed")!.model_id).toBe(wavespeed);
    expect(bodyOn("wavespeed", { resolution: "8k", aspect_ratio: "8:1", transparency: true, enable_web_search: true })).toEqual({
      prompt, resolution: "8k", aspect_ratio: "8:1", background: "transparent", enable_web_search: true, enable_image_search: false, ...given,
    });
  });

  it("asks OpenRouter for the size, the ratio and the background", () => {
    expect(bodyOn("openrouter", { resolution: "8k", aspect_ratio: "8:1", transparency: true })).toMatchObject({
      prompt, resolution: "8K", aspect_ratio: "8:1", background: "transparent",
      // Vertex keeps no data, so OpenRouter would answer the picture inline, past the limit at 8K.
      provider: { only: ["google-ai-studio"] },
      ...(images !== undefined && { input_references: images.map((url) => ({ type: "image_url", image_url: { url } })) }),
    });
  });

  it.each(["wavespeed", "openrouter"])("asks %s for an opaque background with the switch off", (upstream) => {
    expect(bodyOn(upstream, {}).background).toBe("opaque");
  });

  it.each(["enable_web_search", "enable_image_search"])("runs with %s on WaveSpeed alone", async (search) => {
    const run = { params: { ...given, [search]: true }, prompt: "a banana", durations: {}, placeholders: [], durationsMissing: [] };
    const rules = provider.pricingRules(name);
    expect(await rejectedInput(rules, "wavespeed", run)).toBeUndefined();
    expect(await rejectedInput(rules, "openrouter", run)).toBeDefined();
  });
});

it("leaves an automatic ratio to WaveSpeed and OpenRouter", () => {
  for (const binding of provider.config.models["nano-banana-3-edit"]!) {
    expect(buildBody(binding, { prompt: "p", params: { images: ["https://example.com/a.png"], aspect_ratio: "auto" } })).not.toHaveProperty("aspect_ratio");
  }
});
