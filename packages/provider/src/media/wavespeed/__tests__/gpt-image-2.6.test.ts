// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * GPT Image 2.6 Sunburst and Flare on WaveSpeed (inner#2082): the four endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { catalog, shipped } from "../../../config/__tests__/shipped.js";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const MODELS = ["gpt-image-2.6-sunburst-text-to-image", "gpt-image-2.6-flare-text-to-image", "gpt-image-2.6-sunburst-edit", "gpt-image-2.6-flare-edit"];
/** The GIF and SVG settings: a result has to be usable as the next step's input, so every run returns the upstream's default PNG. */
const FORMAT_PARAMS = /output_format|frame_count|frame_duration_ms/;

describe("GPT Image 2.6 bodies", () => {
  it.each(["sunburst", "flare"])("sends %s text to image its framing, quality, complexity and background", (variant) => {
    expect(bodyOf(`gpt-image-2.6-${variant}-text-to-image`, {})).toEqual({
      prompt: "a cat", aspect_ratio: "1:1", quality: "medium", resolution: "1k", complexity: "high", background: "auto",
    });
  });

  it.each(["sunburst", "flare"])("sends %s edit its images and leaves the aspect ratio out when it follows them", (variant) => {
    const body = bodyOf(`gpt-image-2.6-${variant}-edit`, { images: [IMAGE] }, "{{ref:images:1}} in snow");
    expect(body).toMatchObject({ images: [IMAGE], prompt: "image 1 in snow", quality: "medium", resolution: "1k", complexity: "high" });
    expect(body).not.toHaveProperty("aspect_ratio");
    expect(body).not.toHaveProperty("style_images");
  });

  it.each(MODELS)("offers %s no output format: neither the catalog nor any binding names one", (model) => {
    const entry = catalog().models.find((m) => m.name === model);
    expect(Object.keys(entry?.params ?? {}).filter((name) => FORMAT_PARAMS.test(name))).toEqual([]);
    const bindings = shipped().media.models[model]?.upstreams ?? [];
    expect(bindings.length).toBeGreaterThan(0);
    for (const binding of bindings) expect(JSON.stringify(binding), binding.upstream).not.toMatch(FORMAT_PARAMS);
  });
});
