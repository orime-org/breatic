// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2441: the batch 7 tools' model calls (extract by name, the upscale ways, restore and replace), sent through
 * provider in our param names, reach WaveSpeed under the fields each endpoint's page names, with an empty prompt left
 * out so the endpoint falls back to its own default.
 */

import { describe, expect, it } from "vitest";
import { catalog, resolvedParams, shipped } from "../../../config/__tests__/shipped.js";
import type { ProviderConfigInput } from "../../../config/schema.js";
import { buildBody } from "../../body.js";

const IMAGE = "https://cdn.example/image/a.png";
const VIDEO = "https://cdn.example/video/clip.mp4";

/**
 * The shipped WaveSpeed binding of a model.
 * @param model - The model.
 * @returns Its binding.
 * @throws {Error} When the model has no WaveSpeed binding.
 */
function wavespeedBinding(model: string): NonNullable<ProviderConfigInput["media"]["models"][string]>["upstreams"][number] {
  const binding = shipped().media.models[model]?.upstreams.find((b) => b.upstream === "wavespeed");
  if (!binding) throw new Error(`${model} has no WaveSpeed binding`);
  return binding;
}

/**
 * The WaveSpeed body of one run of a catalog model.
 * @param model - The model.
 * @param given - Our params.
 * @param prompt - The prompt.
 * @returns The body.
 * @throws {Error} When the model has no catalog entry or WaveSpeed binding.
 */
function bodyOf(model: string, given: Record<string, unknown>, prompt = ""): Record<string, unknown> {
  const entry = catalog().models.find((m) => m.name === model);
  if (!entry) throw new Error(`${model} has no catalog entry`);
  return buildBody(wavespeedBinding(model), { params: resolvedParams(entry, given), prompt });
}

describe("batch 7 tool bindings", () => {
  it.each([
    ["bria-extract-object", "bria/extract-object"],
    ["clarity-flux-upscaler", "clarity-ai/flux-upscaler"],
    ["bria-increase-resolution", "bria/increase-resolution"],
    ["video-restorer", "wavespeed-ai/video-restorer"],
    ["flashvsr", "wavespeed-ai/flashvsr"],
    ["flux-3-video-upscale", "black-forest-labs/flux-3/video-upscale"],
    ["p-video-replace", "pruna-ai/p-video/replace"],
  ])("binds %s on WaveSpeed only, at %s", (model, endpoint) => {
    const upstreams = shipped().media.models[model]?.upstreams ?? [];
    expect(upstreams.map((b) => [b.upstream, b.model_id])).toEqual([["wavespeed", endpoint]]);
  });

  it("sends the named object as the prompt, and no prompt when nothing is named", () => {
    expect(bodyOf("bria-extract-object", { image: IMAGE }, "the red car")).toEqual({
      image: IMAGE, prompt: "the red car", force_background_removal: false, autocrop: false,
    });
    expect(bodyOf("bria-extract-object", { image: IMAGE, autocrop: true })).toEqual({
      image: IMAGE, force_background_removal: false, autocrop: true,
    });
  });

  it("sends each image upscale way's own settings", () => {
    expect(bodyOf("clarity-flux-upscaler", { image: IMAGE, target_megapixels: 16, creativity: -3 })).toEqual({
      image: IMAGE, target_megapixels: 16, creativity: -3,
    });
    expect(bodyOf("bria-increase-resolution", { image: IMAGE, desired_increase: 4, preserve_alpha: false })).toEqual({
      image: IMAGE, desired_increase: 4, preserve_alpha: false,
    });
  });

  it("sends what to repair as the restorer's mode, with the size and scene line", () => {
    expect(bodyOf("video-restorer", { video: VIDEO, repair: "old_film" }, "a city street in the 1950s")).toEqual({
      video: VIDEO, mode: "old_film", target_resolution: "720p", prompt: "a city street in the 1950s",
    });
  });

  it("sends each video upscale way's own settings", () => {
    expect(bodyOf("flashvsr", { video: VIDEO, target_resolution: "4k" })).toEqual({ video: VIDEO, target_resolution: "4k" });
    expect(bodyOf("flux-3-video-upscale", { video: VIDEO, upscale_factor: 2.5, creativity: 0 }, "sharper leaves")).toEqual({
      video: VIDEO, upscale_factor: 2.5, creativity: 0, prompt: "sharper leaves",
    });
  });

  // https://api.bfl.ai/openapi.json: five times in creative mode and three in precise, an output frame of 13.75 MP, a
  // source frame of 2560x1440 (inner#2496).
  it("offers the creative upscale as far as FLUX.3 goes, and no further", () => {
    const params = catalog().models.find((m) => m.name === "flux-3-video-upscale")?.params;
    expect(params?.upscale_factor).toMatchObject({ min: 1.5, max: 5, step: 0.1, bounds: [{ when: { equals: { creativity: 0 } }, max: 3 }], max_result_pixels: 13_750_000 });
    expect(params?.video).toMatchObject({ max_total_duration: 60, max_bytes: 52_428_800, containers: ["mp4"], max_frame: [2560, 1440] });
  });

  it("sends the character pictures as a list with the source video", () => {
    expect(bodyOf("p-video-replace", { video: VIDEO, images: [IMAGE, IMAGE] })).toEqual({
      video: VIDEO, images: [IMAGE, IMAGE], resolution: "720p", fps: "original", save_audio: true,
    });
  });
});
