// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Kling 4.5 Preview drafts (inner#2425): text-to-video and image-to-video take the draft switch that forces a 480p run,
 * which only our gateway turns into a draft; WaveSpeed takes the run with the switch off alone. The final model
 * `kling-v4.5-preview-draft-final` makes the 1080p final on the gateway alone.
 */

import { describe, expect, it } from "vitest";
import { rejectedInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped, type CatalogModel } from "./shipped.js";

const FINAL = "kling-v4.5-preview-draft-final";
const DRAFTABLE = ["kling-v4.5-preview-text-to-video", "kling-v4.5-preview-image-to-video"] as const;

const direct = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const gateway = createProvider({ config: shipped(), keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

/**
 * A catalog model by name, failing the case when the catalog does not hold it.
 * @param name - The model.
 * @returns Its entry.
 */
function model(name: string): CatalogModel & { draft_final?: string } {
  const entry = models.find((m) => m.name === name);
  expect(entry, `${name} is in the catalog`).toBeDefined();
  return entry!;
}

describe.each(DRAFTABLE)("the draft switch on %s", (name) => {
  it("is a panel switch, off by default, whose final is the Kling 4.5 final", () => {
    expect(model(name).params.draft).toMatchObject({ default: false, values: [true, false], fill: "panel" });
    expect(model(name).draft_final).toBe(FINAL);
  });

  it("forces a 480p run, locked, while it is on, and leaves a run with it off alone", () => {
    expect(model(name).forces).toContainEqual({ id: "draft_480p", when: { flag_on: "draft" }, set: { resolution: "480p" }, lock: true });
    expect(resolvedParams(model(name), { draft: true, resolution: "1080p" })).toMatchObject({ draft: true, resolution: "480p" });
    expect(resolvedParams(model(name), { draft: false, resolution: "1080p" })).toMatchObject({ draft: false, resolution: "1080p" });
  });

  it("is refused by WaveSpeed while on, and routed to the gateway alone once the deployment holds its key", async () => {
    const run = (draft: boolean): Parameters<typeof rejectedInput>[2] => ({ params: { draft }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
    expect(direct.config.models[name]!.map((b) => b.upstream)).toEqual(["wavespeed"]);
    expect(await rejectedInput(direct.pricingRules(name), "wavespeed", run(true))).toEqual({ param: "draft", value: true });
    expect(await rejectedInput(direct.pricingRules(name), "wavespeed", run(false))).not.toMatchObject({ param: "draft" });
    expect(await gateway.refusal(name, run(true), { mode: "default" })).toBeNull();
  });
});

describe("the Kling 4.5 final model", () => {
  it("is an internal model with no prompt, the worker-filled reference, a 1080p final and the draft's length", () => {
    const entry = model(FINAL);
    expect(entry.tier).toBe("internal");
    expect(entry.takes_prompt).toBe(false);
    expect(Object.keys(entry.params).sort()).toEqual(["draft", "duration", "resolution"]);
    expect(entry.params.resolution).toMatchObject({ default: "1080p", values: ["1080p"] });
    expect(entry.params.duration).toMatchObject({ default: 45, min: 3, max: 45 });
    expect(entry.params.draft).toMatchObject({ type: "text", fill: "none" });
  });

  it("is gateway_only with no written binding, and available only while the gateway holds its key", () => {
    expect(shipped().media.models[FINAL]).toMatchObject({ gateway_only: true, upstreams: [] });
    expect(direct.config.exclusive!.bindings[FINAL]).toMatchObject({ upstream: "orime", model_id: FINAL, passthrough: true });
    expect(direct.availability(FINAL).upstreams.filter((u) => u.configured)).toEqual([]);
    expect(gateway.availability(FINAL)).toMatchObject({ exclusive: "orime" });
  });
});
