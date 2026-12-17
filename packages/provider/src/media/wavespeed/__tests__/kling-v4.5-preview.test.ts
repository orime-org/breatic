// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Kling 4.5 Preview on WaveSpeed (inner#2425): the two endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`; the draft switch is in `config/__tests__/kling-4.5-draft.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";

describe("Kling 4.5 Preview bodies", () => {
  it("sends text to video its framing, length and resolution", () => {
    expect(bodyOf("kling-v4.5-preview-text-to-video", { aspect_ratio: "4:3", duration: 45, resolution: "480p" })).toEqual({
      prompt: "a cat", aspect_ratio: "4:3", duration: 45, resolution: "480p",
    });
  });

  it("sends text to video its defaults: 16:9, five seconds, 1080p", () => {
    expect(bodyOf("kling-v4.5-preview-text-to-video", {})).toEqual({ prompt: "a cat", aspect_ratio: "16:9", duration: 5, resolution: "1080p" });
  });

  it("sends image to video its first and last frame, and no aspect ratio", () => {
    const body = bodyOf("kling-v4.5-preview-image-to-video", { image: IMAGE, end_image: IMAGE, duration: 3 });
    expect(body).toEqual({ prompt: "a cat", image: IMAGE, last_image: IMAGE, duration: 3, resolution: "1080p" });
  });
});
