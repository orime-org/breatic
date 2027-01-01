// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * MAGI-2's 540p and 720p and its relaxed moderation (inner#2512). Only our gateway runs them; WaveSpeed makes 1080p, so
 * its binding takes that value alone and sends nothing for it.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { rejectedInput, vendorRefusal } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped, type CatalogModel } from "./shipped.js";

const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const PNG = "https://a.example/a.png";
const MODES = [["text-to-video", {}], ["image-to-video", { image: PNG }], ["reference-to-video", { images: [PNG] }]] as const;

/**
 * MAGI-2 in one mode.
 * @param mode - The mode's name in the model id.
 * @returns Its catalog entry.
 */
function model(mode: string): CatalogModel {
  return catalog().models.find((m) => m.name === `magi-2-${mode}`)!;
}

/**
 * The model's limit a run breaks.
 * @param mode - The mode's name in the model id.
 * @param params - The run's settings.
 * @param prompt - Its prompt.
 * @returns The refusal, or undefined.
 */
function refusal(mode: string, params: Record<string, unknown>, prompt = "a fox"): ReturnType<typeof vendorRefusal> {
  return vendorRefusal(provider.pricingRules(`magi-2-${mode}`).rejects ?? [], { params: resolvedParams(model(mode), params), prompt, durations: {}, placeholders: [], durationsMissing: [] });
}

describe.each(MODES)("MAGI-2 %s", (mode, media) => {
  const name = `magi-2-${mode}`;

  it("offers 540p, 720p and 1080p, and stands on 1080p", () => {
    expect(model(mode).params.resolution).toMatchObject({ values: ["540p", "720p", "1080p"], default: "1080p", fill: "panel" });
  });

  it("runs on WaveSpeed at 1080p alone, which gets no resolution field", async () => {
    const run = (params: Record<string, unknown>) => ({ params: resolvedParams(model(mode), { ...media, ...params }), prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
    const rules = provider.pricingRules(name);
    for (const resolution of ["540p", "720p"]) expect(await rejectedInput(rules, "wavespeed", run({ resolution })), resolution).toEqual({ param: "resolution", value: resolution });
    expect(await rejectedInput(rules, "wavespeed", run({}))).toBeUndefined();
    expect(buildBody(provider.config.models[name]![0]!, { prompt: "a fox", params: resolvedParams(model(mode), media) })).not.toHaveProperty("resolution");
  });

  it("goes to the gateway with its resolution and switch", () => {
    const params = resolvedParams(model(mode), { ...media, resolution: "540p", relaxed_moderation: true });
    expect(buildBody(provider.config.exclusive!.bindings[name]!, { prompt: "a fox", params })).toMatchObject({ resolution: "540p", relaxed_moderation: true });
  });

  it("takes 8000 characters at 540p, 720p and with relaxed moderation on, 15000 otherwise", async () => {
    for (const setting of [{ resolution: "540p" }, { resolution: "720p" }, { relaxed_moderation: true }]) {
      expect(await refusal(mode, { ...media, ...setting }, "x".repeat(8000)), JSON.stringify(setting)).toBeUndefined();
      expect(await refusal(mode, { ...media, ...setting }, "x".repeat(8001)), JSON.stringify(setting)).toMatchObject({ limit: { field: "prompt", measure: "characters", max: 8000 } });
    }
    expect(await refusal(mode, media, "x".repeat(15000))).toBeUndefined();
  });
});

it("takes a last frame at 1080p alone", async () => {
  // Without the catalog's force, which holds the application at 1080p: provider can be given any run.
  const unforced = (params: Record<string, unknown>): ReturnType<typeof vendorRefusal> =>
    vendorRefusal(provider.pricingRules("magi-2-image-to-video").rejects ?? [], { params: resolvedParams({ params: model("image-to-video").params }, params), prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
  const frames = { image: PNG, end_image: PNG };
  expect(await unforced(frames)).toBeUndefined();
  for (const resolution of ["540p", "720p"]) expect(await unforced({ ...frames, resolution }), resolution).toMatchObject({ reason: expect.stringContaining("last frame") });
});
