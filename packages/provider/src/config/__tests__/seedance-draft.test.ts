// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.5 draft mode (inner#2410, design 5.2): Seedance 2.5 text-to-video and image-to-video take a `draft` switch that
 * forces a 480p run; only our gateway serves a draft, so WaveSpeed and OpenRouter take the run with the switch off alone; the
 * final model `seedance-2.5-draft-final` has no written binding, is generated on the gateway alone, and is available
 * only while the exclusive gateway holds its key.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { rejectedInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped, type CatalogModel } from "./shipped.js";

const FINAL = "seedance-2.5-draft-final";
const DRAFTABLE = ["seedance-2.5-text-to-video", "seedance-2.5-image-to-video"] as const;

const direct = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const gateway = createProvider({ config: shipped(), keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

/**
 * A catalog model by name, failing the case when the catalog does not hold it.
 * @param name - The model.
 * @returns Its entry.
 */
function model(name: string): CatalogModel {
  const entry = models.find((m) => m.name === name);
  expect(entry, `${name} is in the catalog`).toBeDefined();
  return entry!;
}

describe("the draft switch on the Seedance 2.5 models", () => {
  it("is offered exactly on the models that name a final model, Seedance 2.5's naming its own final", () => {
    // The final's own `draft` param is the draft's reference, a text, not the switch.
    const switches = models.filter((m) => m.params.draft?.values?.every((v) => typeof v === "boolean") === true);
    const withFinal = models.filter((m) => typeof (m as { draft_final?: unknown }).draft_final === "string");
    expect(switches.map((m) => m.name).sort()).toEqual(withFinal.map((m) => m.name).sort());
    for (const name of DRAFTABLE) expect((model(name) as { draft_final?: unknown }).draft_final).toBe(FINAL);
  });

  it("names, on every drafting model, a final model of mode final in the catalog", () => {
    for (const m of models) {
      const final = (m as { draft_final?: unknown }).draft_final;
      if (typeof final === "string") expect(models.find((f) => f.name === final)?.mode, `${m.name} -> ${final}`).toBe("final");
    }
  });

  it.each(DRAFTABLE)("is a panel switch, off by default, on %s", (name) => {
    expect(model(name).params.draft).toMatchObject({ default: false, values: [true, false], fill: "panel" });
    expect(typeof (model(name).params.draft as { label?: unknown }).label).toBe("string");
  });

  it.each(DRAFTABLE)("forces %s to 480p, locked, while the switch is on", (name) => {
    expect(model(name).forces).toContainEqual({ id: "draft_480p", when: { flag_on: "draft" }, set: { resolution: "480p" }, lock: true });
  });

  it.each(DRAFTABLE)("resolves a draft run of %s to 480p whatever resolution it asked for, and leaves a run with the switch off alone", (name) => {
    for (const asked of ["720p", "1080p", "4k"]) {
      expect(resolvedParams(model(name), { draft: true, resolution: asked }), asked).toMatchObject({ draft: true, resolution: "480p" });
      expect(resolvedParams(model(name), { draft: false, resolution: asked }), asked).toMatchObject({ draft: false, resolution: asked });
    }
  });
});

describe.each(DRAFTABLE)("routing a draft of %s", (name) => {
  const run = (draft: boolean): Parameters<typeof rejectedInput>[2] => ({ params: { draft }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });

  it("refuses a draft on every direct binding, and takes the run with the switch off", async () => {
    const rules = direct.pricingRules(name);
    const bindings = direct.config.models[name]!;
    expect(bindings.map((b) => b.upstream).sort()).toEqual(["openrouter", "wavespeed"]);
    for (const { upstream } of bindings) {
      expect(await rejectedInput(rules, upstream, run(true)), upstream).toEqual({ param: "draft", value: true });
      expect(await rejectedInput(rules, upstream, run(false)), upstream).not.toMatchObject({ param: "draft" });
    }
  });

  it("sends a draft to the gateway as a 480p run with the switch on, and the switch to no direct binding", () => {
    const entry = model(name);
    const params = resolvedParams(entry, { draft: true, resolution: "1080p" });
    expect(buildBody(direct.config.exclusive!.bindings[name]!, { prompt: "a fox", params })).toMatchObject({ draft: true, resolution: "480p" });
    for (const binding of direct.config.models[name]!) {
      expect(JSON.stringify(buildBody(binding, { prompt: "a fox", params: resolvedParams(entry, {}) })), binding.upstream).not.toContain("\"draft\"");
    }
  });

  it("refuses a draft on a deployment without the gateway's key, and routes it to the gateway alone once it holds one", async () => {
    expect(await direct.refusal(name, run(true), { mode: "default" })).toMatchObject({ param: "draft", value: true });
    expect(gateway.availability(name)).toMatchObject({ exclusive: "orime" });
    expect(await gateway.refusal(name, run(true), { mode: "default" })).toBeNull();
  });
});

describe("the final model", () => {
  it("is an internal catalog model with the reference, the target resolution and the three estimate params, and no prompt", () => {
    const entry = model(FINAL);
    expect(entry.tier).toBe("internal");
    expect(entry.takes_prompt).toBe(false);
    expect(Object.keys(entry.params).sort()).toEqual(["aspect_ratio", "draft", "duration", "resolution", "video_seconds"]);
    expect(entry.params.resolution).toMatchObject({ default: "1080p", values: ["1080p", "4k"] });
    expect(entry.params.duration).toMatchObject({ default: 30, min: 4, max: 30 });
    expect(entry.params.aspect_ratio).toMatchObject({ default: "16:9" });
    expect(entry.params.video_seconds).toMatchObject({ default: 30, min: 0, max: 30 });
  });

  it("is marked gateway_only with no written binding, and the catalog check lets it through", () => {
    const written = shipped().media.models[FINAL] as Record<string, unknown> | undefined;
    expect(written).toMatchObject({ gateway_only: true });
    expect((written?.upstreams as unknown[] | undefined) ?? []).toEqual([]);
    expect(() => direct.assertBindsCatalog(catalog())).not.toThrow();
  });

  it("gets the gateway's generated binding, under its own id, sending our params as they are", () => {
    expect(direct.config.exclusive!.bindings[FINAL]).toMatchObject({ upstream: "orime", model_id: FINAL, passthrough: true });
  });

  it("is available only while the exclusive gateway holds its key", () => {
    const without = direct.availability(FINAL);
    expect(without.exclusive).toBeUndefined();
    expect(without.upstreams.filter((u) => u.configured)).toEqual([]);
    expect(gateway.availability(FINAL)).toEqual({ upstreams: [{ upstream: "orime", weight: 0, configured: true, envVar: "ORIME_API_KEY" }], exclusive: "orime" });
  });
});
