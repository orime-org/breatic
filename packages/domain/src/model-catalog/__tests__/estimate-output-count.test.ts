// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas image, video, music or sound-effect generation may ask for 1, 2 or 4 results in one task
 * (inner#2037, acceptance A2). Every result is its own model request, so the
 * run is priced and held as N times the single-result estimate, settled to the
 * cent by the one cent rule (`ceilToCreditCent`). The count reaches the
 * estimate as `outputCount` on the estimate input; absent means 1.
 *
 * The counts are written out here rather than read from `OUTPUT_COUNTS`, so
 * this suite reports the pricing rule on its own; the shared suite pins that
 * the export is this same list.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { ceilToCreditCent } from "@breatic/shared";
import { provider } from "../../provider/instance.js";
import {
  estimateModelCredits,
  estimateTaskCredits,
  getModelCatalog,
  MIN_TASK_CREDIT_COST,
} from "../model-catalog.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

const COUNTS = [1, 2, 4] as const;

let models: string[] = [];

beforeAll(async () => {
  useFullCatalog();
  const catalog = getModelCatalog();
  const names = [...catalog.image, ...catalog.video, ...catalog.audio].map((entry) => entry.name);
  // Only models an upstream here prices at their defaults, and at more than
  // zero, so a multiplied price differs from a single one.
  for (const name of names) {
    const single = await estimateModelCredits(name, { params: {} });
    if (single !== undefined && single.credits > 0) models.push(name);
  }
  // Without models the properties below would check nothing.
  expect(models.length).toBeGreaterThan(10);
});

afterAll(() => {
  restoreProcessEnv();
  models = [];
});

describe("estimate of a run asking for N results (inner#2037 A2)", () => {
  it("prices a known image model's 4 results at 4 times one, to the cent", async () => {
    const single = await estimateModelCredits("grok-imagine-image-v2.0-text-to-image", { params: {} });
    expect(single?.credits).toBeGreaterThan(0);
    const four = await estimateModelCredits("grok-imagine-image-v2.0-text-to-image", { params: {}, outputCount: 4 });
    expect(four).toEqual({ credits: ceilToCreditCent(4 * single!.credits), bound: single!.bound });
  });

  it("prices a sound-effect model's 2 results at 2 times one, to the cent", async () => {
    const params = { duration: 1 };
    const single = await estimateModelCredits("sfx-1.6-text-to-audio", { params });
    expect(single?.credits).toBeGreaterThan(0);
    const two = await estimateModelCredits("sfx-1.6-text-to-audio", { params, outputCount: 2 });
    expect(two).toEqual({ credits: ceilToCreditCent(2 * single!.credits), bound: single!.bound });
    expect(models).toContain("sfx-1.6-text-to-audio");
  });

  it("estimateModelCredits for every image, video, music and sound-effect model and every N is ceilToCreditCent(N x single), same bound", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...models), fc.constantFrom(...COUNTS), async (model, n) => {
        const single = await estimateModelCredits(model, { params: {} });
        const counted = await estimateModelCredits(model, { params: {}, outputCount: n });
        expect(counted, `${model} x${n}`).toEqual({ credits: ceilToCreditCent(n * single!.credits), bound: single!.bound });
      }),
      { numRuns: 200 },
    );
  });

  it("estimateTaskCredits (the hold) for every image, video, music and sound-effect model and every N is ceilToCreditCent(N x the single hold)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...models), fc.constantFrom(...COUNTS), async (model, n) => {
        const single = await estimateTaskCredits(model, { params: {} });
        const counted = await estimateTaskCredits(model, { params: {}, outputCount: n });
        expect(counted, `${model} x${n}`).toBe(ceilToCreditCent(n * single));
        expect(counted, `${model} x${n}`).toBeGreaterThanOrEqual(n * MIN_TASK_CREDIT_COST);
      }),
      { numRuns: 200 },
    );
  });
});

describe("estimate of a model whose one request makes two results (inner#2370)", () => {
  const SONG = "suno-generate-song";

  /**
   * Price every request of the model at $0.05 for the length of a case, the gateway publishing no price here.
   * @param run - The case.
   * @returns What the case returns.
   */
  async function pricedAtFiveCents<T>(run: () => Promise<T>): Promise<T> {
    const spy = vi.spyOn(provider(), "estimate").mockResolvedValue({ usd: 0.05, bound: "exact", upstream: "orime" });
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  }

  it("prices two results, or no count, as one request and four as two", async () => {
    await pricedAtFiveCents(async () => {
      const one = await estimateModelCredits(SONG, { params: {} });
      expect(one?.credits).toBeGreaterThan(0);
      expect(await estimateModelCredits(SONG, { params: {}, outputCount: 2 })).toEqual(one);
      expect(await estimateModelCredits(SONG, { params: {}, outputCount: 4 })).toEqual({ credits: ceilToCreditCent(2 * one!.credits), bound: one!.bound });
    });
  });

  it("holds two results, or no count, as one request and four as two", async () => {
    await pricedAtFiveCents(async () => {
      const one = await estimateTaskCredits(SONG, { params: {} });
      expect(await estimateTaskCredits(SONG, { params: {}, outputCount: 2 })).toBe(one);
      expect(await estimateTaskCredits(SONG, { params: {}, outputCount: 4 })).toBe(ceilToCreditCent(2 * one));
    });
  });
});
