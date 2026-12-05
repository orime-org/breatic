// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 §11.2, §12.4 provider row: the batch 6 video tools' model calls (background removal, tracking, erase and
 * expand), sent through provider in our param names, reach WaveSpeed with the same bodies the tools sent before
 * provider; a WaveSpeed binding may name the field its object answer carries the link in (`output_field`).
 */

import { describe, expect, it } from "vitest";
import { catalog, resolvedParams, shipped } from "../../../config/__tests__/shipped.js";
import { parseProviderConfig, ProviderConfigError, type ProviderConfigInput } from "../../../config/schema.js";
import { buildBody } from "../../body.js";

const VIDEO = "https://cdn.example/video/clip.mp4";
const MASK = "https://cdn.example/video/mask.mp4";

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

/**
 * The problems a config load reports.
 * @param raw - The raw input.
 * @returns The problem lines; empty when it loads.
 * @throws {unknown} Whatever other error the load throws.
 */
function problemsOf(raw: ProviderConfigInput): readonly string[] {
  try {
    parseProviderConfig(raw);
    return [];
  } catch (error) {
    if (error instanceof ProviderConfigError) return error.problems;
    throw error;
  }
}

describe("batch 6 video tool bindings", () => {
  it.each([
    ["sam3-video-rle", "wavespeed-ai/sam3-video-rle"],
    ["bria-fibo-video-background-remover", "bria/fibo/video-background-remover"],
    ["bria-video-eraser-mask", "bria/video-eraser/mask"],
    ["wan-2.1-14b-vace", "wavespeed-ai/wan-2.1-14b-vace"],
  ])("binds %s on WaveSpeed only, at %s", (model, endpoint) => {
    const upstreams = shipped().media.models[model]?.upstreams ?? [];
    expect(upstreams.map((b) => [b.upstream, b.model_id])).toEqual([["wavespeed", endpoint]]);
  });

  it("reads SAM3's RLE link from rle_url and no other model's from a named field", () => {
    expect(wavespeedBinding("sam3-video-rle").output_field).toBe("rle_url");
    for (const model of ["bria-fibo-video-background-remover", "bria-video-eraser-mask", "wan-2.1-14b-vace"]) {
      expect(wavespeedBinding(model).output_field, model).toBeUndefined();
    }
  });

  it("prices each model with its measured formula", () => {
    expect(wavespeedBinding("sam3-video-rle").pricing).toEqual({ kind: "formula", base_price: 10000, discount_rate: 100,
      formula: '{"total_price": $max([3, $min([$ceil(get_duration(video)), 600])]) * base_price}' });
    expect(wavespeedBinding("bria-fibo-video-background-remover").pricing).toEqual({ kind: "formula", base_price: 50000, discount_rate: 100,
      formula: '{"total_price": $min([$ceil(get_duration(video)), 60]) * base_price}' });
    expect(wavespeedBinding("bria-video-eraser-mask").pricing).toEqual({ kind: "formula", base_price: 50000, discount_rate: 100,
      formula: '{"total_price": $min([$ceil(get_duration(video)), 5]) * base_price}' });
    expect(wavespeedBinding("wan-2.1-14b-vace").pricing).toEqual({ kind: "formula", base_price: 300000, discount_rate: 100,
      formula: '{"total_price": base_price * (duration > 5 ? 1.5 : 1)}' });
  });
});

describe("batch 6 video tool bodies", () => {
  it("erase sends the clip, its mask and no audio copy", () => {
    expect(bodyOf("bria-video-eraser-mask", { video: VIDEO, mask_video: MASK, copy_audio: false })).toEqual({ video: VIDEO, mask_video: MASK, copy_audio: false });
  });

  it("background removal asks for a transparent VP9 WebM keeping the audio", () => {
    expect(bodyOf("bria-fibo-video-background-remover", { video: VIDEO, background_color: "Transparent", output_container_and_codec: "webm_vp9", preserve_audio: true }))
      .toEqual({ video: VIDEO, background_color: "Transparent", output_container_and_codec: "webm_vp9", preserve_audio: true });
  });

  it("tracking sends one box on frame 0 with the prompt and reads the RLE", () => {
    const box = { frame_index: 0, object_id: 1, x_min: 10, y_min: 20, x_max: 110, y_max: 220 };
    expect(bodyOf("sam3-video-rle", { video: VIDEO, apply_mask: false, box_prompts: [box] }, "person"))
      .toMatchObject({ video: VIDEO, apply_mask: false, box_prompts: [box], prompt: "person" });
  });

  it("tracking with points only sends them on frame 0 with the prompt", () => {
    const points = [{ frame_index: 0, object_id: 1, x: 40, y: 60, label: 1 }, { frame_index: 0, object_id: 1, x: 90, y: 30, label: 0 }];
    expect(bodyOf("sam3-video-rle", { video: VIDEO, apply_mask: false, point_prompts: points }, "object"))
      .toMatchObject({ video: VIDEO, apply_mask: false, point_prompts: points, prompt: "object" });
  });

  it("expansion sends the window, its mask, the frozen seed and the fixed inpainting settings", () => {
    const given = { video: VIDEO, mask_video: MASK, task: "inpainting", num_inference_steps: 30, guidance_scale: 5, flow_shift: 16, context_scale: 1, size: "832*480", duration: 5, seed: 1234 };
    expect(bodyOf("wan-2.1-14b-vace", given, "a beach")).toMatchObject({ ...given, prompt: "a beach" });
  });
});

describe("output_field on a binding", () => {
  const pricing = { kind: "formula", base_price: 0, formula: "", discount_rate: 100 };
  const upstreams = {
    ws: { kind: "wavespeed", base_url: "https://ws.example", key_env: "WS_KEY" },
    or: { kind: "openrouter", base_url: "https://or.example", key_env: "OR_KEY" },
  };
  const withBinding = (upstream: "ws" | "or"): ProviderConfigInput => ({
    upstreams,
    media: { models: { sam3: { upstreams: [{ upstream, weight: 1, model_id: "wavespeed-ai/sam3-video-rle", params: { video: { field: "video" } }, output_field: "rle_url", pricing, ...(upstream === "or" ? { api: "video" } : {}) }] } } },
  });

  it("is accepted on a WaveSpeed binding", () => {
    expect(problemsOf(withBinding("ws"))).toEqual([]);
  });

  it("is refused on an upstream kind that never reads it, naming WaveSpeed", () => {
    expect(problemsOf(withBinding("or"))).toEqual(['sam3: the binding to "or" has an output_field, which only a WaveSpeed binding reads']);
  });
});
