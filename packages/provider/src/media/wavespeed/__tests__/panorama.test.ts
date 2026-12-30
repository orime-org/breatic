// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The panorama models on WaveSpeed and the repair of a panorama's seam (inner#1696). */

import { describe, expect, it } from "vitest";
import { directKeys, shipped } from "../../../config/__tests__/shipped.js";
import { createProvider } from "../../../provider.js";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/room.png";

describe("Seedream 5.5 panorama", () => {
  it("sends a solid 2:1 picture at the run's size, without an image when none is given", () => {
    const body = bodyOf("seedream-v5.5-panorama", { aspect_ratio: "2:1", resolution: "2k" }, "a cafe");
    expect(body).toMatchObject({ aspect_ratio: "2:1", resolution: "2k", prompt: "a cafe" });
    expect(body).not.toHaveProperty("images");
  });

  it("sends the picture of the place and names it as image 1", () => {
    const body = bodyOf("seedream-v5.5-panorama", { aspect_ratio: "2:1", resolution: "1k", images: [IMAGE], transparency: false }, "the cafe in {{ref:images:1}}");
    expect(body).toMatchObject({ images: [IMAGE], prompt: "the cafe in image 1", background: "opaque" });
    expect(body).not.toHaveProperty("transparency");
  });
});

describe("the repair after a Seedream 5.5 panorama drawn from a picture", () => {
  it.each([["1k", "1k"], ["1.5k", "2k"], ["2k", "2k"], ["3k", "4k"]])("runs a %s picture at %s, the repair's size that holds it", (resolution, repaired) => {
    const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
    expect(provider.followedRun("seedream-v5.5-panorama", { resolution, images: [IMAGE] })?.params).toMatchObject({ resolution: repaired });
  });
});

describe("GPT Image 2.6 panorama", () => {
  it.each(["gpt-image-2.6-sunburst-panorama", "gpt-image-2.6-flare-panorama"])("%s sends an opaque 2:1 picture at the run's quality and size", (model) => {
    expect(bodyOf(model, { aspect_ratio: "2:1", quality: "high", resolution: "4k", complexity: "medium", background_mode: "opaque" }, "a street")).toMatchObject({
      aspect_ratio: "2:1", quality: "high", resolution: "4k", complexity: "medium", background: "opaque", prompt: "a street",
    });
  });
});

describe("the seam repair", () => {
  it("sends the turned panorama with the settings the run that follows carries", () => {
    expect(bodyOf("gpt-image-2.6-sunburst-seam-repair", { aspect_ratio: "2:1", quality: "low", resolution: "2k", complexity: "low", background_mode: "opaque", images: [IMAGE] }, "join it")).toMatchObject({
      aspect_ratio: "2:1", quality: "low", resolution: "2k", complexity: "low", background: "opaque", images: [IMAGE],
    });
  });
});
