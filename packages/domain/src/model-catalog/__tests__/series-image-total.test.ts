// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The group edit's limit of 15 pictures, the source and the references counted with the ones asked for (inner#2467):
 * refused on our side whichever way the deployment reaches the model, straight at WaveSpeed or through the gateway.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { estimateModelCredits, inputRefusalFor, resetModelCatalog } from "@domain/model-catalog/model-catalog.js";
import { directProviderKeyNames, restoreProcessEnv, useEnvWithKeys } from "./catalog-env.js";

const SERIES = "seedream-v5.0-lite-edit-sequential";
const LAYERS = "seedream-v5.5-layer-decomposition";

/**
 * A run with one source, this many references and this many pictures asked for.
 * @param references - How many references.
 * @param count - How many pictures.
 * @returns The run as the estimate reads it.
 */
const run = (references: number, count: number): { params: Record<string, unknown>; prompt: string } => ({
  params: { images: ["https://cdn/a.png"], reference_images: Array.from({ length: references }, (_, n) => `https://cdn/r${String(n)}.png`), max_images: count },
  prompt: "four seasons",
});

afterEach(() => {
  resetModelCatalog();
  restoreProcessEnv();
});

describe.each([["straight at the vendor", directProviderKeyNames()], ["through the gateway", ["ORIME_API_KEY"]]])("a group edit sent %s", (_name, keys) => {
  beforeEach(() => useEnvWithKeys(keys));

  it.each([[0, 14], [1, 13], [9, 5]])("takes %i references with %i pictures", async (references, count) => {
    expect(await inputRefusalFor(SERIES, run(references, count))).toBeNull();
  });

  it.each([[1, 14], [9, 6]])("refuses %i references with %i pictures", async (references, count) => {
    expect(await inputRefusalFor(SERIES, run(references, count))).not.toBeNull();
  });
});

describe("what a run is estimated at", () => {
  beforeEach(() => useEnvWithKeys(directProviderKeyNames(), { CREDIT_MULTIPLIER: "1" }));

  it("grows with the pictures asked for, not with the references", async () => {
    expect((await estimateModelCredits(SERIES, run(0, 4)))?.credits).toBeCloseTo(14, 6);
    expect((await estimateModelCredits(SERIES, run(3, 4)))?.credits).toBeCloseTo(14, 6);
    expect((await estimateModelCredits(SERIES, run(0, 8)))?.credits).toBeCloseTo(28, 6);
  });

  it("grows with the most layers asked for", async () => {
    const at = async (max_images: number, resolution: string): Promise<number | undefined> =>
      (await estimateModelCredits(LAYERS, { params: { image: "https://cdn/a.png", max_images, resolution }, prompt: "" }))?.credits;
    expect(await at(17, "1k")).toBeCloseTo(34.8 * 0.95, 6);
    expect(await at(17, "1.5k")).toBeCloseTo(34.8 * 0.95, 6);
    // An estimate is rounded up to the credit cent.
    expect(await at(17, "2k")).toBe(57.29);
  });
});
