// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Meta Muse Image 2 (inner#2438): the text-to-image and edit models, which upstream takes which run and at what price,
 * and the retired Muse Image edit gone with its bindings.
 */

import { describe, expect, it } from "vitest";
import { assess, rejectedInput, type EstimateInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped, type CatalogModel } from "./shipped.js";

const direct = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

const T2I = "muse-image-2-text-to-image";
const EDIT = "muse-image-2-edit";
const IMAGE = "https://cdn.example/a.png";

/** Meta's shapes, 1:4 to 4:1, as OpenRouter's Meta endpoint lists them (dev.meta.ai/docs/muse-image.md). */
const RATIOS = ["1:1", "1:2", "1:3", "1:4", "2:1", "2:3", "3:1", "2.35:1", "3:2", "3:4", "4:1", "4:3", "4:5", "5:2", "5:4", "5:7", "7:5", "9:16", "16:9", "9:19.5", "19.5:9", "9:20", "20:9", "9:21", "21:9"];
/** WaveSpeed's eleven (wavespeed.ai/models/meta/muse-image-2/text-to-image). */
const WAVESPEED_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21", "4:1", "1:4"];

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

/**
 * A run of a model with these params, resolved as the application resolves them.
 * @param name - The model.
 * @param params - The params.
 * @returns The input.
 */
const run = (name: string, params: Record<string, unknown>): EstimateInput => {
  const sources = Object.keys(params).filter((p) => Array.isArray(params[p]));
  return { params: resolvedParams(model(name), params), prompt: "a fox", durations: {}, placeholders: [], durationsMissing: sources };
};

/**
 * What one upstream makes of a run: its estimate in dollars, or "refused".
 * @param name - The model.
 * @param upstream - The upstream.
 * @param params - The params.
 * @returns The dollars, or "refused".
 */
async function on(name: string, upstream: string, params: Record<string, unknown>): Promise<number | "refused"> {
  const read = await assess(direct.pricingRules(name), upstream, run(name, params));
  return read !== undefined && "estimate" in read ? read.estimate.usd : "refused";
}

describe("Muse Image 2 in the catalog", () => {
  it("offers Meta's 25 shapes at 1K or 2K, 2K by default, square for text and the input's shape for edits", () => {
    const t2i = model(T2I).params;
    const edit = model(EDIT).params;
    expect(t2i.aspect_ratio).toMatchObject({ values: RATIOS, default: "1:1" });
    expect(edit.aspect_ratio).toMatchObject({ values: ["auto", ...RATIOS], default: "auto" });
    for (const params of [t2i, edit]) {
      expect(params.resolution).toMatchObject({ values: ["1k", "2k"], default: "2k" });
      expect(params.output_format).toMatchObject({ default: "png" });
    }
  });

  it("edits with up to 7 pictures named @Image1 and up to 3 style pictures, ten in all", () => {
    const { images, style_images } = model(EDIT).params;
    expect(images).toMatchObject({ max_items: 7, accepts: "image", fill: "pool", mention: "@Image{n}" });
    expect(style_images).toMatchObject({ max_items: 3, accepts: "image", joins: "images" });
  });

  it("no longer holds Muse Image edit, and binds nothing to it", () => {
    expect(models.some((m) => m.name === "muse-image-edit")).toBe(false);
    expect(shipped().media.models["muse-image-edit"]).toBeUndefined();
  });
});

describe("Muse Image 2 on its upstreams", () => {
  it("costs $0.012 an image on WaveSpeed at 1K and 2K alike, and $0.01 on OpenRouter", async () => {
    for (const name of [T2I, EDIT]) {
      const params = name === EDIT ? { images: [IMAGE] } : {};
      expect(await on(name, "wavespeed", { ...params, resolution: "1k" })).toBeCloseTo(0.012, 9);
      expect(await on(name, "wavespeed", { ...params, resolution: "2k" })).toBeCloseTo(0.012, 9);
      const openRouter = [await on(name, "openrouter", { ...params, resolution: "1k" }), await on(name, "openrouter", { ...params, resolution: "2k" })];
      expect(openRouter.filter((v) => v !== "refused")).toEqual([0.01]);
    }
  });

  it("sends WaveSpeed only its eleven shapes and OpenRouter all of Meta's", async () => {
    for (const ratio of RATIOS) {
      expect(await on(T2I, "wavespeed", { aspect_ratio: ratio, resolution: "1k" }) !== "refused", `wavespeed ${ratio}`).toBe(WAVESPEED_RATIOS.includes(ratio));
      const onOpenRouter = [await on(T2I, "openrouter", { aspect_ratio: ratio, resolution: "1k" }), await on(T2I, "openrouter", { aspect_ratio: ratio, resolution: "2k" })];
      expect(onOpenRouter.some((v) => v !== "refused"), `openrouter ${ratio}`).toBe(true);
    }
  });

  it("lets both take an edit in the input's own shape", async () => {
    expect(await on(EDIT, "wavespeed", { images: [IMAGE], aspect_ratio: "auto" })).not.toBe("refused");
    const onOpenRouter = [await on(EDIT, "openrouter", { images: [IMAGE], aspect_ratio: "auto", resolution: "1k" }), await on(EDIT, "openrouter", { images: [IMAGE], aspect_ratio: "auto", resolution: "2k" })];
    expect(onOpenRouter.some((v) => v !== "refused")).toBe(true);
  });

  it("sends an edit of several pictures in the input's own shape to WaveSpeed alone, which follows the first picture", async () => {
    const two = { images: [IMAGE, IMAGE], aspect_ratio: "auto", resolution: "2k" };
    expect(await on(EDIT, "openrouter", two)).toBe("refused");
    expect(await on(EDIT, "openrouter", { images: [IMAGE], style_images: [IMAGE], aspect_ratio: "auto", resolution: "2k" })).toBe("refused");
    expect(await on(EDIT, "wavespeed", two)).not.toBe("refused");
    expect(await on(EDIT, "openrouter", { ...two, aspect_ratio: "16:9" })).not.toBe("refused");
  });

  it("refuses more than ten input pictures, as Meta does", async () => {
    const eleven = Array.from({ length: 11 }, () => IMAGE);
    expect(await rejectedInput(direct.pricingRules(EDIT), "wavespeed", run(EDIT, { images: eleven }))).toBeDefined();
    expect(await rejectedInput(direct.pricingRules(EDIT), "wavespeed", run(EDIT, { images: eleven.slice(0, 7), style_images: eleven.slice(0, 3) }))).toBeUndefined();
  });
});
