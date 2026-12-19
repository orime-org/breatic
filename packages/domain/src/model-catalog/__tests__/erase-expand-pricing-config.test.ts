// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The three models erase, its tracking and expand run (inner#1306 execution design §10.3–§10.5 model rows, §11.5, §12;
 * restored by inner#2048): `sam3-video-rle` on `wavespeed-ai/sam3-video-rle`, 0.01 USD a second rounded up, at least 3 s
 * and at most 600 s; `bria-video-eraser-mask` on `bria/video-eraser/mask`, 0.05 USD per second rounded up and capped at
 * 5 s, taking 1–5 s; `wan-2.1-14b-vace` on `wavespeed-ai/wan-2.1-14b-vace`, 0.30 USD for a 5 s request and 0.45 USD for
 * a 10 s one. The eraser and VACE are internal tool-only entries; SAM3 is an analysis entry outside every Generate mode.
 * Credits are 100 per USD at multiplier 1. Upstreams, prices and vendor limits are provider's bindings and rejects.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KeySet } from "@breatic/provider";
import { VIDEO_GENERATION_MODES } from "@breatic/shared";
import { modelsForMode } from "@domain/model-catalog/mode-catalog.js";
import { estimateModelCredits, getFullModelConfig, inputRefusalFor, servability } from "@domain/model-catalog/model-catalog.js";
import { provider } from "@domain/provider/instance.js";
import { directProviderKeyNames, restoreProcessEnv, useEnvWithKeys } from "./catalog-env.js";

const URL = "https://assets.example.test/video/source.mp4";
const ERASE = { video: URL, mask_video: URL, copy_audio: false };
const TRACK = { video: URL, apply_mask: false };
const ON_WAVESPEED = { mode: "upstream", upstream: "wavespeed" } as const;

/**
 * Inject dummy provider keys, or every key but WaveSpeed's, and multiplier 1, then clear the catalog cache.
 * @param wavespeed - Whether the deployment configures a WaveSpeed key.
 * @throws {Error} On invalid real declarations.
 */
function configure(wavespeed = true): void {
  useEnvWithKeys(directProviderKeyNames().filter((name) => wavespeed || name !== "WAVESPEED_API_KEY"), { CREDIT_MULTIPLIER: "1" });
}

/**
 * The paying account's own key set.
 * @param keys - Its keys by upstream.
 * @returns The set.
 */
const accountKeys = (keys: Record<string, string>): KeySet => ({ owner: "account", keyOf: (upstream: string) => keys[upstream] });

beforeEach(() => { configure(); });
afterEach(() => { restoreProcessEnv(); });

describe("erase, tracking and expand model declarations (execution design §10.3–§10.5)", () => {
  it.each([
    ["bria-video-eraser-mask", "bria/video-eraser/mask"],
    ["wan-2.1-14b-vace", "wavespeed-ai/wan-2.1-14b-vace"],
  ])("declares %s as one internal tool-only video edit entry on %s", (name, endpoint) => {
    const found = getFullModelConfig("video").models.filter((model) => model.name === name);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name, mode: "edit", tier: "internal" });
    expect(found[0]).not.toHaveProperty("providers");
    expect(provider().config.models[name]).toEqual([expect.objectContaining({ upstream: "wavespeed", model_id: endpoint })]);
  });

  it("declares the eraser with its source, its mask and no audio copy", () => {
    expect(getFullModelConfig("video").models.find((model) => model.name === "bria-video-eraser-mask")).toMatchObject({
      takes_prompt: false,
      params: {
        video: { default: null, accepts: "video", fill: "tool", max_total_duration: 5 },
        mask_video: { default: null, accepts: "video", fill: "tool" },
        copy_audio: { default: false, values: [false], fill: "tool" },
      },
    });
  });

  it("declares VACE with its fixed inpainting settings, its two window lengths and a seed frozen at admission", () => {
    expect(getFullModelConfig("video").models.find((model) => model.name === "wan-2.1-14b-vace")).toMatchObject({
      takes_prompt: true,
      params: {
        task: { default: "inpainting", values: ["inpainting"] },
        duration: { default: 5, values: [5, 10] },
        size: { default: "832*480", values: ["832*480", "480*832"] },
        num_inference_steps: { default: 30, values: [30] },
        guidance_scale: { default: 5, values: [5] },
        flow_shift: { default: 16, values: [16] },
        context_scale: { default: 1, values: [1] },
        seed: { default: 0, min: 0, max: 2147483646, fill: "tool" },
      },
    });
  });

  it("declares SAM3 as one analysis entry that takes a prompt and never fills from the canvas", () => {
    const found = getFullModelConfig("video").models.filter((model) => model.name === "sam3-video-rle");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      name: "sam3-video-rle", mode: "analysis", takes_prompt: true,
      params: {
        video: { default: null, accepts: "video", fill: "none", max_total_duration: 600 },
        apply_mask: { default: false, fill: "none" },
        box_prompts: { default: [], fill: "none" },
        point_prompts: { default: [], fill: "none" },
      },
    });
    expect(provider().config.models["sam3-video-rle"]).toEqual([expect.objectContaining({ upstream: "wavespeed", model_id: "wavespeed-ai/sam3-video-rle", output_field: "rle_url" })]);
  });

  it.each(VIDEO_GENERATION_MODES)("keeps the three tool models out of Generate mode %s", (mode) => {
    expect(getFullModelConfig("video").models.filter((model) => ["sam3-video-rle", "bria-video-eraser-mask", "wan-2.1-14b-vace"].includes(model.name))).toHaveLength(3);
    const result = modelsForMode("video", mode);
    expect(result.available).toBe(true);
    if (result.available) {
      expect(result.models.map((model) => model.name).filter((name) => ["sam3-video-rle", "bria-video-eraser-mask", "wan-2.1-14b-vace"].includes(name))).toEqual([]);
    }
  });
});

describe("erase, tracking and expand prices", () => {
  it.each([
    [1, 5], [1.000001, 10], [3, 15], [4.999999, 25], [5, 25],
  ])("prices a Bria erase of %s s at %s credits", async (seconds, credits) => {
    expect(await estimateModelCredits("bria-video-eraser-mask", { params: ERASE, durations: { video: [seconds] }, sources: ["video"] }))
      .toEqual({ credits, bound: "exact" });
  });

  it.each([[5, 30], [10, 45]])("prices a VACE window requesting %s s at %s credits", async (duration, credits) => {
    expect(await estimateModelCredits("wan-2.1-14b-vace", { params: { duration, size: "832*480" }, durations: { video: [duration] }, sources: ["video"] }))
      .toEqual({ credits, bound: "exact" });
  });

  it.each([[5, 30], [10, 45]])("prices a portrait VACE window requesting %s s at %s credits", async (duration, credits) => {
    expect(await estimateModelCredits("wan-2.1-14b-vace", { params: { duration, size: "480*832" }, durations: { video: [duration] }, sources: ["video"] }))
      .toEqual({ credits, bound: "exact" });
  });

  it.each([
    [0.5, 3], [1.001, 3], [3, 3], [5, 5], [5.055, 6], [600, 600],
  ])("prices a SAM3 track of %s s at %s credits", async (seconds, credits) => {
    expect(await estimateModelCredits("sam3-video-rle", { params: TRACK, prompt: "object", durations: { video: [seconds] }, sources: ["video"] }))
      .toEqual({ credits, bound: "exact" });
  });
});

// inner#1306 §11.5: every model's per-call seconds are the vendor's limit, a provider reject.
describe("the vendors' seconds limits", () => {
  it.each([[0.5, { min: 1 }], [5.1, { max: 5 }]])("refuses a Bria erase of %s s at its seconds limit", async (seconds, bound) => {
    expect(await inputRefusalFor("bria-video-eraser-mask", { params: ERASE, durations: { video: [seconds] }, sources: ["video"] }))
      .toMatchObject({ limit: { field: "video", measure: "seconds", ...bound } });
  });

  it.each([1, 5])("takes a Bria erase of %s s", async (seconds) => {
    expect(await inputRefusalFor("bria-video-eraser-mask", { params: ERASE, durations: { video: [seconds] }, sources: ["video"] })).toBeNull();
  });

  // inner#2441: a length a model declares is refused at the vendor's limit too, so no path sends a clip the vendor cuts short.
  const declaredLengths = getFullModelConfig("video").models.flatMap((model) =>
    Object.entries(model.params ?? {}).flatMap(([param, declared]) =>
      declared.accepts === "video" && typeof declared.max_total_duration === "number" ? [[model.name, param, declared.max_total_duration] as const] : []));
  it("finds the video lengths models declare, the restorer and both upscalers among them", () => {
    expect(declaredLengths).toEqual(expect.arrayContaining([["video-restorer", "video", 120], ["seedvr2-video", "video", 600], ["flashvsr", "video", 600]]));
  });
  it.each(declaredLengths)("refuses %s's %s past its declared %s s", async (name, param, max) => {
    expect(await inputRefusalFor(name, { params: { [param]: URL }, durations: { [param]: [max + 0.5] }, sources: [param] }))
      .toMatchObject({ limit: { field: param, measure: "seconds", max } });
  });

  it("refuses a SAM3 track past ten minutes and takes one of exactly ten", async () => {
    expect(await inputRefusalFor("sam3-video-rle", { params: TRACK, prompt: "object", durations: { video: [600.5] }, sources: ["video"] }))
      .toMatchObject({ limit: { field: "video", measure: "seconds", max: 600 } });
    expect(await inputRefusalFor("sam3-video-rle", { params: TRACK, prompt: "object", durations: { video: [600] }, sources: ["video"] })).toBeNull();
  });
});

// inner#2048 §12.4: the deployment lacks a WaveSpeed key and the payer has one; the model calls are served and priced.
describe("on the paying account's WaveSpeed key without a deployment key", () => {
  const keys = accountKeys({ wavespeed: "acct-ws" });

  it.each(["sam3-video-rle", "bria-video-eraser-mask", "wan-2.1-14b-vace"])("%s is unservable on the deployment and servable on the payer's key", (model) => {
    configure(false);
    expect(servability(model, ON_WAVESPEED)).toEqual({ servable: false, reason: "unconfigured", envVars: ["WAVESPEED_API_KEY"] });
    expect(servability(model, ON_WAVESPEED, keys)).toEqual({ servable: true });
  });

  it("prices the eraser, VACE and SAM3 on the payer's key as on the deployment's", async () => {
    configure(false);
    expect(await estimateModelCredits("bria-video-eraser-mask", { params: ERASE, durations: { video: [3] }, sources: ["video"] }, ON_WAVESPEED, keys)).toEqual({ credits: 15, bound: "exact" });
    expect(await estimateModelCredits("wan-2.1-14b-vace", { params: { duration: 10, size: "832*480" }, durations: { video: [10] }, sources: ["video"] }, ON_WAVESPEED, keys)).toEqual({ credits: 45, bound: "exact" });
    expect(await estimateModelCredits("sam3-video-rle", { params: TRACK, prompt: "object", durations: { video: [5.055] }, sources: ["video"] }, ON_WAVESPEED, keys)).toEqual({ credits: 6, bound: "exact" });
  });

  it("refuses a Bria erase past five seconds on the payer's key", async () => {
    configure(false);
    expect(await inputRefusalFor("bria-video-eraser-mask", { params: ERASE, durations: { video: [5.1] }, sources: ["video"] }, ON_WAVESPEED, keys))
      .toMatchObject({ limit: { field: "video", measure: "seconds", max: 5 } });
  });
});
