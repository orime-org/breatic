// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2467: the layer decomposition and the sequential group edit, sent through provider in our param names, reach
 * WaveSpeed under the fields their pages name, the group edit's ratio and resolution as the one `size` ByteDance lists
 * for them (docs.byteplus.com/docs/en/modelark/image-generation-api, Seedream 5.0 Lite sizes).
 */

import { describe, expect, it } from "vitest";
import { catalog, resolvedParams, shipped } from "../../../config/__tests__/shipped.js";
import type { ProviderConfigInput } from "../../../config/schema.js";
import { buildBody } from "../../body.js";

const IMAGE = "https://cdn.example/image/a.png";
const LAYERS = "seedream-v5.5-layer-decomposition";
const SERIES = "seedream-v5.0-lite-edit-sequential";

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

/** Width and height for each ratio, by resolution, as ByteDance lists them. */
const SIZES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "2k": { "1:1": "2048*2048", "4:3": "2304*1728", "3:4": "1728*2304", "16:9": "2848*1600", "9:16": "1600*2848", "3:2": "2496*1664", "2:3": "1664*2496", "21:9": "3136*1344" },
  "3k": { "1:1": "3072*3072", "4:3": "3456*2592", "3:4": "2592*3456", "16:9": "4096*2304", "9:16": "2304*4096", "3:2": "3744*2496", "2:3": "2496*3744", "21:9": "4704*2016" },
  "4k": { "1:1": "4096*4096", "4:3": "4704*3520", "3:4": "3520*4704", "16:9": "5504*3040", "9:16": "3040*5504", "3:2": "4992*3328", "2:3": "3328*4992", "21:9": "6240*2656" },
};

describe("the tools whose one node takes every result", () => {
  it.each([
    [LAYERS, "bytedance/seedream-v5.5/layer-decomposition"],
    [SERIES, "bytedance/seedream-v5.0-lite/edit-sequential"],
  ])("binds %s on WaveSpeed only, at %s", (model, endpoint) => {
    expect((shipped().media.models[model]?.upstreams ?? []).map((b) => [b.upstream, b.model_id])).toEqual([["wavespeed", endpoint]]);
  });

  it("sends a layer run at 17 pictures and 1K unless told otherwise, always PNG so the layers keep their transparency", () => {
    expect(bodyOf(LAYERS, { image: IMAGE })).toEqual({ image: IMAGE, resolution: "1k", max_images: 17, output_format: "png" });
    expect(bodyOf(LAYERS, { image: IMAGE, resolution: "2k", max_images: 100 }, "keep the sign whole")).toEqual({
      image: IMAGE, resolution: "2k", max_images: 100, output_format: "png", prompt: "keep the sign whole",
    });
  });

  it("sends a group edit at four pictures, as squares while the ratio is unknown", () => {
    expect(bodyOf(SERIES, { images: [IMAGE] }, "four seasons")).toEqual({ images: [IMAGE], max_images: 4, output_format: "png", prompt: "four seasons", size: "2048*2048" });
  });

  it.each(Object.entries(SIZES).flatMap(([resolution, sizes]) => Object.entries(sizes).map(([ratio, size]) => [resolution, ratio, size] as const)))(
    "sends %s at %s as %s",
    (resolution, ratio, size) => {
      expect(bodyOf(SERIES, { images: [IMAGE], resolution, aspect_ratio: ratio }, "p")).toMatchObject({ size });
    },
  );

  it("offers exactly the ratios and resolutions the size table holds", () => {
    const params = catalog().models.find((m) => m.name === SERIES)?.params ?? {};
    expect(params.resolution?.values).toEqual(Object.keys(SIZES));
    expect(params.aspect_ratio?.values).toEqual(["auto", ...Object.keys(SIZES["2k"]!)]);
  });
});
