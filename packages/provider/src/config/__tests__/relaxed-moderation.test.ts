// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Relaxed Moderation (inner#2376): the generation models our gateway can run with looser content moderation carry the
 * switch. Only the gateway serves a run with it on; WaveSpeed and OpenRouter take the run with it off alone.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { rejectedInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped } from "./shipped.js";

const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

const RELAXED = [
  "seedream-v5.5-text-to-image", "seedream-v5.5-edit",
  "wan-3.0-text-to-video", "wan-3.0-image-to-video", "wan-3.0-reference-to-video",
  "minimax-h3-text-to-video", "minimax-h3-image-to-video", "minimax-h3-reference-to-video",
  "kling-v4.0-text-to-video", "kling-v4.0-image-to-video", "kling-v4.0-reference-to-video",
  "kling-v4.0-flash-text-to-video", "kling-v4.0-flash-image-to-video", "kling-v4.0-flash-reference-to-video",
  "seedance-2.5-text-to-video", "seedance-2.5-image-to-video",
  "seedance-2.5-flash-text-to-video", "seedance-2.5-flash-image-to-video",
  "seedance-2.0-fast-text-to-video", "seedance-2.0-fast-image-to-video",
  "happywan-text-to-video", "happywan-image-to-video", "happywan-reference-to-video",
];

it("is a switch, off by default, on the models the gateway can run with looser moderation", () => {
  expect(models.filter((m) => m.params.relaxed_moderation !== undefined).map((m) => m.name).sort()).toEqual([...RELAXED].sort());
  for (const name of RELAXED) {
    expect(models.find((m) => m.name === name)!.params.relaxed_moderation, name).toMatchObject({
      label: "Relaxed Moderation", switches_model: true, default: false, values: [true, false], fill: "panel",
    });
  }
});

describe.each(RELAXED)("%s", (name) => {
  const run = (relaxed: boolean) => ({ params: { relaxed_moderation: relaxed }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });

  it("runs on WaveSpeed and OpenRouter with the switch off alone", async () => {
    const rules = provider.pricingRules(name);
    const bindings = provider.config.models[name]!;
    expect(bindings.length).toBeGreaterThan(0);
    for (const { upstream } of bindings) {
      expect(await rejectedInput(rules, upstream, run(true)), upstream).toEqual({ param: "relaxed_moderation", value: true });
      expect(await rejectedInput(rules, upstream, run(false)), upstream).not.toMatchObject({ param: "relaxed_moderation" });
    }
  });

  it("goes to the gateway as it is, and to no reseller", () => {
    const entry = models.find((m) => m.name === name)!;
    const params = resolvedParams(entry, { relaxed_moderation: true });
    expect(buildBody(provider.config.exclusive!.bindings[name]!, { prompt: "a fox", params })).toMatchObject({ relaxed_moderation: true });
    for (const binding of provider.config.models[name]!) {
      expect(JSON.stringify(buildBody(binding, { prompt: "a fox", params: resolvedParams(entry, {}) })), binding.upstream).not.toContain("relaxed_moderation");
    }
  });
});
