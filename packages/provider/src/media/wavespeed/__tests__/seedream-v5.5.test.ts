// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedream 5.5's transparent background toggle on WaveSpeed (inner#1809). The
 * endpoint's own `background` default, auto, lets the model choose a
 * transparent picture from the prompt, so the toggle sends opaque when off and
 * the off state stays solid (https://wavespeed.ai/models/bytedance/seedream-v5.5).
 */

import { describe, expect, it } from "vitest";
import { catalog } from "../../../config/__tests__/shipped.js";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/pet.png";

describe("Seedream 5.5 edit", () => {
  it("sends the images and writes a reference to one as the upstream's image n", () => {
    const body = bodyOf("seedream-v5.5-edit", { images: [IMAGE, IMAGE] }, "put the hat from {{ref:images:2}} on the cat");
    expect(body).toMatchObject({ images: [IMAGE, IMAGE], prompt: "put the hat from image 2 on the cat" });
  });

  it("sends no style image, which the edit keeps out of the upstream's ten", () => {
    expect(bodyOf("seedream-v5.5-edit", { images: [IMAGE], style_images: [IMAGE] })).not.toHaveProperty("style_images");
  });
});

describe("Seedream 5.5 sizes", () => {
  it.each(["seedream-v5.5-text-to-image", "seedream-v5.5-edit", "seedream-v5.5-panorama"])("offers %s up to 3K (inner#2496)", (model) => {
    expect(catalog().models.find((m) => m.name === model)?.params.resolution?.values).toEqual(["1k", "1.5k", "2k", "3k"]);
  });
});

describe("Seedream 5.5 background", () => {
  it.each([
    ["seedream-v5.5-text-to-image", {}],
    ["seedream-v5.5-edit", { images: [IMAGE] }],
  ])("%s asks for transparent when on and opaque when off or left alone", (model, base) => {
    expect(bodyOf(model, { ...base, transparency: true }).background).toBe("transparent");
    expect(bodyOf(model, { ...base, transparency: false }).background).toBe("opaque");
    expect(bodyOf(model, base).background).toBe("opaque");
    expect(bodyOf(model, base)).not.toHaveProperty("transparency");
  });
});
