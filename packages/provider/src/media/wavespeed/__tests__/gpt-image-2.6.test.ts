// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * GPT Image 2.6 Sunburst and Flare on WaveSpeed (inner#2082): the four endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";

describe("GPT Image 2.6 bodies", () => {
  it.each(["sunburst", "flare"])("sends %s text to image its framing, quality, complexity, background and format", (variant) => {
    expect(bodyOf(`gpt-image-2.6-${variant}-text-to-image`, {})).toEqual({
      prompt: "a cat", aspect_ratio: "1:1", quality: "medium", resolution: "1k", complexity: "high", background: "auto", output_format: "png",
    });
  });

  it("sends the GIF frame settings only when the format is GIF", () => {
    expect(bodyOf("gpt-image-2.6-flare-text-to-image", { output_format: "gif", frame_count: 4, frame_duration_ms: 120 })).toMatchObject({
      output_format: "gif", frame_count: 4, frame_duration_ms: 120,
    });
    expect(bodyOf("gpt-image-2.6-flare-text-to-image", { output_format: "svg" })).not.toHaveProperty("frame_count");
  });

  it.each(["sunburst", "flare"])("sends %s edit its images and leaves the aspect ratio out when it follows them", (variant) => {
    const body = bodyOf(`gpt-image-2.6-${variant}-edit`, { images: [IMAGE] }, "{{ref:images:1}} in snow");
    expect(body).toMatchObject({ images: [IMAGE], prompt: "image 1 in snow", quality: "medium", resolution: "1k", complexity: "high" });
    expect(body).not.toHaveProperty("aspect_ratio");
    expect(body).not.toHaveProperty("style_images");
  });
});
